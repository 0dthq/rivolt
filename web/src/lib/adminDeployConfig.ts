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
// expected_release is the image tag Git's settings were rendered with; absent from a chart that does not publish it.
export type DeployConfig = { reports: DeployReport[]; expected: DeployExpected[] | null; expected_release?: string; keep_days: number; max: number };

export const deployConfig = { get: () => api.get<DeployConfig>("/api/admin/config/deploy") };

// A column: one server part. reporting is false for a part that runs no pods (the cloud standby): its values are what Git gives it.
export type DeployColumn = { key: string; site: string; mode: string; title: string; reporting: boolean; pods: string[]; vars: Map<string, DeployVar> };
export type DeployWarning = { text: string; column: string; name?: string; git?: string }; // git: set when the part is not as Git says
export type DeployChange = { name: string; kind: "added" | "removed" | "changed"; from?: string; to?: string; parts: string[] };
// again: the settings changed between two starts of this version, not with it.
export type DeployRelease = { version: string; since: string; changes: DeployChange[]; again?: boolean };
export type DeployView = {
  headline: string;
  columns: DeployColumn[];
  names: string[];
  rendered: Set<string>; // the settings Git renders for any part; the others come from a Secret or the pod spec
  warnings: DeployWarning[];
  releases: DeployRelease[]; // newest first; the oldest version seen has nothing before it to compare with
  from?: string; // what changed is known from then on: the first start compared, never before what is kept
};

const MODES = ["ingest", "api", "jobs", "all", "admin"];
const modeOf = (r: DeployReport) => (r.admin_only ? "admin" : r.demo ? `${r.role || "all"} (demo)` : r.role || "all");
const keyOf = (site: string, mode: string) => `${site}/${mode}`;
// titleOf names a part; where there is only one place to run in, by its mode alone.
const titleOf = (site: string, mode: string, onePlace: boolean) => (site && !onePlace ? `${site} ${mode}` : mode);
// oneSite: the pods running and Git's parts name one site at most, as on preview, which has no cloud side.
const oneSite = (c: DeployConfig) => new Set([...c.reports.filter((r) => r.running), ...(c.expected ?? [])].map((p) => p.site).filter(Boolean)).size < 2;

// A roll takes a few minutes, the API's canary about five; a part still behind after this is worth a warning.
const ROLL_MS = 15 * 60_000;

// onGit: whether a pod's release is the one whose image tag Git's settings were rendered with. A commit-tagged pod's version
// ends in that tag (v1.6.0-dev.3+sha-abc1234), a release's is the tag.
const onGit = (version: string, tag: string | undefined) => !!tag && (version === tag || version.endsWith(`+${tag}`));

// releaseState judges the releases the pods are on against the target, the release of the pod started last, running or not: a new
// pod that keeps crashing is silent for minutes at a time and is still where the roll is going.
function releaseState(c: DeployConfig, now: number) {
  const all = newestFirst(c.reports);
  const target = all[0]?.version ?? "";
  const running = all.filter((r) => r.running);
  const targetRuns = running.some((r) => r.version === target);
  // A release Git names, with no pod of the target running, is one that was given up and put back: nothing is behind it.
  const behind = (v: string) => v !== target && (targetRuns || !onGit(v, c.expected_release));
  // How long v has been behind: since the first pod of another release that started after v's last one. So the clock is not reset
  // by further releases, nor by a crash, which keeps the pod's start.
  const overdue = (v: string) => {
    const last = Math.max(...all.filter((r) => r.version === v).map((r) => t(r.started_at)));
    const after = all.filter((r) => r.version !== v && t(r.started_at) > last).map((r) => t(r.started_at));
    return behind(v) && (!after.length || now - Math.min(...after) >= ROLL_MS);
  };
  const rolling = running.some((r) => behind(r.version) && !overdue(r.version));
  return { target, rolling, behind, overdue, newest: rolling ? target : (running[0]?.version ?? "") };
}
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

