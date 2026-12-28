import type { SavedTripInputs } from "../lib/api";

// The one-line description of a saved or sample trip. A single day is "origin → end"; a multi-day trip
// says it is multi-day, and a round trip reads "origin ↔ farthest stop" instead of naming the same place twice.
const clean = (s: string | undefined): string => (s ?? "").replace(/\s*\(sample\)\s*$/i, "").trim();
const HOTEL = /\b(hotel|inn|suites?|motel|lodge|resort)\b/i;

type Night = { label: string };

function nightsOf(inputs: SavedTripInputs): Night[] {
  const flags = inputs.overnight_flags ?? [];
  return (inputs.extra_stops ?? []).filter((_, i) => !!flags[i]).map((s) => ({ label: s.label }));
}

const sameSpot = (a?: { lat: number; lon: number }, b?: { lat: number; lon: number }): boolean =>
  !!a && !!b && Math.abs(a.lat - b.lat) < 0.0005 && Math.abs(a.lon - b.lon) < 0.0005;

export function tripSubtitle(inputs: SavedTripInputs): string {
  const o = inputs.origin?.label ?? "";
  const d = inputs.destination?.label ?? "";
  const nights = nightsOf(inputs);
  if (nights.length === 0) return `${o} → ${d}`;
  const days = nights.length + 1;
  const origin = clean(o);
  const last = clean(nights[nights.length - 1].label);
  const round = sameSpot(inputs.origin, inputs.destination);
  // Where the trip turns round: the last night's stop. If that is the same place as the start, say so.
  if (round) {
    const far = last && last !== origin ? last : "";
    if (!far) return `${origin} round trip · ${days} days`;
    // One night at the far end is already named by the far end.
    const nightsPart = nights.length > 1 ? ` · ${nights.length} overnights` : "";
    return `${origin} ↔ ${far} · ${days} days${nightsPart}`;
  }
  const end = clean(d);
  const nightsPart = nights.length > 1 ? ` · ${nights.length} overnights` : last ? ` · overnight in ${last}` : "";
  return `${origin} → ${end} · ${days} days${nightsPart}`;
}

// The short tag on a multi-day sample: "2 days · hotel night".
export function tripTag(inputs: SavedTripInputs): string | null {
  const nights = nightsOf(inputs);
  if (nights.length === 0) return null;
  const days = `${nights.length + 1} days`;
  if (nights.length === 1) return `${days} · ${HOTEL.test(nights[0].label) ? "hotel night" : "1 night"}`;
  return `${days} · ${nights.length} nights`;
}

// Multi-day samples go first in a list of samples; the rest keep their order.
export function multiDayFirst<T extends { inputs: SavedTripInputs }>(trips: T[]): T[] {
  return [...trips].sort((a, b) => Number(nightsOf(b.inputs).length > 0) - Number(nightsOf(a.inputs).length > 0));
}

// A place as it reads in a suggested trip name: the geocoder's full address ("1 Ferry Building, San Francisco,
// California, United States") is far too long for a name field, so only the first part is kept.
export function shortPlace(label?: string): string {
  const l = (label ?? "").replace(/\s*\(sample\)\s*$/i, "").trim();
  if (/^current vehicle position$|^parked truck(, last seen .*)?$/i.test(l)) return "Truck";
  return l.split(",")[0].trim() || l;
}

// The name the app suggests for a trip to save.
export function suggestedTripName(origin: string | undefined, destination: string | undefined, days: number): string {
  const o = shortPlace(origin);
  const d = shortPlace(destination);
  const base = o && d && o !== d ? `${o} to ${d}` : o ? `${o} round trip` : "My trip";
  return days > 1 ? `${base} · ${days} days` : base;
}

// The iPhone app's suggestions are cut at this length, which can lose the "to".
const APP_NAME_MAX = 60;

// "12 Example Street to Walsenburg", "To 12 Example Street", "12 Example Street round trip" (or "... round trip 2"), or one so long that it may have been cut before the
// "to". The "· 3 days" the web adds is no address.
function mayBeAnOldSuggestion(name: string): boolean {
  const n = name.trim().replace(/\s*·\s*\d+ days$/, "");
  return /\p{N}/u.test(n) && (/(^|\s)to(\s|$)|\sround trip\b/i.test(n) || [...n].length >= APP_NAME_MAX - 5);
}

// The saved name as it may go on a shared image, "" when it may not: a suggested name, this page's or the iPhone app's, is made of the places picked,
// which can be a street address, and so can a name that still holds one of them. The places may have changed since the name was made, so one that
// reads like a suggestion and has a number in it is left out whatever the places are now. The app has the same rule (SavedTripLogic.shareableName).
export function shareableTripName(name: string, inputs: SavedTripInputs): string {
  const labels = [inputs.origin, inputs.destination, ...(inputs.extra_stops ?? [])].map((p) => p?.label);
  const [from, to] = [shortPlace(labels[0]), shortPlace(labels[1])];
  const suggested = [suggestedTripName(labels[0], labels[1], 1), suggestedTripName(labels[0], labels[1], (inputs.overnight_flags ?? []).filter(Boolean).length + 1),
    ...(to ? [`${from} to ${to}`, `To ${to}`].map((n) => n.slice(0, APP_NAME_MAX)) : [])];
  const address = labels.map(shortPlace).some((s) => /\p{N}/u.test(s) && name.toLowerCase().includes(s.toLowerCase()));
  return suggested.some((n) => n.trim() === name.trim()) || address || mayBeAnOldSuggestion(name) ? "" : name;
}
