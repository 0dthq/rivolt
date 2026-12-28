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
  // How long the session ran (cut_off), or how long the power is known to have stayed low (power_drop).
  minutes?: number;
  // The power came back, or charging went on. Absent says only that no reading shows it.
  resumed?: boolean;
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
  worked: { started_at: string; kwh: number | null; peak_kw: number | null; minutes: number; same_stop: boolean; network: string; tz: string } | null;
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

export const NOT_KNOWN = "Rivolt sees what the truck reported, not its fault codes, and a charger error doesn't show which side caused it.";
export const NOT_A_DIAGNOSIS = `This is a hint, not a diagnosis. ${NOT_KNOWN}`;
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

// What happened at a stop, in order: failed plug-ins are counted together at the first one, the rest keep their own time.
export function stopLines(s: ProblemStop): string[] {
  const out: string[] = [];
  const failed = s.events.filter((e) => e.kind === "failed");
  for (const e of s.events) {
    const soc = e.soc == null ? "" : ` at ${Math.round(e.soc)}%`;
    const t = clockText(e.at, s.tz);
    if (e === failed[0]) {
      const reasons = [...new Set(failed.map((f) => f.text))].join("; ");
      out.push(`${t}: at least ${plural(Math.max(failed.length, s.failed_at_least), "plug-in")} added nothing. ${reasons}.`);
    } else if (e.kind === "cut_off") {
      const ran = e.minutes != null ? ` after ${plural(e.minutes, "minute")}` : "";
      const kw = e.kw_before != null && e.kw_before > 0 ? `, running at ${e.kw_before} kW` : "";
      out.push(`${t}: charging ended${ran}${soc}${kw}. ${e.text}.`);
    } else if (e.kind === "power_drop") {
      out.push(`${t}: power fell from ${e.kw_before} to ${e.kw_after} kW${soc}${lowFor(e)}.`);
    } else if (e.kind === "error") {
      out.push(`${t}: ${e.text.charAt(0).toLowerCase()}${e.text.slice(1)}${soc}${e.resumed ? ", and charging went on" : ""}.`);
    }
  }
  return out;
}

// Only what the readings show: how long it was low before it came back, or that it was still low at the last one.
function lowFor(e: ProblemEvent): string {
  if (!e.minutes) return "";
  return e.resumed ? ` for ${plural(e.minutes, "minute")}` : ` and was still low ${plural(e.minutes, "minute")} later`;
}

export function workedText(s: ProblemStop): string {
  const w = s.worked;
  if (!w) return "No later session that worked is recorded.";
  const kw = w.peak_kw ? `, up to ${w.peak_kw} kW` : "";
  const kwh = w.kwh ? `, ${w.kwh} kWh` : "";
  const zone = zoneText(w.started_at, w.tz);
  const clock = `${clockText(w.started_at, w.tz)}${zone === zoneText(w.started_at, s.tz) ? "" : ` ${zone}`}`;
  const when = dayText(w.started_at, w.tz) === dayText(s.started_at, s.tz) ? clock : `${dayText(w.started_at, w.tz)}, ${clock}`;
  const where = w.same_stop ? "at the same place" : s.place === "home" ? "at home" : w.network ? `at another stop (${w.network})` : "at another stop";
  return `Worked next: ${when}, ${where}${kwh}${kw}.`;
}

export type Hint = { code: "none" | "one_stop" | "one_site" | "several_sites" | "mixed" | "unclear"; text: string };

const paymentOnly = (e: ProblemEvent) => e.state === "charging_payment_error";
export const KIND_TEXT = {
  failed: "plug-ins that added nothing",
  cut_off: "charging that ended early",
  power_drop: "sharp drops in power",
  error: "errors while charging",
} as const;