// offLine counts the settings that are not as Git says, and apart from them whatever else is wrong.
function offLine(warnings: DeployWarning[]) {
  const settings = new Set(warnings.filter((w) => w.git !== undefined).map((w) => w.name)).size;
  const other = warnings.filter((w) => w.git === undefined).length;
  const differ = settings === 1 ? "1 setting differs from Git" : `${settings} settings differ from Git`;
  if (!settings) return `${other === 1 ? "1 thing is" : `${other} things are`} off.`;
  if (!other) return `${differ}.`;
  return `${differ}, and ${other === 1 ? "1 other thing is" : `${other} other things are`} off.`;
}

export function deployView(c: DeployConfig, now = Date.now()): DeployView {
  const running = group(c.reports.filter((r) => r.running));
  const expected = new Map((c.expected ?? []).map((e) => [keyOf(e.site, e.role), e]));
  const sites = new Set([...running.values()].map((p) => p[0].site));
  const onePlace = oneSite(c);
  const columns: DeployColumn[] = [...running].map(([key, pods]) => ({
    key, site: pods[0].site, mode: modeOf(pods[0]), title: titleOf(pods[0].site, modeOf(pods[0]), onePlace), reporting: true,
    pods: pods.map((p) => p.pod), vars: byName(pods[0].vars),
  }));
  const warnings: DeployWarning[] = [];
  for (const [key, e] of expected) {
    if (running.has(key)) continue;
    const title = titleOf(e.site, e.role, onePlace);
    // A site where some part runs should have all of Git's parts running; a site with none is a standby, where there are two.
    if (onePlace || sites.has(e.site)) warnings.push({ column: key, text: `${title}: Git has this part, and no pod of it is running.` });
    else columns.push({ key, site: e.site, mode: e.role, title, reporting: false, pods: [], vars: byName(e.vars) });
  }
  const order = (m: string) => (MODES.indexOf(m) + 1 || MODES.length + 1);
  columns.sort((a, b) => Number(b.reporting) - Number(a.reporting) || a.site.localeCompare(b.site) || order(a.mode) - order(b.mode));

  const release = releaseState(c, now);
  let skipped = false; // a part whose settings Git speaks of another release than its pods are on
  for (const [key, pods] of running) {
    const title = titleOf(pods[0].site, modeOf(pods[0]), onePlace);
    const versions = [...new Set(pods.map((p) => p.version))];
    // While a release rolls out, parts and pods are on two releases: that is a warning only once one has been behind too long.
    if (versions.some(release.overdue)) {
      const text = versions.length > 1
        ? `${title}: its pods run different releases, ${versions.map(releaseName).join(" and ")}.`
        : `${title} runs ${releaseName(versions[0])}, not ${releaseName(release.target)}.`;
      warnings.push({ column: key, text });
    }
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
    // Git's settings are those of one release, and only a pod on it is held to them.
    const held = c.expected_release
      ? pods.find((p) => onGit(p.version, c.expected_release))
      : release.rolling ? pods.find((p) => p.version === release.target) : pods[0];
    if (want && !held) skipped = true;
    if (!want || !held) continue;
    const heldVars = byName(held.vars);
    for (const [name, w] of byName(want.vars)) {
      const has = heldVars.get(name);
      const git = w.value ?? "";
      if (!has) warnings.push({ column: key, name, git, text: `${title}: Git sets ${name}, and the pod started without it.` });
      else if (!same(has, w)) warnings.push({ column: key, name, git, text: `${title}: ${name} is ${has.value}, Git says ${w.value}.` });
    }
  }

  let headline = "No server part is reporting.";
  if (running.size) {
    const where = warnings.length ? "" : `${releaseName(release.newest)} is ${release.rolling ? "rolling out" : "running everywhere"}`;
    // Without Git's settings nothing was compared, and the line says so: no warnings is not "as expected".
    const git = expected.size ? "" : " Git's settings not available, so nothing is compared with Git.";
    headline = warnings.length
      ? `${offLine(warnings)}${git}`
      : `${where}${expected.size && !release.rolling && !skipped ? ", settings as expected." : `.${git}`}`;
  }
  // A setting Git gives a part gets a row even when no pod has it.
  const names = [...new Set([...columns.flatMap((col) => [...col.vars.keys()]), ...warnings.flatMap((w) => (w.name ? [w.name] : []))])].sort();
  const rendered = new Set((c.expected ?? []).flatMap((e) => (e.vars ?? []).map((v) => v.name)));
  return { headline, columns, names, rendered, warnings, ...changed(c, onePlace, now) };
}

