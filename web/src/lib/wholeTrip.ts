// The whole-trip page (design key whole_trip): GET /api/ledger/trips, the detected trips, and GET /api/ledger/trips/{id}, one of them there and
// back, by day. The server owns every total and every sentence that depends on the data; this only words units and dates.
import { api, type Charge, type Drive, type PvaComparison } from "./api";
import { appPath } from "./demo";
import { displayTimeZone, socChange } from "./format";
import { formatMoney } from "./ledger";
import { MI_PER_KM, type DistanceUnit } from "./preferences";
import { proLimitOf } from "./proLimit";

export type RoadTrip = {
  trip_id: string;
  name?: string; // what the user called it; absent: it goes by its dates
  vehicle_id: string; // the Rivian vehicle id
  started_at: string;
  ended_at: string;
  miles: number;
  drive_ids: string[];
  charge_ids: string[];
  fast_sessions: number;
  kwh_used: number;
  kwh_added: number;
  cost: number;
  estimated_share: number | null;
  unpriced_sessions: number;
  efficiency_mi_per_kwh: number | null;
  own?: boolean; // put together by the user (design key own_trips)
};

export type OwnTripRef = { trip_id: string; name?: string; started_at?: string; ended_at?: string };

export type WholeTripPlan = { saved_trip_id: string; name: string; day?: number; status: "linked" | "suggested"; comparison: PvaComparison };

export type WholeTripDay = {
  date: string;
  drive_ids: string[];
  charge_ids: string[];
  miles: number;
  kwh_used: number;
  kwh_added: number;
  efficiency_mi_per_kwh: number | null;
  charging_min: number;
  fast_min: number;
  cost: number;
  estimated_cost: number;
  unpriced_sessions: number;
  start_soc: number | null;
  end_soc: number | null;
  plan_status: "none" | "compared" | "continues" | "pro";
  plans: WholeTripPlan[];
};

export type TripInsight = { code: string; detail: string; date?: string; miles?: number; charge_ids?: string[] };

export type ChargingTrouble = {
  started_at: string;
  date: string;
  network: string;
  charge_ids: string[];
  failed_at_least: number;
  cut_off: number;
  reasons: { state: string; text: string; count: number }[];
  worked: { charge_id: string; started_at: string; kwh: number | null; minutes: number } | null;
};

export type WholeTrip = {
  currency: string;
  trip: RoadTrip;
  in_progress: boolean;
  charging_min: number;
  fast_min: number;
  directions: Record<string, "out" | "local" | "back">;
  days: WholeTripDay[];
  insights: TripInsight[];
  trouble: ChargingTrouble[];
  own?: { missing_drives: number; missing_charges: number; gaps: boolean }; // only on a trip the user put together
  replaced_by?: OwnTripRef; // the user's own trip that is listed instead of this automatic one
};

const zone = () => displayTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

// A trip's name in the account (at most this many characters, as the server allows); empty brings the dates back.
export const TRIP_NAME_MAX = 80;
export const renameTrip = (id: string, name: string) => api.put<{ name: string }>(`/api/ledger/trips/${encodeURIComponent(id)}/name`, { name });

/** The days of one way's drives, as the card's day headings write them ("Oct 3", "Oct 3-4", "Oct 31-Nov 1"), in the trip's own zone; "" for none. */
export function wayDays(t: WholeTrip, way: "out" | "back"): string {
  const days = t.days.filter((d) => d.drive_ids.some((id) => t.directions[id] === way)).map((d) => new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }));
  const a = days[0] ?? "", b = days[days.length - 1] ?? "";
  return a === b ? a : `${a}-${a.split(" ")[0] === b.split(" ")[0] ? b.split(" ")[1] : b}`;
}
/** A way's name in a legend, with its days when they are known. */
export const wayLabel = (t: WholeTrip, way: "out" | "back") => [way === "out" ? "There" : "Back", wayDays(t, way)].filter(Boolean).join(" · ");

/** What the share card adds for places and the map, as the server allows it: areas and public chargers' names, and the route already cut. */
export type TripCardExtras = { start: string; end: string; back?: boolean; ways?: ("out" | "back" | "")[]; stops: { charge_id: string; name: string }[]; segments: string[] };
export const fetchTripCard = (id: string) => api.get<TripCardExtras>(`/api/ledger/trips/${encodeURIComponent(id)}/card`);

