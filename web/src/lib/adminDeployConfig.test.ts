import { afterEach, describe, expect, it, vi } from "vitest";
import { cellText, deployConfig, deployView, settingRows, type DeployConfig, type DeployExpected, type DeployReport, type DeployVar } from "./adminDeployConfig";

const V = (name: string, value?: string, state?: DeployVar["state"]): DeployVar => (value === undefined ? { name, state: state ?? "secret" } : { name, value });
const lab = (role: string, extra: DeployVar[] = []) => [V("RIVOLT_KEK"), V("RIVOLT_ROLE", role), V("RIVOLT_SITE", "lab"), ...extra];
const R = (pod: string, role: string, more: Partial<DeployReport> = {}): DeployReport => ({
  pod, site: "lab", role, version: "1.5.50", admin_only: false, demo: false, started_at: "2026-12-07T10:00:00Z", running: true, vars: lab(role), ...more,
});
const E = (site: string, role: string, vars: DeployVar[] = [V("RIVOLT_ROLE", role), V("RIVOLT_SITE", site)]): DeployExpected => ({ site, role, vars });
const C = (reports: DeployReport[], expected: DeployExpected[] = [E("lab", "api"), E("lab", "jobs"), E("cloud", "api"), E("cloud", "jobs")]): DeployConfig => ({ reports, expected, keep_days: 30, max: 400 });
const healthy = [R("api-1", "api"), R("api-2", "api"), R("jobs-1", "jobs")];

describe("settingRows", () => {
  const rows = (reports: DeployReport[], expected?: DeployExpected[]) => settingRows(deployView(C(reports, expected)));
  const say = (r: ReturnType<typeof settingRows>[number]) => r.lines.map((l) => [l.text, l.parts.join(", "), l.off]);
  const conns = (role: string, n: string, more: Partial<DeployReport> = {}) => R(`${role}-1`, role, { vars: lab(role, [V("RIVOLT_DB_MAX_CONNS", n)]), ...more });
  const expected = [E("lab", "ingest", [V("RIVOLT_DB_MAX_CONNS", "3")]), E("lab", "api", [V("RIVOLT_DB_MAX_CONNS", "4")]), E("cloud", "ingest", [V("RIVOLT_DB_MAX_CONNS", "3")]), E("cloud", "api", [V("RIVOLT_DB_MAX_CONNS", "4")])];
  const admin = R("admin-1", "all", { admin_only: true, vars: lab("all") });

  it("says a value that is the same everywhere once, with no parts", () => {
    const kek = rows([conns("ingest", "3"), conns("api", "4")], expected).find((r) => r.name === "RIVOLT_KEK")!;
    expect(say(kek)).toEqual([["secret, set", "", false]]);
    expect(kek.differs).toBe(false);
  });
  it("gives one line per value with its parts, the mode alone when lab and the standby agree", () => {
    const row = rows([conns("ingest", "3"), conns("api", "4"), admin], expected).find((r) => r.name === "RIVOLT_DB_MAX_CONNS")!;
    expect(say(row)).toEqual([["3", "ingest", false], ["4", "api", false], ["not set", "lab admin", false]]);
    expect(row.differs).toBe(true);
  });
  it("puts the rows that are not what Git says first, then those that differ between parts, then the rest by name", () => {
    const off = rows([conns("ingest", "3"), conns("api", "9")], expected);
    expect(off.map((r) => r.name)).toEqual(["RIVOLT_DB_MAX_CONNS", "RIVOLT_ROLE", "RIVOLT_SITE", "RIVOLT_KEK"]);
    expect(say(off[0])).toEqual([["3", "ingest", false], ["9", "lab api", true], ["4", "cloud api", false]]);
    const fine = rows([conns("ingest", "3"), conns("api", "4")], expected);
    expect(fine.map((r) => r.name)).toEqual(["RIVOLT_DB_MAX_CONNS", "RIVOLT_ROLE", "RIVOLT_SITE", "RIVOLT_KEK"]);
  });
});

