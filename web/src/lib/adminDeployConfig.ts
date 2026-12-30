import { api } from "./api";

// The admin site's Deploy config page (GET /api/admin/config/deploy): the RIVOLT_* settings each pod started with, what Git says each
// server part starts with, and what the two add up to. Values live in Git (Helm values in rivolt-infra); this only shows them. A setting
// that isn't on the server's allowlist comes with no value, only why (state). Kept out of api.ts so none of it ships in the driver bundle.

export type DeployVar = { name: string; value?: string | null; state?: "secret" | "not_cleared" | "withheld" };
export type DeployReport = {
  pod: string;
  site: string;
  role: string;
  version: string;
  admin_only: boolean;
  demo: boolean;
  started_at: string;
  running: boolean;
  vars: DeployVar[] | null;
};
export type DeployExpected = { site: string; role: string; vars: DeployVar[] | null };
export type DeployConfig = { reports: DeployReport[]; expected: DeployExpected[] | null; keep_days: number; max: number };

export const deployConfig = { get: () => api.get<DeployConfig>("/api/admin/config/deploy") };

// A column: one server part. reporting is false for a part that runs no pods (the cloud standby): its values are what Git gives it.
export type DeployColumn = { key: string; site: string; mode: string; title: string; reporting: boolean; pods: string[]; vars: Map<string, DeployVar> };
export type DeployWarning = { text: string; column: string; name?: string };
export type DeployChange = { name: string; kind: "added" | "removed" | "changed"; from?: string; to?: string; parts: string[] };
export type DeployRelease = { version: string; since: string; changes: DeployChange[] };
export type DeployView = {
  headline: string;
  columns: DeployColumn[];
  names: string[];
  warnings: DeployWarning[];
  releases: DeployRelease[]; // newest first; the oldest one seen has nothing to compare with and is left out
};

const MODES = ["ingest", "api", "jobs", "all", "admin"];
const modeOf = (r: DeployReport) => (r.admin_only ? "admin" : r.demo ? `${r.role || "all"} (demo)` : r.role || "all");
const keyOf = (site: string, mode: string) => `${site}/${mode}`;
const titleOf = (site: string, mode: string) => (site ? `${site} ${mode}` : mode);
const byName = (vars: DeployVar[] | null) => new Map((vars ?? []).map((v) => [v.name, v]));
const t = (iso: string) => Date.parse(iso) || 0;

export const releaseName = (v: string) => (/^\d/.test(v) ? `v${v}` : v || "an unknown release");

// cellText is what a table cell says; "" for a setting the part doesn't have.
export function cellText(v: DeployVar | undefined): string {
  if (!v) return "";
  if (v.value != null) return v.value;
  if (v.state === "secret") return "secret, set";
  if (v.state === "not_cleared") return "not cleared yet";
  return "set, value not recorded";
}

// same: two sightings of a setting agree. A hidden value can't be compared, so it agrees with any.
const same = (a: DeployVar, b: DeployVar) => a.value == null || b.value == null || a.value === b.value;

function newestFirst(reports: DeployReport[]) {
  return [...reports].sort((a, b) => t(b.started_at) - t(a.started_at));
}

function group(reports: DeployReport[]) {
  const parts = new Map<string, DeployReport[]>();
  for (const r of newestFirst(reports)) {
    const k = keyOf(r.site, modeOf(r));
    parts.set(k, [...(parts.get(k) ?? []), r]);
  }
  return parts;
}