export const fetchWholeTrip = (id: string) => api.get<WholeTrip>(`/api/ledger/trips/${encodeURIComponent(id)}?tz=${encodeURIComponent(zone())}`);

// The server takes at most 366 days: "All" shows the last year of the period.
const MAX_RANGE_MS = 365 * 86_400_000;
export const roadTripsCut = (start: Date | null, end: Date | null) => !start || (end ?? new Date()).getTime() - start.getTime() > MAX_RANGE_MS;
// The server lists the trips that began in a range. One that began before the period and ended in it belongs to the period too, so the question
// starts this much earlier, and what had ended before the period is left out of the answer.
const LOOK_BACK_MS = 60 * 86_400_000;
export async function fetchRoadTrips(start: Date | null, end: Date | null) {
  const to = end ?? new Date();
  const lastYear = to.getTime() - MAX_RANGE_MS;
  const from = new Date(start && !roadTripsCut(start, to) ? Math.max(start.getTime() - LOOK_BACK_MS, lastYear) : lastYear);
  const list = await api.get<{ currency: string; trips: RoadTrip[] }>(
    `/api/ledger/trips?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}&tz=${encodeURIComponent(zone())}`,
  );
  return start ? { ...list, trips: list.trips.filter((t) => Date.parse(t.ended_at) >= start.getTime()) } : list;
}

export const wholeTripPath = (id: string) => appPath(`/activity/trips/${encodeURIComponent(id)}`);
export const NEW_TRIP_PATH = "/activity/trips/new";
/** Activity on its Trips choice. */
export const ROAD_TRIPS_PATH = "/activity?f=trips";
export const editTripPath = (id: string) => `${wholeTripPath(id)}/edit`;
// A trip from before the history the plan shows comes without its name and dates.
export const refName = (r: OwnTripRef) => r.name || (r.started_at && r.ended_at ? tripDates(r.started_at, r.ended_at) : "an earlier trip");

// A drive or charge that can be picked for an own road trip; trip is the own trip that already has it.
export type TripActivity = {
  kind: "drive" | "charge";
  id: string;
  vehicle_id: string;
  date: string;
  started_at: string;
  ended_at: string;
  miles?: number;
  kwh_added?: number;
  place?: "fast" | "home" | "away";
  failed?: boolean;
  name?: string; // where it was: a charger, its network or an area. None at home (place) or when it isn't known.
  trip?: OwnTripRef;
};
export const TRIP_MAX_DAYS = 366;
export const TRIP_MAX_ACTIVITIES = 500;
export const fetchTripActivities = (from: string, to: string) =>
  api.get<{ activities: TripActivity[] }>(`/api/ledger/activities?from=${from}&to=${to}&tz=${encodeURIComponent(zone())}`);

/** What of these days the account can see: a free account's list begins where its history does instead of being refused. */
export async function fetchVisibleActivities(from: string, to: string) {
  try {
    return await fetchTripActivities(from, to);
  } catch (e) {
    const since = freeFrom(e);
    if (!since || since <= from || since > to) throw e;
    return fetchTripActivities(since, to);
  }
}
const freeFrom = (e: unknown) => { const l = proLimitOf(e); return l?.code === "outside_free_window" ? l.freeFrom : undefined; };

/** When the newest drive began. Without one, since: the first day a free account sees, as older drives may be out of its view. */
export async function fetchLatestDrive(): Promise<{ at?: string; since?: string }> {
  const at = (await api.get<Drive[]>("/api/drives?limit=50&slim=1"))[0]?.StartedAt; // not 1: the server leaves out short moves on the spot after the limit
  if (at) return { at };
  try {
    await fetchTripActivities("2000-01-01", "2000-01-01"); // before every window, however long: only an account that has one is refused
    return {};
  } catch (e) {
    const since = freeFrom(e);
    if (!since) throw e;
    return { since };
  }
}

export type OwnTripChoice = { title: string; drive_ids: string[]; charge_ids: string[] };
// id: the own trip to change; without one a new trip is made.
export const saveOwnTrip = (id: string | null, c: OwnTripChoice) =>
  id ? api.put<{ trip_id: string }>(`/api/ledger/trips/${encodeURIComponent(id)}`, c) : api.post<{ trip_id: string }>("/api/ledger/trips", c);
export const deleteOwnTrip = (id: string) => api.del<void>(`/api/ledger/trips/${encodeURIComponent(id)}`);