describe("deployView", () => {
  it("all well: one line, a column per part that runs and per standby part Git has, and no warning", () => {
    const v = deployView(C(healthy));
    expect(v.headline).toBe("v1.5.50 is running everywhere, settings as expected.");
    expect(v.warnings).toEqual([]);
    expect(v.columns.map((c) => [c.title, c.reporting, c.pods.length])).toEqual([["lab api", true, 2], ["lab jobs", true, 1], ["cloud api", false, 0], ["cloud jobs", false, 0]]);
    expect(v.names).toEqual(["RIVOLT_KEK", "RIVOLT_ROLE", "RIVOLT_SITE"]);
    expect(v.columns[2].vars.get("RIVOLT_SITE")?.value).toBe("cloud");
  });
  it("parts that differ by role are not a fault, nor is a setting only one of them has", () => {
    const v = deployView(C([R("api-1", "api", { vars: lab("api", [V("RIVOLT_OIDC_PROVIDERS", "hydra"), V("RIVOLT_DB_MAX_CONNS", "12")]) }), R("jobs-1", "jobs", { vars: lab("jobs", [V("RIVOLT_DB_MAX_CONNS", "5")]) })]));
    expect(v.warnings).toEqual([]);
  });
  it("names two pods of one part that differ; a pod that was replaced is not one of them", () => {
    const odd = R("api-2", "api", { vars: lab("api", [V("RIVOLT_RADAR", "1")]) });
    expect(deployView(C([R("api-1", "api"), odd, R("jobs-1", "jobs")])).warnings).toEqual([{ column: "lab/api", name: "RIVOLT_RADAR", text: "lab api: RIVOLT_RADAR is not the same on all its pods." }]);
    expect(deployView(C([R("api-1", "api"), { ...odd, running: false }, R("jobs-1", "jobs")])).warnings).toEqual([]);
  });
  it("names a value that is not what Git says, and a setting the pod started without", () => {
    const v = deployView(C(healthy, [E("lab", "api", [V("RIVOLT_SITE", "cloud"), V("RIVOLT_RADAR", "1"), V("RIVOLT_KEK")]), E("lab", "jobs")]));
    expect(v.warnings.map((w) => w.text)).toEqual(["lab api: RIVOLT_SITE is lab, Git says cloud.", "lab api: Git sets RIVOLT_RADAR, and the pod started without it."]);
    expect(v.headline).toBe("2 things are off.");
  });
  it("names a part on another release, and a part Git has that runs no pod", () => {
    const v = deployView(C([R("api-1", "api", { started_at: "2026-12-07T11:00:00Z" }), R("jobs-1", "jobs", { version: "1.5.49" })]));
    expect(v.warnings.map((w) => w.text)).toEqual(["lab jobs runs v1.5.49, not v1.5.50."]);
    expect(v.headline).toBe("1 thing is off.");
    expect(deployView(C([R("api-1", "api")])).warnings.map((w) => w.text)).toEqual(["lab jobs: Git has this part, and no pod of it is running."]);
    expect(deployView(C([R("api-1", "api"), R("api-2", "api", { version: "1.5.49" }), R("jobs-1", "jobs")])).warnings.map((w) => w.text)).toEqual(["lab api: its pods run different releases, v1.5.50 and v1.5.49."]);
  });
  it("says plainly that Git's settings are not available, and when nothing reports", () => {
    const git = "Git's settings not available, so nothing is compared with Git.";
    expect(deployView(C(healthy, [])).headline).toBe(`v1.5.50 is running everywhere. ${git}`);
    const behind = healthy.map((r) => (r.pod === "jobs-1" ? { ...r, version: "1.5.49" } : r));
    expect(deployView(C(behind, [])).headline).toBe(`1 thing is off. ${git}`);
    expect(deployView({ reports: [], expected: null, keep_days: 30, max: 400 }).headline).toBe("No server part is reporting.");
  });
  it("lists what each release added, removed and changed, newest first, naming the parts once", () => {
    const old = (pod: string, role: string, version: string, at: string, extra: DeployVar[]) => R(pod, role, { version, started_at: at, running: false, vars: lab(role, extra) });
    const v = deployView(C([
      ...healthy.map((r) => ({ ...r, vars: lab(r.role, [V("RIVOLT_NEW", "1"), V("RIVOLT_LIMIT", "20"), V("RIVOLT_KEY2")]) })),
      old("api-48", "api", "1.5.48", "2026-12-05T10:00:00Z", [V("RIVOLT_LIMIT", "10"), V("RIVOLT_KEY2")]),
      old("jobs-48", "jobs", "1.5.48", "2026-12-05T10:00:00Z", [V("RIVOLT_LIMIT", "10"), V("RIVOLT_KEY2")]),
      old("api-49", "api", "1.5.49", "2026-12-06T10:00:00Z", [V("RIVOLT_LIMIT", "10"), V("RIVOLT_KEY2"), V("RIVOLT_GONE", "x")]),
    ]));
    expect(v.releases.map((r) => [r.version, r.changes.map((c) => [c.name, c.kind, c.from, c.to, c.parts])])).toEqual([
      ["1.5.50", [
        ["RIVOLT_GONE", "removed", "x", undefined, ["lab api"]],
        ["RIVOLT_LIMIT", "changed", "10", "20", ["lab api", "lab jobs"]],
        ["RIVOLT_NEW", "added", undefined, "1", ["lab api", "lab jobs"]],
      ]],
      ["1.5.49", [["RIVOLT_GONE", "added", undefined, "x", ["lab api"]]]],
    ]);
  });
});

describe("cellText", () => {
  it("says why a value is not there", () => {
    expect(cellText(V("A", "7"))).toBe("7");
    expect(cellText(V("A"))).toBe("secret, set");
    expect(cellText(V("A", undefined, "not_cleared"))).toBe("not cleared yet");
    expect(cellText(V("A", undefined, "withheld"))).toBe("set, value not recorded");
    expect(cellText(undefined)).toBe("");
  });
});

describe("deployConfig.get", () => {
  afterEach(() => vi.restoreAllMocks());
  it("reads the admin route", async () => {
    const body = { reports: [], expected: [], keep_days: 30, max: 400 };
    const f = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }));
    await expect(deployConfig.get()).resolves.toEqual(body);
    expect(String(f.mock.calls[0][0])).toContain("/api/admin/config/deploy");
  });
});