export function deployView(c: DeployConfig): DeployView {
  const running = group(c.reports.filter((r) => r.running));
  const expected = new Map((c.expected ?? []).map((e) => [keyOf(e.site, e.role), e]));
  const sites = new Set([...running.values()].map((p) => p[0].site));
  const columns: DeployColumn[] = [...running].map(([key, pods]) => ({
    key, site: pods[0].site, mode: modeOf(pods[0]), title: titleOf(pods[0].site, modeOf(pods[0])), reporting: true,
    pods: pods.map((p) => p.pod), vars: byName(pods[0].vars),
  }));
  const warnings: DeployWarning[] = [];
  for (const [key, e] of expected) {
    if (running.has(key)) continue;
    const title = titleOf(e.site, e.role);
    // A site where some part runs should have all of Git's parts running; a site with none is a standby.
    if (sites.has(e.site)) warnings.push({ column: key, text: `${title}: Git has this part, and no pod of it is running.` });
    else columns.push({ key, site: e.site, mode: e.role, title, reporting: false, pods: [], vars: byName(e.vars) });
  }
  const order = (m: string) => (MODES.indexOf(m) + 1 || MODES.length + 1);
  columns.sort((a, b) => Number(b.reporting) - Number(a.reporting) || a.site.localeCompare(b.site) || order(a.mode) - order(b.mode));

  const newest = newestFirst(c.reports.filter((r) => r.running))[0];
  for (const [key, pods] of running) {
    const title = titleOf(pods[0].site, modeOf(pods[0]));
    const versions = [...new Set(pods.map((p) => p.version))];
    if (versions.length > 1) warnings.push({ column: key, text: `${title}: its pods run different releases, ${versions.map(releaseName).join(" and ")}.` });
    else if (versions[0] !== newest.version) warnings.push({ column: key, text: `${title} runs ${releaseName(versions[0])}, not ${releaseName(newest.version)}.` });
    const all = pods.map((p) => byName(p.vars));
    // Pods of two releases are expected to differ; that is already said.
    if (versions.length === 1) {
      for (const name of [...new Set(all.flatMap((m) => [...m.keys()]))].sort()) {
        const [first, ...rest] = all.map((m) => m.get(name));
        if (rest.some((v) => !v !== !first || (v && first && !same(v, first)))) {
          warnings.push({ column: key, name, text: `${title}: ${name} is not the same on all its pods.` });
        }
      }
    }
    const want = expected.get(key);
    if (!want) continue;
    for (const [name, w] of byName(want.vars)) {
      const has = all[0].get(name);
      if (!has) warnings.push({ column: key, name, text: `${title}: Git sets ${name}, and the pod started without it.` });
      else if (!same(has, w)) warnings.push({ column: key, name, text: `${title}: ${name} is ${has.value}, Git says ${w.value}.` });
    }
  }

  let headline = "No server part is reporting.";
  if (newest) {
    const where = warnings.length ? "" : `${releaseName(newest.version)} is running everywhere`;
    // Without Git's settings nothing was compared, and the line says so: no warnings is not "as expected".
    const git = expected.size ? "" : " Git's settings not available, so nothing is compared with Git.";
    headline = warnings.length
      ? `${warnings.length === 1 ? "1 thing is" : `${warnings.length} things are`} off.${git}`
      : `${where}${expected.size ? ", settings as expected." : `.${git}`}`;
  }
  const names = [...new Set(columns.flatMap((col) => [...col.vars.keys()]))].sort();
  return { headline, columns, names, warnings, releases: releases(c.reports) };
}

// A table row: one line per value the parts have, with the parts that have it; a value every part has gets no parts.
export type DeployLine = { text: string; hidden: boolean; off: boolean; parts: string[] };
export type DeployRow = { name: string; lines: DeployLine[]; differs: boolean; off: boolean };

// settingRows: first the rows that are not what Git says, then those that differ between parts, then the rest, each by name.
export function settingRows(view: DeployView): DeployRow[] {
  const marked = new Set(view.warnings.filter((w) => w.name).map((w) => `${w.column} ${w.name}`));
  const rows = view.names.map((name) => {
    const lines = new Map<string, { line: DeployLine; columns: DeployColumn[] }>();
    for (const col of view.columns) {
      const v = col.vars.get(name);
      const text = v ? cellText(v) : "not set";
      const off = marked.has(`${col.key} ${name}`);
      const id = JSON.stringify([text, !v || v.value == null, off]);
      const at = lines.get(id) ?? { line: { text, hidden: !v || v.value == null, off, parts: [] }, columns: [] };
      at.columns.push(col);
      lines.set(id, at);
    }
    const out = [...lines.values()].map(({ line, columns }) => ({ ...line, parts: lines.size === 1 ? [] : partNames(columns, view.columns) }));
    return { name, lines: out, differs: new Set(out.map((l) => l.text)).size > 1, off: out.some((l) => l.off) };
  });
  return rows.sort((a, b) => Number(b.off) - Number(a.off) || Number(b.differs) - Number(a.differs) || a.name.localeCompare(b.name));
}

