// The share card of a whole trip (design key whole_trip): the receipt image, with planned and actual time and arrival charge per day. By
// default it names no place and carries no trip or plan name, map or coordinate, and distances are rounded to 5 and times to 5 minutes, as on the
// trip receipt. The user can add each of those parts. The total is the sum of the days as shown, so the card adds up either way.
import type { DistanceUnit } from "./preferences";
import { hmin, type ReceiptLine, type ReceiptModel } from "./tripReceipt";
import { tripDates, type CostView, type TripCardExtras, type WholeTrip, type WholeTripPlan } from "./wholeTrip";

export const TRIP_CARD_FILE = "rivolt-road-trip.png";

/** The parts of the card the user can add. All off is "Private", all on "Full details". */
export type TripCardParts = { name: boolean; places: boolean; map: boolean; exact: boolean; cost: boolean };
export const PRIVATE_CARD: TripCardParts = { name: false, places: false, map: false, exact: false, cost: false };
export const FULL_CARD: TripCardParts = { name: true, places: true, map: true, exact: true, cost: true };

// The last choice, on this device and for this account only: another device, or another account on this one, starts at Private.
const KEY = "rivolt.tripCard.";
export function rememberedParts(userID: string | undefined): TripCardParts {
  try {
    const o = (userID && JSON.parse(window.localStorage.getItem(KEY + userID) || "null")) || {};
    return { name: o.name === true, places: o.places === true, map: o.map === true, exact: o.exact === true, cost: o.cost === true };
  } catch {
    return PRIVATE_CARD;
  }
}
export function rememberParts(userID: string | undefined, p: TripCardParts) {
  try {
    if (userID) window.localStorage.setItem(KEY + userID, JSON.stringify(p));
  } catch {
    /* private mode: the next open starts at Private */
  }
}

/** What the image reveals, in plain words, for the parts that are really on it. */
export function tripCardSays(p: TripCardParts): string {
  const has = ["the trip's dates", p.name && "its name", p.exact ? "exact distances and times" : "rounded distances and times", "charge levels", p.places && "the towns where it started and turned around", p.places && "the chargers you used", p.cost && "what charging cost"].filter(Boolean) as string[];
  const map = p.map ? " The map shows the roads you took. The few miles around home, the start, the end and your stops are cut off, except at fast chargers." : "";
  const not = !p.places && !p.map ? " It has no places and no map." : !p.places ? " It names no places." : !p.map ? " It has no map." : "";
  return `The image shows ${has.slice(0, -1).join(", ")} and ${has[has.length - 1]}.${map}${not}`;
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
  const lines = t.days.flatMap((d, i): ReceiptLine[] => {
    const at = [...new Set((places?.stops ?? []).filter((s) => d.charge_ids.includes(s.charge_id)).map((s) => s.name))];
    const charged: ReceiptLine[] = at.length > 0 ? [{ title: "Charged at", right: "", sub: at.join(", "), subRight: "" }] : [];
    if (d.miles <= 0) return at.length > 0 ? [{ title: `DAY ${i + 1}`, right: "", sub: "", subRight: "" }, ...charged] : [];
    // Only a plan the owner confirmed: a likely match may be another trip's.
    const plans = d.plans.filter((p) => p.status === "linked" && p.comparison.status !== "in_progress").flatMap((p) => planLines(p, time));
    // A plan's time and arrival are for its whole leg, so a day that is still on that leg says where they are.
    const sub = d.plan_status === "none" ? "No plan saved" : d.plan_status === "continues" && legShown ? "Part of the plan above" : "";
    if (d.plan_status !== "continues") legShown = plans.length > 0;
    compared ||= plans.length > 0;
    return [{ title: `DAY ${i + 1}`, right: said(dist(d.miles), o.unit, step), sub, subRight: "" }, ...plans, ...charged];
  });
  const totals = [{ label: "Energy used", value: `${Math.round(t.trip.kwh_used)} kWh` }];
  if (t.charging_min > 0) totals.push({ label: "Charging time", value: time(t.charging_min) });
  const estimate = !o.cost.estimated ? "" : o.cost.notes[0] === "Estimated" ? " (estimate)" : " (part estimate)";
  const n = t.days.length;
  const dates = tripDates(t.trip.started_at, t.trip.ended_at);
  const name = o.parts.name ? t.trip.name : "";
  const kind = t.in_progress ? "Still on the way" : compared ? "Planned and actual" : "Distance by day";
  const from = places?.start ?? "", to = places?.end ?? "";
  const way = from && to && from !== to ? `${from} to ${to}` : from || to;
  return {
    head: ["RIVOLT · ROAD TRIP", o.model],
    title: name || dates,
    sub: name ? `${dates} · ${kind}` : kind,
    sketch: null,
    map: o.parts.map && o.extras?.segments.length ? o.extras.segments : null,
    lines: way ? [{ title: "Route", right: "", sub: way, subRight: "" }, ...lines] : lines,
    totals,
    cost: o.parts.cost && o.cost.text ? { label: `${o.cost.complete ? "Charging cost" : "Priced charges"}${estimate}`, value: o.cost.text } : null,
    big: [said(t.days.reduce((sum, d) => sum + dist(d.miles), 0), o.unit, step), `${n} ${n === 1 ? "day" : "days"}`],
    footer: ["Recorded with Rivolt · rivolt.dev", "Not affiliated with Rivian."],
  };
}