export const plural = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`;

// A calendar day from the server (YYYY-MM-DD), never shifted by the reader's zone.
export function tripDayLabel(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

// "Oct 3 to Oct 7", in the zone times are shown in; one date when it is a day trip.
export function tripDates(startISO: string, endISO: string): string {
  const f = (s: string) => new Date(s).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: displayTimeZone() });
  const [a, b] = [f(startISO), f(endISO)];
  return a === b ? a : `${a} to ${b}`;
}

// Whole miles or kilometres. The trip is the owner's own, so it isn't rounded to 5 as a live position's distance is.
export function tripDistance(miles: number, unit: DistanceUnit): string {
  return `${Math.round(unit === "mi" ? miles : miles / MI_PER_KM).toLocaleString()} ${unit}`;
}

export function minutesText(min: number): string {
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  return m % 60 === 0 ? `${m / 60} h` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

// What a charge did, by the server's own rule (ledger addedCharge): under 0.05 kWh is nothing, and a lost meter count is told by the battery.
const CRUMB_KWH = 0.05;
export const hasMeteredEnergy = (c: Charge) => c.EnergyAddedKWh >= CRUMB_KWH;
export const addedCharge = (c: Charge) => hasMeteredEnergy(c) || socChange(c.StartSoCPct, c.EndSoCPct) >= 1;

// A charge whose meter count was lost and that nobody priced. The server can't price it and doesn't count it as unpriced, so its cost is unknown,
// not zero. A cost the user set or Rivian billed, zero included, is a price.
export const costUnknown = (c: Charge) => addedCharge(c) && !hasMeteredEnergy(c) && !(c.Cost > 0) && c.CostSource !== "user" && c.CostSource !== "rivian";

// How many of these charges have an unknown cost; null while the list of charges isn't there. The list leaves out sessions under a minute, which
// the trip counts: a charge that is missing from a loaded list has nothing to price.
export function unknownCosts(ids: string[], charges: Map<string, Charge> | null): number | null {
  if (ids.length === 0) return 0;
  return charges && ids.flatMap((id) => charges.get(id) ?? []).filter(costUnknown).length;
}

// The cost a trip or a day shows, and what has to be said beside it. No figure when nothing on it has a price in the account's currency.
// complete: every charge is known to be in the figure.
export type CostView = { text: string | null; estimated: boolean; notes: string[]; complete: boolean };
export function costView(cost: number, estimatedCost: number, unpriced: number, currency: string, otherCurrency = 0, noEnergy: number | null = 0): CostView {
  const notes: string[] = [];
  const estimated = estimatedCost > 0;
  if (estimated) notes.push(estimatedCost >= cost - 0.005 ? "Estimated" : `Includes ${formatMoney(estimatedCost, currency)} estimated`);
  if (unpriced > 0) notes.push(`${unpriced} ${unpriced === 1 ? "charge has" : "charges have"} no price`);
  if (otherCurrency > 0) notes.push(`${otherCurrency} ${otherCurrency === 1 ? "charge is" : "charges are"} in another currency`);
  if (noEnergy) notes.push(`${noEnergy} ${noEnergy === 1 ? "charge has" : "charges have"} no energy recorded, so no price`);
  const complete = unpriced === 0 && otherCurrency === 0 && noEnergy === 0;
  return { text: cost > 0 || complete ? formatMoney(cost, currency) : null, estimated, notes, complete };
}

// The server's sentence, except where it carries a distance: that one is worded in the reader's unit.
export function insightText(i: TripInsight, unit: DistanceUnit): string {
  if (i.code === "different_route" && i.miles != null) return `Took a different route from the plan for about ${tripDistance(i.miles, unit)}.`;
  return i.detail;
}

// "At least 3 plug-ins failed." The count is a floor: several plug-ins can share one record.
export function troubleTitle(t: ChargingTrouble): string {
  const parts: string[] = [];
  if (t.failed_at_least > 0) parts.push(`At least ${t.failed_at_least} ${t.failed_at_least === 1 ? "plug-in" : "plug-ins"} failed`);
  if (t.cut_off > 0) parts.push(`${t.cut_off} ${t.cut_off === 1 ? "session was" : "sessions were"} cut off and started again`);
  return parts.join(", ");
}

export const DIRECTION_COLOR = { out: "#34d399", back: "#60a5fa", local: "#a3a3a3" } as const;
