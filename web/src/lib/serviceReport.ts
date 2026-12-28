// The service report: the charging problems its owner picked, as text to paste into Rivian's app and up to three pictures. Everything is
// made in the browser from GET /api/service-prep/{vehicleID}; nothing is sent anywhere. It says what was recorded and what is not known, never
// what is broken.

export type ProblemEvent = {
  charge_id: string;
  kind: "failed" | "cut_off" | "power_drop" | "error";
  at: string;
  state?: string;
  text: string;
  kw_before?: number;
  kw_after?: number;
  soc?: number;
  kwh?: number;
  minutes?: number;
};
export type PowerTrace = { charge_id: string; started_at: string; points: { s: number; kw: number; soc: number | null }[] };
export type ProblemStop = {
  id: string;
  place: "home" | "away" | "unknown";
  fast: boolean;
  network: string;
  area: string;
  tz: string;
  // Stops with one number were at the same place; 0 when the place wasn't recorded.
  site: number;
  site_worked: number;
  started_at: string;
  ended_at: string;
  failed_at_least: number;
  events: ProblemEvent[];
  worked: { started_at: string; kwh: number | null; peak_kw: number | null; minutes: number; same_stop: boolean; network: string } | null;
  suggested: boolean;
  power: PowerTrace[];
};
export type ChargeProblems = {
  version: number;
  from: string;
  to: string;
  fast_sessions: number;
  power_checked: number;
  stops: ProblemStop[];
};

export type ReportTruck = { software: string | null; odometer: string | null };

export const NOT_A_DIAGNOSIS =
  "This is a hint, not a diagnosis. Rivolt sees what the truck reported, not its fault codes, and a charger error doesn't show which side caused it.";
export const INDEPENDENT = "Made with Rivolt from the owner's own records. Rivolt is not connected to Rivian, and Rivian has not reviewed this.";
export const ASKS = [
  "Pull the truck's logs for these dates and times.",
  "Inspect the charge port and the AC and DC charging parts.",
  "Tell me which fault codes you find and what they mean.",
];

const time = (iso: string, tz: string, opts: Intl.DateTimeFormatOptions) => {
  try {
    return new Date(iso).toLocaleString("en-US", { ...opts, timeZone: tz });
  } catch {
    return new Date(iso).toLocaleString("en-US", { ...opts, timeZone: "UTC" });
  }
};
export const dayText = (iso: string, tz: string) => time(iso, tz, { month: "short", day: "numeric", year: "numeric" });
export const clockText = (iso: string, tz: string) => time(iso, tz, { hour: "numeric", minute: "2-digit" }).replace(/\u202f/g, " ");
// The zone is named, since a trip's stops can be in several.
export const zoneText = (iso: string, tz: string) => time(iso, tz, { timeZoneName: "short", hour: "numeric" }).split(/[\s\u202f]/).pop() ?? "";