// A table row: one line per value the parts have, with the parts that have it; a value every part has gets no parts. git is what Git
// says where a part has something else ("" when Git's value is hidden).
export type DeployLine = { text: string; hidden: boolean; off: boolean; git?: string; parts: string[] };
export type DeployRow = { name: string; lines: DeployLine[]; differs: boolean; off: boolean };

// settingRows: first the rows that are not what Git says, then those where lab and cloud differ for the same part, then the rest, each
// by name. Parts of different roles may well have different values: that is what Git gives them, and no difference.
export function settingRows(view: DeployView): DeployRow[] {
  const marked = new Map(view.warnings.filter((w) => w.name).map((w) => [`${w.column} ${w.name}`, w]));
  const rows = view.names.map((name) => {
    const lines = new Map<string, { line: DeployLine; columns: DeployColumn[] }>();
    const byMode = new Map<string, Set<string>>();
    for (const col of view.columns) {
      const v = col.vars.get(name);
      const w = marked.get(`${col.key} ${name}`);
      if (!v) {
        // A standby's values are what Git renders: a setting Git renders for no part is unknown there, not "not set".
        if (!col.reporting && !view.rendered.has(name)) continue;
        // A part without the setting is worth a word only when Git gives it one, or the same part of the other site has it.
        if (!w && !view.columns.some((o) => o.mode === col.mode && o.vars.has(name))) continue;
      }
      const text = v ? cellText(v) : "not set";
      const line: DeployLine = { text, hidden: !v || v.value == null, off: !!w, git: w?.git, parts: [] };
      const id = JSON.stringify([line.text, line.hidden, line.off, line.git]);
      const at = lines.get(id) ?? { line, columns: [] };
      at.columns.push(col);
      lines.set(id, at);
      byMode.set(col.mode, (byMode.get(col.mode) ?? new Set()).add(text));
    }
    // The parts this row speaks of: a site is named alone when a line has all of its among them.
    const shown = [...lines.values()].flatMap((l) => l.columns);
    const out = [...lines.values()].map(({ line, columns }) => {
      const parts = lines.size === 1 && line.text !== "not set" ? [] : partNames(columns, view.columns, shown);
      // "lab" for the parts of lab says nothing the value hasn't.
      return { ...line, parts: parts.length === 1 && parts[0] === line.text ? [] : parts };
    });
    return { name, lines: out, differs: [...byMode.values()].some((texts) => texts.size > 1), off: out.some((l) => l.off) };
  });
  return rows.sort((a, b) => Number(b.off) - Number(a.off) || Number(b.differs) - Number(a.differs) || a.name.localeCompare(b.name));
}

type Part = { site: string; mode: string; title: string };

// siteNames: a site's parts by its name alone when every one of them that is spoken of (shown) is among these, and there is more than
// one; rest is what is left to name one by one.
function siteNames(parts: Part[], shown: Part[]) {
  const whole = [...new Set(parts.map((p) => p.site))].filter((site) => {
    const of = shown.filter((p) => p.site === site);
    // A site whose parts are named without it is never named alone either.
    return site && of.length > 1 && of.some((p) => p.title !== p.mode) && of.every((p) => parts.some((q) => q.title === p.title));
  });
  return { whole, rest: parts.filter((p) => !whole.includes(p.site)) };
}

// partNames: whole sites first; then "ingest" when every site's ingest is among them and there is more than one (lab and the cloud
// standby), else each by its title.
function partNames(columns: DeployColumn[], all: DeployColumn[], shown: DeployColumn[]) {
  const { whole, rest } = siteNames(columns, shown);
  const names = rest.map((c) => {
    const mode = all.filter((o) => o.mode === c.mode);
    return mode.length > 1 && mode.every((o) => columns.includes(o as DeployColumn)) ? c.mode : c.title;
  });
  return [...new Set([...whole, ...names])];
}

function changed(c: DeployConfig, onePlace: boolean, now: number): Pick<DeployView, "releases" | "from"> {
  const builds = compared(c.reports);
  const from = builds.length ? new Date(Math.max(t(builds[0].since), now - c.keep_days * 86_400_000)).toISOString() : undefined;
  return { releases: releases(builds, onePlace), from };
}