// The pattern in the picked stops. Several places point at the truck only when the same kind of problem was recorded at each. A failed payment says
// nothing about the truck or the charger's power, and neither does a home session that was only stopped: an owner or a schedule does that too.
export function hintOf(stops: ProblemStop[]): Hint {
  const placed = stops.filter((s) => s.events.some((e) => !paymentOnly(e)));
  if (placed.length === 0) return { code: "none", text: stops.length ? "Only failed payments, which say nothing about the truck." : "" };
  const real = placed.filter((s) => s.place !== "home" || s.suggested);
  const stopped = placed.length - real.length;
  const notes = stopped ? [`${plural(stopped, "home stop")} with no error ${stopped === 1 ? "isn't" : "aren't"} counted, as an owner or a schedule can also stop a charge.`] : [];
  const unplaced = real.filter((s) => s.site === 0).length;
  if (unplaced) notes.push(`${plural(unplaced, "stop")} had no place recorded and ${unplaced === 1 ? "isn't" : "aren't"} counted.`);
  const hint = (code: Hint["code"], text: string): Hint => ({ code, text: [text, ...notes].join(" ") });
  if (real.length === 0) return hint("unclear", "There is no clear pattern.");

  const sites = new Set(real.filter((s) => s.site > 0).map((s) => s.site));
  if (sites.size >= 2) {
    // The kind of problem seen at the most places.
    const [kind, at] = (Object.keys(KIND_TEXT) as ProblemEvent["kind"][])
      .map((k) => [k, real.filter((s) => s.site > 0 && s.events.some((e) => e.kind === k && !paymentOnly(e)))] as const)
      .map(([k, ss]) => [k, ss, new Set(ss.map((s) => s.site)).size] as const)
      .reduce((a, b) => (b[2] > a[2] ? b : a));
    const n = new Set(at.map((s) => s.site)).size;
    if (n < 2) return hint("mixed", `Problems were recorded at ${sites.size} different places, but not the same kind, so there is no clear pattern.`);
    const home = at.some((s) => s.place === "home") ? ", home included" : "";
    return hint("several_sites", `The same kind of problem (${KIND_TEXT[kind]}) was recorded at ${n} different places${home}, so it may be the truck.`);
  }
  if (real.length === 1) return hint("one_stop", "This is a single stop, which is too little to see a pattern.");
  if (unplaced) return hint("unclear", "There is no clear pattern.");
  const ok = real[0].site_worked > 0 ? ` ${plural(real[0].site_worked, "other session")} there went through.` : "";
  return hint("one_site", `These stops were all at one place, so it may be that charger.${ok}`);
}

// What the picked stops have in common, in one sentence that says no more than their events do.
export function summaryOf(stops: ProblemStop[]): string {
  const events = stops.flatMap((s) => s.events);
  const kinds = (Object.keys(KIND_TEXT) as ProblemEvent["kind"][]).filter((k) => events.some((e) => e.kind === k && !paymentOnly(e))).map((k) => KIND_TEXT[k] as string);
  if (events.some(paymentOnly)) kinds.push("failed payments");
  return `Charging my Rivian had problems at ${plural(stops.length, "stop")}: ${kinds.join(", ")}.`;
}

const oldestFirst = (stops: ProblemStop[]) => [...stops].sort((a, b) => a.started_at.localeCompare(b.started_at));

// The stops as they are sent, in the text and in the pictures: "stopped" as recorded, without the page's note on what else can cause it.
export const asSent = (stops: ProblemStop[]): ProblemStop[] =>
  stops.map((s) => ({ ...s, events: s.events.map((e) => (e.state === "charging_user_stopped" ? { ...e, text: "Recorded as stopped" } : e)) }));

// The description to paste: what was recorded. The hint about the cause (hintOf) is for the owner, on the page only.
export function reportText(picked: ProblemStop[], truck: ReportTruck): string {
  const stops = oldestFirst(asSent(picked));
  const lines: string[] = [summaryOf(stops), "", "WHAT HAPPENED (local time at each place)"];
  for (const s of stops) {
    lines.push("", `${dayText(s.started_at, s.tz)} (${zoneText(s.started_at, s.tz)}), ${placeText(s)}`);
    for (const l of stopLines(s)) lines.push(`- ${l}`);
    lines.push(`- ${workedText(s)}`);
  }
  lines.push("", "WHAT I'M ASKING FOR", ...ASKS.map((a) => `- ${a}`), "", "WHAT ISN'T KNOWN", NOT_KNOWN, "");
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
