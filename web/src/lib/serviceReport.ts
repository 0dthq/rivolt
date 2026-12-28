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

const lowerFirst = (s: string) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

// What happened at a stop, in order: failed plug-ins are counted together at the first one, the rest keep their own time.
export function stopLines(s: ProblemStop): string[] {
  const out: string[] = [];
  const failed = s.events.filter((e) => e.kind === "failed");
  for (const e of s.events) {
    const soc = e.soc == null ? "" : ` at ${Math.round(e.soc)}%`;
    const t = clockText(e.at, s.tz);
    if (e === failed[0]) {
      const reasons = [...new Set(failed.map((f) => f.text))].map((r, i) => (i === 0 ? r : lowerFirst(r))).join("; ");
      out.push(`${t}: at least ${plural(Math.max(failed.length, s.failed_at_least), "plug-in")} added nothing. ${reasons}.`);
    } else if (e.kind === "cut_off") {
      const ran = e.minutes != null ? ` after ${plural(e.minutes, "minute")}` : "";
      const kw = e.kw_before != null && e.kw_before > 0 ? `, running at ${e.kw_before} kW` : "";
      out.push(`${t}: charging ended${ran}${soc}${kw}. ${e.text}.`);
    } else if (e.kind === "power_drop") {
      out.push(`${t}: power fell from ${e.kw_before} to ${e.kw_after} kW${soc}${lowFor(e)}.`);
    } else if (e.kind === "error") {
      out.push(`${t}: ${lowerFirst(e.text)}${soc}${e.resumed ? ", and charging went on" : ""}.`);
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

// What each kind of problem costs the owner, and what fixed looks like. Worded as what such a problem does, since the records don't show
// what the owner did or how long they waited.
const COSTS: Record<ProblemEvent["kind"], { means: string; fixed: string }> = {
  failed: { means: "When a plug-in adds nothing, I have to plug in again or move to another charger.", fixed: "starts the first time" },
  cut_off: { means: "When charging ends early, I have to start it again and it takes longer.", fixed: "runs until I stop it or it reaches my limit" },
  power_drop: { means: "When the power drops, charging slows down and I wait longer.", fixed: "doesn't drop sharply in power" },
  error: { means: "After an error while charging, I can't walk away and trust it to finish.", fixed: "goes on without errors" },
};

function meansAndAsks(stops: ProblemStop[]): { means: string[]; asks: string[] } {
  const own = (s: ProblemStop) => s.events.filter((e) => !paymentOnly(e));
  const found = (Object.keys(COSTS) as ProblemEvent["kind"][]).filter((k) => stops.some((s) => own(s).some((e) => e.kind === k))).map((k) => COSTS[k]);
  const paid = stops.some((s) => s.events.some(paymentOnly));
  const means = found.map((c) => c.means);
  if (paid) means.push("When a payment doesn't go through, I have to try again or use another charger.");
  if (stops.some((s) => s.place === "home" && own(s).length > 0)) means.push("With problems at home, I can't count on the truck being charged in the morning.");
  const asks: string[] = [];
  // "Until I stop it or it reaches my limit" goes last, where the list's "and" can't be read into it.
  const fixed = [...found].sort((a, b) => Number(a === COSTS.cut_off) - Number(b === COSTS.cut_off)).map((c) => c.fixed);
  if (fixed.length) asks.push(`Find the cause and fix it, so charging ${[fixed.slice(0, -1).join(", "), fixed[fixed.length - 1]].filter(Boolean).join(" and ")}.`);
  if (paid) asks.push("Find out why payments didn't go through and fix that.");
  asks.push("Tell me what you fixed.");
  return { means, asks };
}

// How each kind of problem is told in the first message.
const HAPPENED: Record<ProblemEvent["kind"], string> = {
  failed: "plug-ins added nothing",
  cut_off: "charging ended early",
  power_drop: "power dropped sharply",
  error: "errors came up",
};

// The first message for Rivian's service chat, short enough to paste into one: how many stops, since when, where, what happened.
export function shortText(picked: ProblemStop[], model?: string): string {
  const stops = oldestFirst(picked);
  if (stops.length === 0) return "";
  const truck = model && /^R\d[ST]?$/.test(model) ? model : "Rivian";
  const first = dayText(stops[0].started_at, stops[0].tz);
  const often = stops.length === 1 ? `had a problem on ${first}` : `has had problems at ${stops.length} stops since ${first}`;
  const home = stops.filter((s) => s.place === "home").length;
  const sites = new Set(stops.filter((s) => s.site > 0).map((s) => s.site)).size;
  // A stop with no recorded place could be anywhere, so "the same place" needs all of them.
  const same = stops.length > 1 && sites === 1 && stops.every((s) => s.site > 0);
  const where = home === stops.length ? " at home" : sites > 1 ? ` at different places${home ? ", including home" : ""}` : home ? " including at home" : same ? " at the same place" : "";
  const events = stops.flatMap((s) => s.events);
  const what: string[] = (Object.keys(HAPPENED) as ProblemEvent["kind"][]).filter((k) => events.some((e) => e.kind === k && !paymentOnly(e))).map((k) => HAPPENED[k]);
  if (events.some(paymentOnly)) what.push("payments failed");
  const list = [what.slice(0, -1).join(", "), what[what.length - 1]].filter(Boolean).join(" and ");
  return `Charging my ${truck} ${often}${where && `,${where}`}. ${list.charAt(0).toUpperCase()}${list.slice(1)}. Please find and fix the cause; I have dates, times and pictures.`;
}

// The description to paste: what was recorded. The hint about the cause (hintOf) is for the owner, on the page only.
export function reportText(picked: ProblemStop[], truck: ReportTruck): string {
  const stops = oldestFirst(asSent(picked));
  const lines: string[] = [summaryOf(stops), "", "WHAT HAPPENED (local time at each place)"];
  for (const s of stops) {
    lines.push("", `${dayText(s.started_at, s.tz)} (${zoneText(s.started_at, s.tz)}), ${placeText(s)}`);
    for (const l of stopLines(s)) lines.push(`- ${l}`);
    lines.push(`- ${workedText(s)}`);
  }
  const { means, asks } = meansAndAsks(stops);
  lines.push("", "WHAT THIS MEANS FOR ME", ...means.map((m) => `- ${m}`));
  lines.push("", "WHAT I'M ASKING FOR", ...asks.map((a) => `- ${a}`), "", "WHAT ISN'T KNOWN", NOT_KNOWN, "");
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
