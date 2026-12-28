// The picking rules of the own road trip screen (design key own_trips): everything between the first and last day is ticked until it is unticked. Before those days are chosen nothing is.
import { plural, type TripActivity } from "./wholeTrip";

export const activityKey = (a: Pick<TripActivity, "kind" | "id">) => `${a.kind}:${a.id}`;

/** What a trip being changed already holds, and the days it was picked from. */
export type Before = { tripID: string; first: string; last: string; keys: Set<string> };

/** An activity another own trip has can't be picked here. */
export const takenBy = (a: TripActivity, before: Before | null) => (a.trip && a.trip.trip_id !== before?.tripID ? a.trip : null);

/** touched holds what the user ticked or unticked. The rest is ticked (rest: false, before any days are chosen, leaves it unticked), except what a trip being changed had left out on its own days. */
export function isPicked(a: TripActivity, touched: ReadonlyMap<string, boolean>, before: Before | null, rest = true): boolean {
  if (takenBy(a, before)) return false;
  const k = activityKey(a);
  const t = touched.get(k);
  if (t !== undefined) return t;
  if (before && a.date >= before.first && a.date <= before.last) return before.keys.has(k) || a.trip?.trip_id === before.tripID; // its own page can be older than this list
  return rest;
}

export type PickRow = { key: string; activities: TripActivity[] };
export type PickDay = { date: string; rows: PickRow[] };

/** One row per activity by day, except failed plug-ins that follow each other in one place: those are one row. */
export function pickDays(list: TripActivity[]): PickDay[] {
  const days: PickDay[] = [];
  for (const a of list) {
    let d = days[days.length - 1];
    if (!d || d.date !== a.date) days.push((d = { date: a.date, rows: [] }));
    const prev = d.rows[d.rows.length - 1];
    if (a.failed && prev?.activities[0].failed && prev.activities[0].trip?.trip_id === a.trip?.trip_id && prev.activities[0].name === a.name) prev.activities.push(a);
    else d.rows.push({ key: activityKey(a), activities: [a] });
  }
  return days;
}

const inArea = (name: string) => (/ area$/.test(name) ? `the ${name}` : name);
const CHARGE = { fast: "Fast charge", home: "Home charge", away: "Away charge" } as const;

/** What a row is and where: "Drive to the Pine Hollow area", "Drive home", "Fast charge, Example Charging Midway", "2 failed plug-ins, ...". */
export function rowLabel(r: PickRow): string {
  const a = r.activities[0];
  if (a.kind === "drive") return a.place === "home" ? "Drive home" : a.name ? `Drive to ${inArea(a.name)}` : "Drive";
  const what = a.failed ? plural(r.activities.length, "failed plug-in") : a.place ? CHARGE[a.place] : "Charge";
  return a.name ? `${what}, ${a.name}` : what;
}

/** "4 drives, 1 charge, 2 failed plug-ins": plug-ins that added nothing aren't counted as charges. */
export function pickedText(picked: TripActivity[]): string {
  const drives = picked.filter((a) => a.kind === "drive").length;
  const failed = picked.filter((a) => a.kind === "charge" && a.failed).length;
  return [plural(drives, "drive"), plural(picked.length - drives - failed, "charge"), failed > 0 && plural(failed, "failed plug-in")].filter(Boolean).join(", ");
}
