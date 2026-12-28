// The share card of a whole trip (design key whole_trip): the receipt image, with planned and actual time and arrival charge per day. It names no
// place and carries no trip or plan name, map or coordinate; distances are rounded to 5 and times to 5 minutes, as on the trip receipt. The total is
// the sum of the days as shown, so the card adds up.
import type { DistanceUnit } from "./preferences";
import { hmin, type ReceiptLine, type ReceiptModel } from "./tripReceipt";
import { tripDates, type CostView, type WholeTrip, type WholeTripPlan } from "./wholeTrip";

export const TRIP_CARD_FILE = "rivolt-road-trip.png";
export const TRIP_CARD_SAYS = "The image shows the trip's dates, distances, and the planned and actual time and arrival charge of each day with a confirmed plan. It has no places and no map. Distances and times are rounded.";

const to5 = (miles: number, unit: DistanceUnit) => Math.round((unit === "mi" ? miles : miles * 1.609344) / 5) * 5;
const said = (v: number, unit: DistanceUnit) => (v === 0 ? `< 5 ${unit}` : `${v.toLocaleString()} ${unit}`);
const time = (min: number) => hmin(Math.round(min / 5) * 300);
const pct = (v: number) => `${Math.round(v)}%`;

function planLines(p: WholeTripPlan): ReceiptLine[] {
  const of = (metric: string) => p.comparison.metrics.find((m) => m.metric === metric);
  const line = (title: string, metric: string, word: (v: number) => string): ReceiptLine[] => {
    const m = of(metric);
    return m?.planned != null && m.actual != null ? [{ title, right: word(m.actual), sub: "Planned", subRight: word(m.planned) }] : [];
  };
  return [...line("Time", "duration", time), ...line("Arrival charge", "arrival_soc", pct)];
}

export function buildTripCard(t: WholeTrip, o: { model: string; unit: DistanceUnit; includeCost: boolean; cost: CostView }): ReceiptModel {
  let compared = false, legShown = false;
  const lines = t.days.flatMap((d, i): ReceiptLine[] => {
    if (d.miles <= 0) return [];
    // Only a plan the owner confirmed: a likely match may be another trip's.
    const plans = d.plans.filter((p) => p.status === "linked" && p.comparison.status !== "in_progress").flatMap(planLines);
    // A plan's time and arrival are for its whole leg, so a day that is still on that leg says where they are.
    const sub = d.plan_status === "none" ? "No plan saved" : d.plan_status === "continues" && legShown ? "Part of the plan above" : "";
    if (d.plan_status !== "continues") legShown = plans.length > 0;
    compared ||= plans.length > 0;
    return [{ title: `DAY ${i + 1}`, right: said(to5(d.miles, o.unit), o.unit), sub, subRight: "" }, ...plans];
  });
  const totals = [{ label: "Energy used", value: `${Math.round(t.trip.kwh_used)} kWh` }];
  if (t.charging_min > 0) totals.push({ label: "Charging time", value: time(t.charging_min) });
  const estimate = !o.cost.estimated ? "" : o.cost.notes[0] === "Estimated" ? " (estimate)" : " (part estimate)";
  const n = t.days.length;
  return {
    head: ["RIVOLT · ROAD TRIP", o.model],
    title: tripDates(t.trip.started_at, t.trip.ended_at),
    sub: t.in_progress ? "Still on the way" : compared ? "Planned and actual" : "Distance by day",
    sketch: null,
    lines,
    totals,
    cost: o.includeCost && o.cost.text ? { label: `${o.cost.complete ? "Charging cost" : "Priced charges"}${estimate}`, value: o.cost.text } : null,
    big: [said(t.days.reduce((sum, d) => sum + to5(d.miles, o.unit), 0), o.unit), `${n} ${n === 1 ? "day" : "days"}`],
    footer: ["Recorded with Rivolt · rivolt.dev", "Not affiliated with Rivian."],
  };
}