export function placeText(s: ProblemStop): string {
  if (s.place === "home") return "Home";
  const parts = [s.network, s.area].filter(Boolean);
  return parts.length ? parts.join(", ") : "Place not recorded";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What happened at a stop, one line per kind of thing: failed plug-ins are counted together, the rest keep their own time.
export function stopLines(s: ProblemStop): string[] {
  const out: string[] = [];
  const failed = s.events.filter((e) => e.kind === "failed");
  if (failed.length) {
    const reasons = [...new Set(failed.map((e) => e.text))].join("; ");
    out.push(`${clockText(failed[0].at, s.tz)}: at least ${plural(Math.max(failed.length, s.failed_at_least), "plug-in")} added nothing. ${reasons}.`);
  }
  for (const e of s.events) {
    const soc = e.soc == null ? "" : ` at ${Math.round(e.soc)}%`;
    const t = clockText(e.at, s.tz);
    if (e.kind === "cut_off") {
      const ran = e.minutes != null ? ` after ${plural(e.minutes, "minute")}` : "";
      const kw = e.kw_before != null && e.kw_before > 0 ? `, running at ${e.kw_before} kW` : "";
      out.push(`${t}: charging ended${ran}${soc}${kw}. ${e.text}.`);
    } else if (e.kind === "power_drop") {
      out.push(`${t}: power fell from ${e.kw_before} to ${e.kw_after} kW${soc} and stayed low.`);
    } else if (e.kind === "error") {
      out.push(`${t}: ${e.text.charAt(0).toLowerCase()}${e.text.slice(1)}${soc}, and charging went on.`);
    }
  }
  return out;
}

export function workedText(s: ProblemStop): string {
  const w = s.worked;
  if (!w) return "No later session that worked is recorded.";
  const kw = w.peak_kw ? `, up to ${w.peak_kw} kW` : "";
  const kwh = w.kwh ? `, ${w.kwh} kWh` : "";
  const when = dayText(w.started_at, s.tz) === dayText(s.started_at, s.tz) ? clockText(w.started_at, s.tz) : `${dayText(w.started_at, s.tz)}, ${clockText(w.started_at, s.tz)}`;
  const where = w.same_stop ? "at the same place" : s.place === "home" ? "at home" : w.network ? `at another stop (${w.network})` : "at another stop";
  return `Worked next: ${when}, ${where}${kwh}${kw}.`;
}

export type Hint = { code: "none" | "one_stop" | "one_site" | "several_sites" | "unplaced"; text: string };

// The pattern in the picked stops. A stop where only the payment failed says nothing about the truck or the charger's power.
export function hintOf(stops: ProblemStop[]): Hint {
  const real = stops.filter((s) => s.events.some((e) => e.state !== "charging_payment_error"));
  if (real.length === 0) return { code: "none", text: "" };
  const sites = new Set(real.filter((s) => s.site > 0).map((s) => s.site));
  const unplaced = real.filter((s) => s.site === 0).length;
  const left = unplaced && sites.size ? ` ${plural(unplaced, "stop")} had no place recorded and ${unplaced === 1 ? "isn't" : "aren't"} counted.` : "";
  if (sites.size >= 2) {
    const home = real.some((s) => s.place === "home") ? ", home included" : "";
    return { code: "several_sites", text: `This happened at ${sites.size} different places${home}, so it may be the truck.${left}` };
  }
  if (real.length === 1) return { code: "one_stop", text: "This is a single stop, which is too little to see a pattern." };
  if (sites.size === 0) return { code: "unplaced", text: "No place was recorded for these stops, so there is no pattern to see." };
  const s = real.find((x) => x.site > 0)!;
  const ok = s.site_worked > 0 ? ` ${plural(s.site_worked, "other session")} there went through.` : "";
  return { code: "one_site", text: `This only happened at one place, so it may be that charger.${ok}${left}` };
}

const oldestFirst = (stops: ProblemStop[]) => [...stops].sort((a, b) => a.started_at.localeCompare(b.started_at));

// The description to paste.
export function reportText(picked: ProblemStop[], truck: ReportTruck): string {
  const stops = oldestFirst(picked);
  const lines: string[] = ["Charging keeps failing or stopping early on my Rivian.", hintOf(stops).text, "", "WHAT HAPPENED (local time at each place)"];
  for (const s of stops) {
    lines.push("", `${dayText(s.started_at, s.tz)} (${zoneText(s.started_at, s.tz)}), ${placeText(s)}`);
    for (const l of stopLines(s)) lines.push(`- ${l}`);
    lines.push(`- ${workedText(s)}`);
  }
  lines.push("", "WHAT I'M ASKING FOR", ...ASKS.map((a) => `- ${a}`), "", "WHAT ISN'T KNOWN", NOT_A_DIAGNOSIS, "");
  if (truck.software) lines.push(`Software now: ${truck.software}`);
  if (truck.odometer) lines.push(`Odometer now: ${truck.odometer}`);
  lines.push("", INDEPENDENT);
  return lines.filter((l, i) => !(l === "" && lines[i - 1] === "")).join("\n");
}

export type ChartPick = { stop: ProblemStop; trace: PowerTrace; events: ProblemEvent[] };

// The power charts worth a picture, clearest first: a sharp drop, then a session that was cut off, then a passing fault.
export function chartPicks(picked: ProblemStop[], max: number): ChartPick[] {
  const rank = { power_drop: 0, cut_off: 1, error: 2, failed: 3 };
  const all: (ChartPick & { r: number })[] = [];
  for (const stop of picked) {
    for (const trace of stop.power) {
      const events = stop.events.filter((e) => e.charge_id === trace.charge_id && e.kind !== "failed");
      if (events.length) all.push({ stop, trace, events, r: Math.min(...events.map((e) => rank[e.kind])) });
    }
  }
  all.sort((a, b) => a.r - b.r || b.trace.started_at.localeCompare(a.trace.started_at));
  return all.slice(0, max).map(({ stop, trace, events }) => ({ stop, trace, events }));
}

export const listOrder = oldestFirst;
