// The picking rules of the own road trip screen (design key own_trips): everything between the first and last day is ticked until it is unticked.
import type { TripActivity } from "./wholeTrip";

export const activityKey = (a: Pick<TripActivity, "kind" | "id">) => `${a.kind}:${a.id}`;

/** What a trip being changed already holds, and the days it was picked from. */
export type Before = { tripID: string; first: string; last: string; keys: Set<string> };

/** An activity another own trip has can't be picked here. */
export const takenBy = (a: TripActivity, before: Before | null) => (a.trip && a.trip.trip_id !== before?.tripID ? a.trip : null);

/** touched holds what the user ticked or unticked. The rest is ticked, except what a trip being changed had left out on its own days. */
export function isPicked(a: TripActivity, touched: ReadonlyMap<string, boolean>, before: Before | null): boolean {
  if (takenBy(a, before)) return false;
  const k = activityKey(a);
  const t = touched.get(k);
  if (t !== undefined) return t;
  if (before && a.date >= before.first && a.date <= before.last) return before.keys.has(k);
  return true;
}

export type PickRow = { key: string; activities: TripActivity[] };
export type PickDay = { date: string; rows: PickRow[] };

/** One row per activity by day, except failed plug-ins that follow each other: those are one row. */
export function pickDays(list: TripActivity[]): PickDay[] {
  const days: PickDay[] = [];
  for (const a of list) {
    let d = days[days.length - 1];
    if (!d || d.date !== a.date) days.push((d = { date: a.date, rows: [] }));
    const prev = d.rows[d.rows.length - 1];
    if (a.failed && prev?.activities[0].failed && prev.activities[0].trip?.trip_id === a.trip?.trip_id) prev.activities.push(a);
    else d.rows.push({ key: activityKey(a), activities: [a] });
  }
  return days;
}