// partNames: "ingest" when every site's ingest is among them and there is more than one (lab and the cloud standby), else each by its title.
function partNames(columns: DeployColumn[], all: DeployColumn[]) {
  const names = columns.map((c) => {
    const mode = all.filter((o) => o.mode === c.mode);
    return mode.length > 1 && mode.every((o) => columns.includes(o)) ? c.mode : c.title;
  });
  return [...new Set(names)];
}

// A table row: one line per value the parts have, with the parts that have it; a value every part has gets no parts.
export type DeployLine = { text: string; hidden: boolean; off: boolean; parts: string[] };
export type DeployRow = { name: string; lines: DeployLine[]; differs: boolean; off: boolean };

// settingRows: first the rows that are not what Git says, then those that differ between parts, then the rest, each by name.
export function settingRows(view: DeployView): DeployRow[] {
  const marked = new Set(view.warnings.filter((w) => w.name).map((w) => `${w.column} ${w.name}`));
  const rows = view.names.map((name) => {
    const lines = new Map<string, { line: DeployLine; columns: DeployColumn[] }>();
    for (const col of view.columns) {
      const v = col.vars.get(name);
      const text = v ? cellText(v) : "not set";
      const off = marked.has(`${col.key} ${name}`);
      const id = JSON.stringify([text, !v || v.value == null, off]);
      const at = lines.get(id) ?? { line: { text, hidden: !v || v.value == null, off, parts: [] }, columns: [] };
      at.columns.push(col);
      lines.set(id, at);
    }
    const out = [...lines.values()].map(({ line, columns }) => ({ ...line, parts: lines.size === 1 ? [] : partNames(columns, view.columns) }));
    return { name, lines: out, differs: new Set(out.map((l) => l.text)).size > 1, off: out.some((l) => l.off) };
  });
  return rows.sort((a, b) => Number(b.off) - Number(a.off) || Number(b.differs) - Number(a.differs) || a.name.localeCompare(b.name));
}

// partNames: "ingest" when every site's ingest is among them and there is more than one (lab and the cloud standby), else each by its title.
function partNames(columns: DeployColumn[], all: DeployColumn[]) {
  const names = columns.map((c) => {
    const mode = all.filter((o) => o.mode === c.mode);
    return mode.length > 1 && mode.every((o) => columns.includes(o)) ? c.mode : c.title;
  });
  return [...new Set(names)];
}

// releases lists what each release changed against the one before it, part by part: a part that only one of the two had says nothing.
function releases(reports: DeployReport[]): DeployRelease[] {
  const byVersion = new Map<string, DeployReport[]>();
  for (const r of reports) byVersion.set(r.version, [...(byVersion.get(r.version) ?? []), r]);
  const inOrder = [...byVersion]
    .map(([version, rs]) => ({ version, since: rs.reduce((a, r) => (t(r.started_at) < t(a) ? r.started_at : a), rs[0].started_at), parts: group(rs) }))
    .sort((a, b) => t(a.since) - t(b.since));
  const out: DeployRelease[] = [];
  for (let i = 1; i < inOrder.length; i++) {
    const changes = new Map<string, DeployChange>();
    for (const [key, pods] of inOrder[i].parts) {
      // The part as the last release before this one that had it left it.
      const before = inOrder.slice(0, i).reverse().find((r) => r.parts.has(key))?.parts.get(key);
      if (!before) continue;
      const was = byName(before[0].vars);
      const now = byName(pods[0].vars);
      const title = titleOf(pods[0].site, modeOf(pods[0]));
      for (const name of new Set([...was.keys(), ...now.keys()])) {
        const a = was.get(name);
        const b = now.get(name);
        if (a && b && same(a, b)) continue;
        const change: DeployChange = { name, kind: !a ? "added" : !b ? "removed" : "changed", from: a && cellText(a), to: b && cellText(b), parts: [] };
        const id = JSON.stringify([change.name, change.kind, change.from, change.to]);
        const seen = changes.get(id) ?? change;
        seen.parts.push(title);
        changes.set(id, seen);
      }
    }
    out.push({ version: inOrder[i].version, since: inOrder[i].since, changes: [...changes.values()].sort((a, b) => a.name.localeCompare(b.name)) });
  }
  return out.reverse();
}
