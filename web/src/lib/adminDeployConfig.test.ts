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
  const view = (reports: DeployReport[], expected: DeployExpected[]) => deployView(C(reports, expected));
  const rows = (reports: DeployReport[], expected: DeployExpected[]) => settingRows(view(reports, expected));
  const say = (r: ReturnType<typeof settingRows>[number]) => r.lines.map((l) => [l.text, l.parts.join(", "), l.git ?? ""]);
  const part = (role: string, extra: DeployVar[], more: Partial<DeployReport> = {}) => R(`${role}-1`, role, { vars: lab(role, extra), ...more });
  const conns = (n: string) => V("RIVOLT_DB_MAX_CONNS", n);
  const reports = (api = "4") => [part("ingest", [conns("3")]), part("api", [conns(api)])];
  // Git renders RIVOLT_SITE as the pod has it here, so only what a test changes is off.
  const expected = (cloudApi: DeployVar[] = [conns("4")], more: DeployVar[] = []) => ["lab", "cloud"].flatMap((site) => [
    E(site, "ingest", [V("RIVOLT_ROLE", "ingest"), V("RIVOLT_SITE", "lab"), conns("3"), ...more]),
    E(site, "api", [V("RIVOLT_ROLE", "api"), V("RIVOLT_SITE", "lab"), ...(site === "lab" ? [conns("4")] : cloudApi), ...more]),
  ]);
  const admin = R("admin-1", "all", { admin_only: true, vars: lab("all") });
  const find = (r: ReturnType<typeof settingRows>, name: string) => r.find((x) => x.name === name)!;

  it("says a value that every part with the setting has once, with no parts and no word about the others", () => {
    const one = expected([conns("4")], [V("RIVOLT_RADAR", "1")]).filter(Boolean);
    const all = rows([part("ingest", [conns("3"), V("RIVOLT_RADAR", "1")]), part("api", [conns("4"), V("RIVOLT_RADAR", "1")]), admin], one);
    expect(say(find(all, "RIVOLT_RADAR"))).toEqual([["1", "", ""]]);
    expect(say(find(all, "RIVOLT_KEK"))).toEqual([["secret, set", "", ""]]);
  });
  it("lists a value per part that Git wants, without calling it a difference", () => {
    const row = find(rows([...reports(), admin], expected()), "RIVOLT_DB_MAX_CONNS");
    expect(say(row)).toEqual([["3", "ingest", ""], ["4", "api", ""]]);
    expect(row.differs).toBe(false);
  });
  it("calls lab against cloud for one part a difference, set or not set", () => {
    const value = find(rows(reports(), expected([conns("8")])), "RIVOLT_DB_MAX_CONNS");
    expect(say(value)).toEqual([["3", "ingest", ""], ["4", "lab api", ""], ["8", "cloud api", ""]]);
    expect(value.differs).toBe(true);
    const unset = find(rows(reports(), expected([])), "RIVOLT_DB_MAX_CONNS");
    expect(say(unset)).toEqual([["3", "ingest", ""], ["4", "lab api", ""], ["not set", "cloud api", ""]]);
    expect(unset.differs).toBe(true);
  });
  it("does not call a setting unset on the standby that Git renders for no part", () => {
    // From the pod spec or a Secret: the pods have it, and nothing says the standby will not.
    const row = find(rows([part("ingest", [V("RIVOLT_APNS_TOPIC", "t")]), part("api", [V("RIVOLT_APNS_TOPIC", "t")])], expected()), "RIVOLT_APNS_TOPIC");
    expect(say(row)).toEqual([["t", "", ""]]);
    expect(row.differs).toBe(false);
  });
  it("names a site alone when all its parts with the setting share the value", () => {
    const both = [part("ingest", [V("RIVOLT_RADAR", "1")]), part("api", [V("RIVOLT_RADAR", "1")]), admin];
    // Git gives it to lab, and not to the standby.
    const lab_ = expected().map((e) => (e.site === "lab" ? { ...e, vars: [...e.vars!, V("RIVOLT_RADAR", "1")] } : e));
    expect(say(find(rows(both, lab_), "RIVOLT_RADAR"))).toEqual([["1", "lab", ""], ["not set", "cloud", ""]]);
    // The value is the site's own name: once is enough.
    const site = rows(reports(), expected().map((e) => (e.site === "cloud" ? { ...e, vars: e.vars!.map((v) => (v.name === "RIVOLT_SITE" ? V(v.name, "cloud") : v)) } : e)));
    expect(say(find(site, "RIVOLT_SITE"))).toEqual([["lab", "", ""], ["cloud", "", ""]]);
  });
  it("names the site alone in what a release changed", () => {
    const old = (role: string) => part(role, [], { pod: `${role}-0`, version: "1.5.49", running: false, started_at: "2026-12-29T00:00:00Z" });
    const now = (role: string) => part(role, [V("RIVOLT_RADAR", "1")]);
    const changes = view([old("ingest"), old("api"), now("ingest"), now("api")], []).releases[0].changes;
    expect(changes.map((c) => [c.name, c.parts.join(", ")])).toEqual([["RIVOLT_RADAR", "lab"]]);
  });
  it("does not call a Secret's setting unset on the standby, which Git does not render", () => {
    const row = find(rows(reports(), expected()), "RIVOLT_KEK");
    expect(say(row)).toEqual([["secret, set", "", ""]]);
    expect(row.differs).toBe(false);
  });
  it("puts what is not as Git says first, with what Git says, then lab against cloud, then the rest by name", () => {
    const all = rows(reports("9"), expected([conns("4")], [V("RIVOLT_RADAR", "1")]).map((e) => (e.site === "cloud" ? { ...e, vars: e.vars!.filter((v) => v.name !== "RIVOLT_RADAR") } : e)));
    expect(all.map((r) => r.name)).toEqual(["RIVOLT_DB_MAX_CONNS", "RIVOLT_RADAR", "RIVOLT_KEK", "RIVOLT_ROLE", "RIVOLT_SITE"]);
    expect(say(all[0])).toEqual([["3", "ingest", ""], ["9", "lab api", "4"], ["4", "cloud api", ""]]);
    expect(say(all[1])).toEqual([["not set", "lab", "1"]]);
  });
  it("counts the settings that differ from Git in the top line", () => {
    expect(view(reports("9"), expected()).headline).toBe("1 setting differs from Git.");
    expect(view([part("ingest", [conns("5")]), part("api", [conns("9")])], expected()).headline).toBe("1 setting differs from Git.");
    expect(view(reports("9"), expected([conns("4")], [V("RIVOLT_RADAR", "1")])).headline).toBe("2 settings differ from Git.");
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
    expect(v.headline).toBe("2 settings differ from Git.");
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
        ["RIVOLT_LIMIT", "changed", "10", "20", ["lab"]],
        ["RIVOLT_NEW", "added", undefined, "1", ["lab"]],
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