// compared is the builds whose settings are compared, oldest first, with each one's pods by part.
function compared(reports: DeployReport[]) {
  const byVersion = new Map<string, DeployReport[]>();
  for (const r of reports) byVersion.set(r.version, [...(byVersion.get(r.version) ?? []), r]);
  const all = [...byVersion]
    .map(([version, rs]) => ({ version, since: rs.reduce((a, r) => (t(r.started_at) < t(a) ? r.started_at : a), rs[0].started_at), parts: group(rs) }))
    .sort((a, b) => t(a.since) - t(b.since));
  // A dev build is not a release: what it changed is counted to the next one. The build started last stays, being what runs now.
  return all.filter((r, i) => i === all.length - 1 || !/-dev\b/.test(r.version));
}

// releases lists what each release changed against the one before it, and what changed between two starts of one release, part by
// part: a part that only one of the two had says nothing.
function releases(inOrder: ReturnType<typeof compared>, onePlace: boolean): DeployRelease[] {
  const out: DeployRelease[] = [];
  for (let i = 0; i < inOrder.length; i++) {
    const { version, since, parts } = inOrder[i];
    const moved: [DeployReport, DeployReport][] = []; // the release's first start of a part against the part as it was left
    const again = new Map<string, [DeployReport, DeployReport][]>(); // by day: two starts of the release with different settings
    for (const [key, pods] of parts) {
      const starts = [...pods].reverse(); // oldest first
      // The part as it last started, before this release did, on an earlier one: a pod of a later roll back is not before it.
      let before: DeployReport | undefined;
      for (let j = i - 1; j >= 0 && !before; j--) before = inOrder[j].parts.get(key)?.find((r) => t(r.started_at) < t(starts[0].started_at));
      if (before) moved.push([before, starts[0]]);
      for (let k = 1; k < starts.length; k++) {
        const day = new Date(starts[k].started_at).toDateString();
        again.set(day, [...(again.get(day) ?? []), [starts[k - 1], starts[k]]]);
      }
    }
    if (i > 0) out.push({ version, since, changes: between(moved, onePlace) });
    for (const pairs of again.values()) {
      const changes = between(pairs, onePlace);
      const changed = pairs.filter(([a, b]) => between([[a, b]], onePlace).length).map(([, b]) => b.started_at);
      if (changes.length) out.push({ version, since: changed.sort((a, b) => t(a) - t(b))[0], changes, again: true });
    }
  }
  return out.sort((a, b) => t(b.since) - t(a.since));
}

// between is what differs from the first pod of each pair to the second, one line per change with the parts it happened in.
function between(pairs: [DeployReport, DeployReport][], onePlace: boolean): DeployChange[] {
  // A part is counted once however many of its pods are compared: parts are held by title.
  const changes = new Map<string, DeployChange & { of: Map<string, Part> }>();
  const had = new Map<string, Map<string, Part>>(); // per setting, the compared parts that had it before or have it now
  for (const [from, to] of pairs) {
    const was = byName(from.vars);
    const now = byName(to.vars);
    const part = { site: to.site, mode: modeOf(to), title: titleOf(to.site, modeOf(to), onePlace) };
    for (const name of new Set([...was.keys(), ...now.keys()])) {
      had.set(name, (had.get(name) ?? new Map()).set(part.title, part));
      const a = was.get(name);
      const b = now.get(name);
      if (a && b && same(a, b)) continue;
      const change = { name, kind: !a ? "added" : !b ? "removed" : ("changed" as DeployChange["kind"]), from: a && cellText(a), to: b && cellText(b), parts: [] as string[], of: new Map<string, Part>() };
      const id = JSON.stringify([change.name, change.kind, change.from, change.to]);
      const seen = changes.get(id) ?? change;
      seen.of.set(part.title, part);
      changes.set(id, seen);
    }
  }
  const named = [...changes.values()].map(({ of, ...change }) => {
    const { whole, rest } = siteNames([...of.values()], [...(had.get(change.name)?.values() ?? [])]);
    return { ...change, parts: [...whole, ...rest.map((p) => p.title)] };
  });
  return named.sort((a, b) => a.name.localeCompare(b.name));
}
