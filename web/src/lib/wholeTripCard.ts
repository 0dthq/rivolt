// The share card of a whole trip (design key whole_trip): the receipt image, with planned and actual time and arrival charge per day. By
// default it names no place and carries no trip or plan name, map or coordinate, and distances are rounded to 5 and times to 5 minutes, as on the
// trip receipt. The user can add each of those parts. Rounded, the total is the sum of the days as shown; exact, it is the
// trip's own distance, the same figure as on its page (the days, each rounded, can add up to a little more or less).
import type { DistanceUnit } from "./preferences";
import { saysNot, type TripCardParts } from "./shareParts";
import { hmin, type ReceiptLine, type ReceiptModel } from "./tripReceipt";
import { tripDates, type CostView, type TripCardExtras, type WholeTrip, type WholeTripDay, type WholeTripPlan } from "./wholeTrip";

export const TRIP_CARD_FILE = "rivolt-trip.png";

/** What the image reveals, in plain words, for the parts that are really on it. */
export function tripCardSays(p: TripCardParts): string {
  const has = ["the dates", p.name && "name", p.exact ? "exact distances and times" : "rounded distances and times", "charge levels", p.places && "start and furthest town", p.places && "chargers", p.cost && "charging cost"].filter(Boolean) as string[];
  const map = p.map ? `${p.places ? " The map names states and larger cities. It" : " The map"} leaves out a few miles around home, the start, the end and your stops, except fast chargers.` : "";
  return `Shows ${has.slice(0, -1).join(", ")} and ${has[has.length - 1]}.${map}${saysNot(p)}`;
}

const rounded = (miles: number, unit: DistanceUnit, step: number) => Math.round((unit === "mi" ? miles : miles * 1.609344) / step) * step;
const said = (v: number, unit: DistanceUnit, step: number) => (v === 0 ? `< ${step} ${unit}` : `${v.toLocaleString()} ${unit}`);
const pct = (v: number) => `${Math.round(v)}%`;

function planLines(p: WholeTripPlan, time: (min: number) => string): ReceiptLine[] {
  const of = (metric: string) => p.comparison.metrics.find((m) => m.metric === metric);
  const line = (title: string, metric: string, word: (v: number) => string): ReceiptLine[] => {
    const m = of(metric);
    return m?.planned != null && m.actual != null ? [{ title, right: word(m.actual), sub: "Planned", subRight: word(m.planned) }] : [];
  };
  return [...line("Time", "duration", time), ...line("Arrival charge", "arrival_soc", pct)];
}

export function buildTripCard(t: WholeTrip, o: { model: string; unit: DistanceUnit; parts: TripCardParts; extras?: TripCardExtras | null; cost: CostView }): ReceiptModel {
  const step = o.parts.exact ? 1 : 5;
  const time = (min: number) => hmin(Math.round(min / step) * step * 60);
  const dist = (miles: number) => rounded(miles, o.unit, step);
  const places = o.parts.places ? o.extras : null;
  let compared = false, legShown = false;
  let before = ""; // the date of the day above
  const heading = (d: WholeTripDay, i: number, right: string, sub: string): ReceiptLine[] => {
    const between = before ? Math.round((Date.parse(d.date) - Date.parse(before)) / 86_400_000) - 1 : 0;
    before = d.date;
    // Only that there were days: a drive left out, one past midnight or one of unknown length can fall on them.
    const quiet = `${between} ${between === 1 ? "day" : "days"} in between`;
    const day = new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
    return [...(between > 0 ? [{ title: "", right: "", sub: quiet, subRight: "" }] : []), { title: `DAY ${i + 1} · ${day}`, right, sub, subRight: "" }];
  };
  const lines = t.days.flatMap((d, i): ReceiptLine[] => {
    const at = [...new Set((places?.stops ?? []).filter((s) => d.charge_ids.includes(s.charge_id)).map((s) => s.name))];
    const charged: ReceiptLine[] = at.length > 0 ? [{ title: "Charged at", right: "", sub: at.join("\n"), subRight: "" }] : [];
    if (d.miles <= 0) return at.length > 0 ? [...heading(d, i, "", ""), ...charged] : [];
    // Only a plan the owner confirmed: a likely match may be another trip's.
    const plans = d.plans.filter((p) => p.status === "linked" && p.comparison.status !== "in_progress").flatMap((p) => planLines(p, time));
    // A plan's time and arrival are for its whole leg, so a day that is still on that leg says where they are.
    const sub = d.plan_status === "continues" && legShown ? "Part of the plan above" : "";
    if (d.plan_status !== "continues") legShown = plans.length > 0;
    compared ||= plans.length > 0;
    return [...heading(d, i, said(dist(d.miles), o.unit, step), sub), ...plans, ...charged];
  });
  const when = (way: string) => {
    const days = t.days.filter((d) => d.drive_ids.some((id) => t.directions[id] === way)).map((d) => new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }));
    const a = days[0] ?? "", b = days[days.length - 1] ?? "";
    return a === b ? a : `${a}-${a.split(" ")[0] === b.split(" ")[0] ? b.split(" ")[1] : b}`;
  };
  const totals = [{ label: "Energy used", value: `${Math.round(t.trip.kwh_used)} kWh` }];
  if (t.charging_min > 0) totals.push({ label: "Charging time", value: time(t.charging_min) });
  const estimate = !o.cost.estimated ? "" : o.cost.notes[0] === "Estimated" ? " (estimate)" : " (part estimate)";
  const n = t.days.filter((d) => d.miles > 0 || d.drive_ids.length > 0).length;
  const dates = tripDates(t.trip.started_at, t.trip.ended_at);
  const name = o.parts.name ? t.trip.name : "";
  const kind = t.in_progress ? "Still on the way" : compared ? "Planned and actual" : "Distance by day";
  const from = places?.start ?? "", to = places?.end ?? "";
  const way = from && to && from !== to ? `${from} to ${to}${places?.back ? " and back" : ""}` : from || to;
  return {
    head: ["RIVOLT · TRIP", o.model],
    title: name || dates,
    sub: name ? `${dates} · ${kind}` : kind,
    map: o.parts.map && o.extras?.segments.length ? o.extras.segments : null,
    mapNames: o.parts.places,
    ways: o.extras?.ways?.includes("out") && o.extras.ways.includes("back") ? { each: o.extras.ways, there: `There · ${when("out")}`, back: `Back · ${when("back")}` } : undefined,
    lines: way ? [{ title: "Route", right: "", sub: way, subRight: "" }, ...lines] : lines,
    totals,
    cost: o.parts.cost && o.cost.text ? { label: `${o.cost.complete ? "Charging cost" : "Priced charges"}${estimate}`, value: o.cost.text } : null,
    big: [said(o.parts.exact ? dist(t.trip.miles) : t.days.reduce((sum, d) => sum + dist(d.miles), 0), o.unit, step), n > 0 ? `${n} driving ${n === 1 ? "day" : "days"}` : ""],
    footer: ["Recorded with Rivolt · rivolt.dev", "Not affiliated with Rivian."],
  };
}
