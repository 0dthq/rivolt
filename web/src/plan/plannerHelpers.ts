import { ApiError, isReconnecting, type FromPosition, type SavedTrip, type SavedTripInputs, type TripPlan, type TripPlanMultidayDay, type TripPlanMultidayResponse } from "../lib/api";
import { formatAgo } from "../lib/nowState";
import { proLimitOf } from "../lib/proLimit";
import { NoTruckError } from "./noTruck";
import { routePrefsWire, type RoutePrefs } from "./routePrefs";
import { wallMs, wallOf, type DepartureClock } from "./zones";

// Selection is what the form actually plans against. lat/lon are
// resolved (search result, preset, or current vehicle position);
// label is human-readable so the form can render "From: Home" and
// not bother the user with raw coordinates.
export type Selection = {
  lat: number;
  lon: number;
  label: string;
  place?: string;
} | null;

// LAST_TRIP_KEY versions the localStorage shape. Bump on breaking
// changes to the persisted struct so a stale entry from an older
// build can't crash the page on rehydrate.
export const LAST_TRIP_KEY = "rivolt:trip-planner:last-trip:v1";

// HOME_LABEL_RADIUS_M is how close a selected point must be to the
// saved home location before the planner relabels it. 150 m covers
// driveway-vs-street-address geocode jitter without false-positiving
// onto a neighbor's lot.
export const HOME_LABEL_RADIUS_M = 150;

export function haversineMeters(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const R = 6371000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const sLat = Math.sin(dLat / 2);
  const sLon = Math.sin(dLon / 2);
  const h =
    sLat * sLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sLon * sLon;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export type HomePoint = { latitude: number; longitude: number; label?: string };

export function relabelIfHome<T extends { lat: number; lon: number; label: string }>(
  sel: T,
  home: HomePoint | null,
): T {
  if (!home) return sel;
  const d = haversineMeters(
    { lat: sel.lat, lon: sel.lon },
    { lat: home.latitude, lon: home.longitude },
  );
  if (d > HOME_LABEL_RADIUS_M) return sel;
  return { ...sel, label: home.label || "Home" };
}

// truckStartLabel is the From row for a plan from the truck: where it is, or, when the server marked the fix last_known (old, and the
// truck has not driven since), where it was parked and when it was last seen there.
export function truckStartLabel(p: Pick<FromPosition, "at" | "last_known">, nowMs: number = Date.now()): string {
  if (!p.last_known) return "Current vehicle position";
  const at = Date.parse(p.at);
  return `Parked truck, last seen ${formatAgo(Number.isFinite(at) ? (nowMs - at) / 1000 : NaN)}`;
}

// isTruckStart: the From row was filled in from the truck, not picked by the person (the labels above, also as storedPlace keeps them).
export const isTruckStart = (label: string): boolean => label === "Current vehicle position" || label === "Parked truck" || /^Parked truck, last seen /.test(label);

// storedPlace is a place as it is kept (a saved trip, the remembered last trip): a last-known truck start keeps "Parked truck" without
// its age, which would read wrong when the trip is opened later.
export function storedPlace<T extends { label: string }>(sel: T): T {
  return /^Parked truck, last seen /.test(sel.label) ? { ...sel, label: "Parked truck" } : sel;
}

// replanFromWords says where a re-plan from the truck started: "from your truck at 61%, as of 5:40 PM", or, for a last-known spot (an old
// fix the truck has not driven away from), "from where your truck was parked at 61%, last seen 3 d ago" (a time of day alone would hide days).
export function replanFromWords(p: Pick<FromPosition, "soc" | "at" | "last_known">, nowMs: number = Date.now()): string {
  const soc = Math.round(p.soc);
  if (p.last_known) {
    const at = Date.parse(p.at);
    return `from where your truck was parked at ${soc}%, last seen ${formatAgo(Number.isFinite(at) ? (nowMs - at) / 1000 : NaN)}`;
  }
  return `from your truck at ${soc}%, as of ${new Date(p.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

export type LastTrip = {
  // The truck it was planned for; not on trips kept before Dec 2026.
  vehicle?: string;
  origin: NonNullable<Selection>;
  destination: NonNullable<Selection>;
  extraStops: NonNullable<Selection>[];
  targetSoc: string;
  driveMode: DriveMode;
  hasAdapter: boolean;
  routePrefs?: RoutePrefs;
};

export function readLastTrip(): LastTrip | null {
  try {
    const raw = localStorage.getItem(LAST_TRIP_KEY);
    if (!raw) {
      console.debug("[trip-planner] no saved trip in localStorage");
      return null;
    }
    const parsed = JSON.parse(raw) as LastTrip;
    console.debug("[trip-planner] hydrated last trip:", parsed);
    return parsed;
  } catch (e) {
    console.warn("[trip-planner] readLastTrip failed:", e);
    return null;
  }
}

export function writeLastTrip(t: LastTrip): void {
  try {
    localStorage.setItem(LAST_TRIP_KEY, JSON.stringify({ ...t, origin: storedPlace(t.origin) }));
    console.debug("[trip-planner] saved last trip:", t);
  } catch (e) {
    console.warn("[trip-planner] writeLastTrip failed:", e);
  }
}

// collectInputs folds the current form state into the SavedTripInputs
// shape the backend persists. Centralized so save + future "what
// changed since the snapshot?" comparisons stay in sync.
export function collectInputs(s: {
  origin: NonNullable<Selection>;
  destination: NonNullable<Selection>;
  extraStops: NonNullable<Selection>[];
  overnightFlags: boolean[];
  maxOvernightSoCPct: number;
  overnightL2Kw: number;
  overnightDepartureLocal: string;
  overnightSettings: NonNullable<SavedTripInputs["overnight_settings"]>;
  targetSoc: string;
  startingSoc: string;
  driveMode: DriveMode;
  hasAdapter: boolean;
  departureAt: string;
  departureClock: DepartureClock;
  startZone?: string;
  routePrefs?: RoutePrefs;
}): SavedTripInputs {
  const hasOvernight = s.overnightFlags.some(Boolean);
  return {
    origin: storedPlace(s.origin),
    destination: s.destination,
    extra_stops: s.extraStops,
    target_soc: s.targetSoc,
    starting_soc: s.startingSoc,
    drive_mode: s.driveMode,
    has_adapter: s.hasAdapter,
    // An installed app reads departure_at on the phone's clock: it keeps naming the same moment there.
    ...(s.departureClock === "start" && s.departureAt
      ? {
          departure_at: s.startZone ? wallOf(wallMs(s.departureAt, s.startZone), undefined) : s.departureAt,
          departure_local: s.departureAt,
          ...(s.startZone ? { departure_tz: s.startZone } : {}),
        }
      : { departure_at: s.departureAt }),
    ...(s.routePrefs && routePrefsWire(s.routePrefs) ? { route_preferences: routePrefsWire(s.routePrefs) } : {}),
    // Only persist multi-day fields when actually used — single-day
    // saves stay byte-compatible with the pre-multi-day schema.
    ...(hasOvernight
      ? {
          overnight_flags: s.overnightFlags,
          max_overnight_soc_pct: s.maxOvernightSoCPct,
          overnight_l2_kw: s.overnightL2Kw,
          overnight_departure_local: s.overnightDepartureLocal,
          overnight_settings: s.overnightSettings,
        }
      : {}),
  };
}

/** What the form shows, by the groups of inputs that belong together: a save compares it with what the form showed when the trip was opened. */
export type FormFields = Record<keyof typeof FIELD_INPUTS, unknown>;
const FIELD_INPUTS = {
  origin: ["origin"],
  destination: ["destination"],
  stops: ["extra_stops"],
  // What the truck was planned with: charge at the start and at the end, drive mode, adapter.
  truck: ["target_soc", "starting_soc", "drive_mode", "has_adapter"],
  roads: ["route_preferences"],
  departure: ["departure_at", "departure_local", "departure_tz"],
  // One group: a night's settings only mean something with its flag. The last two are of an older version.
  nights: ["overnight_flags", "max_overnight_soc_pct", "overnight_l2_kw", "overnight_departure_local", "overnight_settings", "overnight_limit_mode", "overnight_parked_hours"],
} as const;

/** The inputs a save stores. Those of the opened trip as they are, and from the form only the groups the person changed something in, whole: what the trip does not name
 *  stays unnamed, and what this page does not know, or cannot show (an older drive mode), stays what it was. */
export function inputsToStore(opened: { inputs: SavedTripInputs; fields: FormFields } | null, fields: FormFields, form: SavedTripInputs): SavedTripInputs {
  if (!opened) return form;
  const out: Record<string, unknown> = { ...opened.inputs };
  const now = form as unknown as Record<string, unknown>;
  for (const f of Object.keys(FIELD_INPUTS) as (keyof FormFields)[]) {
    if (JSON.stringify(fields[f]) === JSON.stringify(opened.fields[f])) continue;
    for (const k of FIELD_INPUTS[f]) {
      if (now[k] === undefined) delete out[k];
      else out[k] = now[k];
    }
  }
  return out as unknown as SavedTripInputs;
}

// DriveMode is restricted to the two values the dropdown surfaces.
// Older saved-trip / planner-prefs payloads may still carry empty
// or now-retired values (SPORT/WINTER/OFF_ROAD_AUTO); the
// normalizeDriveMode helper below coerces them to EVERYDAY so the
// controlled select always matches an option and Rivian gets a
// valid enum.
export type DriveMode = "EVERYDAY" | "DISTANCE";

export function normalizeDriveMode(v: unknown): DriveMode {
  return v === "DISTANCE" ? "DISTANCE" : "EVERYDAY";
}

// A truck's connection moving to another server (every release) takes about a second, and the plan that meets it is refused at once.
// Asked again after 1 s, then 1.5 s and 2.5 s later: together no more than the server's own 5 s.
const MOVE_WAITS_MS = [1000, 1500, 2500];
// A refusal that took longer than this is an owner that is busy inside a slow call, not one that is moving.
const QUICK_REFUSAL_MS = 2000;

// retryAfterReconnect runs a plan again when the server said it is reconnecting: while the truck's owner refuses quickly, a few
// times and sooner than its Retry-After; else once, after the Retry-After (at most 10 s). A slow or different refusal ends the
// early tries: an owner busy inside a slow call is never piled on. Every plan spends the shared planner quota.
export async function retryAfterReconnect<T>(
  run: () => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = () => Date.now(),
): Promise<T> {
  // One run; on a "reconnecting" refusal, what was thrown and whether it looks like a connection moving: quick, a short
  // Retry-After, and not "busy" (the account's own calls still running).
  const attempt = async () => {
    const started = now();
    try {
      return { ok: true as const, value: await run() };
    } catch (err) {
      if (!isReconnecting(err)) throw err;
      const after = (err as ApiError).retryAfter ?? 0;
      const moving = after <= 5 && now() - started < QUICK_REFUSAL_MS && ((err as ApiError).body as { class?: string } | null)?.class !== "busy";
      return { ok: false as const, err, after, moving };
    }
  };
  let last = await attempt();
  if (last.ok) return last.value;
  let waited = 0;
  const soon = last.moving ? MOVE_WAITS_MS.filter((ms) => (waited += ms) <= (last as { after: number }).after * 1000) : [];
  const early = soon.length > 0;
  for (const ms of early ? soon : [Math.min(last.after, 10) * 1000]) {
    await wait(ms);
    last = await attempt();
    if (last.ok) return last.value;
    if (early && !last.moving) break;
  }
  throw last.err;
}

// plannerDown names who isn't answering. The server gives a failed call to Rivian one of its classes and our own route service "route_service"; without
// a class nobody knows who it was, so nobody is named.
function plannerDown(cls: string | undefined): string {
  if (cls === "route_service") return "Our route service isn't answering right now";
  if (cls === "busy") return "Rivolt is still working on your other requests"; // two calls at a time per account: another tab, or a plan whose page was closed
  if (cls === "too_long") return "Planning took too long, try again"; // the server stops before the connection would be cut
  return `${cls ? "Rivian's" : "The"} planner isn't answering right now`;
}

// The start kept from last time turned out to be another truck's place once the truck list came, after Plan was pressed.
export class OtherTruckStartError extends Error {}

// planErrorCopy turns a failed plan request into one sentence of cause and one
// of what to do, in plain words.
export function planErrorCopy(err: unknown): { title: string; detail: string } {
  // The server that holds this account's Rivian connection did not answer (a 503 that says when to retry): a few seconds, not an outage.
  if (isReconnecting(err)) {
    if (((err as ApiError).body as { class?: string } | null)?.class === "busy") {
      return { title: `${plannerDown("busy")}.`, detail: "Nothing is wrong with your trip. Try again in a moment." };
    }
    return { title: "Reconnecting to Rivian.", detail: "Nothing is wrong with your trip. Try again in a moment." };
  }
  if (err instanceof IncompletePlanError) return { title: err.message, detail: "" };
  if (err instanceof OtherTruckStartError) {
    return { title: "The start was your other truck's place.", detail: "Check the start and plan again." };
  }
  if (err instanceof ApiError) {
    // The truck has not reported lately: the server's own sentence says what to do.
    if (err.status === 409 && (err.body as { class?: string } | null)?.class === "no_position") {
      return { title: err.message, detail: "" };
    }
    if (err.status === 429) {
      const sec = (err.body as { retry_after_sec?: number } | null)?.retry_after_sec;
      const min = typeof sec === "number" && sec > 0 ? Math.max(1, Math.ceil(sec / 60)) : null;
      return {
        title: "You've planned a lot in the last hour.",
        detail: `Planning is limited to protect the shared Rivian connection. Try again in ${min ? `about ${min} minute${min === 1 ? "" : "s"}` : "a little while"}.`,
      };
    }
    // No truck linked to the account: the server cannot plan with Rivian, whatever starting charge was typed.
    if (err.status === 400 && /vehicle_id required|no vehicle linked/i.test(err.message)) {
      return {
        title: "Connect your Rivian to plan a trip.",
        detail: "Rivolt plans with Rivian's planner, which needs a connected truck. Connect it in Settings, then plan again.",
      };
    }
    if (err.status === 400 && /starting soc|vehicle|pack/i.test(err.message)) {
      return {
        title: "We don't know your truck's current charge.",
        detail: "Enter a starting charge above, or connect your Rivian so Rivolt can read it.",
      };
    }
    if (err.status === 400 && /10/.test(err.message)) {
      return /waypoint|point|stop|via/i.test(err.message)
        ? { title: err.message, detail: "Rivolt plans up to 10 points per day, including the start and end. Split the day or remove a via." }
        : { title: "Trips are limited to 10 days.", detail: "Split the trip into two." };
    }
    if (err.status === 400) return { title: err.message, detail: "Check the trip and try again." };
  } else if (err instanceof TypeError) {
    return { title: "We couldn't reach Rivolt.", detail: "Check your connection and try again." };
  }
  return {
    title: `${plannerDown(err instanceof ApiError ? (err.body as { class?: string } | null)?.class : undefined)}.`,
    detail: "Nothing is wrong with your trip. Try again in a few minutes.",
  };
}

// totalsOf sums a multi-day trip's days, for a saved trip that did not keep the planner's totals.
export function totalsOf(days: TripPlanMultidayDay[]): TripPlanMultidayResponse["total"] {
  const sum = { distance_meters: 0, drive_duration_sec: 0, charging_duration_sec: 0 };
  for (const d of days) {
    const r = d.plan.Routes?.[0];
    if (!r) continue;
    sum.distance_meters += r.TotalDriveDistanceMeters;
    sum.drive_duration_sec += r.TotalDriveDurationSec;
    sum.charging_duration_sec += r.TotalChargingDurationSec;
  }
  return sum;
}

// nextLocalOccurrence gives the next moment the clock in `zone` (the browser's when omitted) shows `time` ("HH:MM"), as a datetime-local string:
// today, or tomorrow when that time is not still to come. The same rule as the server's leave-by time after an overnight (tripmultiday nextDeparture).
export function nextLocalOccurrence(time: string, now: Date = new Date(), zone?: string): string {
  const [today, clock] = wallOf(now.getTime(), zone).split("T");
  return `${time <= clock ? nextDay(today) : today}T${time}`;
}

// nextDay is the calendar day after a "2027-01-20".
export function nextDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** An answer that is not a plan of the whole trip: no route, or days missing. The message says why, in whole sentences. */
export class IncompletePlanError extends Error {}

/** Why this answer is not a plan of the whole trip, null when it is one. `days` is how many days the trip has. A trip with all its days whose last
 *  one ends short of the destination is a plan: the page says so, and it is saved as such, like a trip of one day. */
export function incompletePlan(made: TripPlan | TripPlanMultidayResponse, days: number): IncompletePlanError | null {
  if (!("days" in made)) return made.Routes?.length ? null : new IncompletePlanError("Rivian's planner didn't return a route.");
  if (made.days.length >= days) return null;
  const last = made.days[made.days.length - 1];
  if (last?.destination_reached === false) return new IncompletePlanError(`Day ${last.index} doesn't get there.`);
  const why = made.error_reason || (["outage", "route_service", "busy", "too_long"].includes(made.error_class ?? "") ? plannerDown(made.error_class) : `${made.error_class ? "Rivian's" : "The"} planner didn't return a route`);
  return new IncompletePlanError(`Day ${made.failed_day ?? made.days.length + 1} couldn't be planned: ${why.replace(/\.$/, "")}.`);
}

const endsShort = (made: TripPlan | TripPlanMultidayResponse): boolean => "days" in made && made.days[made.days.length - 1]?.destination_reached === false;
const isPlan = (made: TripPlan | TripPlanMultidayResponse): boolean =>
  "days" in made ? made.days.length > 0 && ((made.failed_day ?? 0) <= made.days.length || endsShort(made)) : !!made.Routes?.length;

/** Why this answer must not take the place of what is on screen: planning failed, on a day or altogether, and a plan is there. Null when it may. A
 *  day the truck doesn't get through is no failure: that is the plan, and the page says where it ends. */
export function failedOver(made: TripPlan | TripPlanMultidayResponse, days: number, onScreen: TripPlan | TripPlanMultidayResponse | null | undefined): IncompletePlanError | null {
  return onScreen && isPlan(onScreen) && !endsShort(made) ? incompletePlan(made, days) : null;
}

/** A save whose trip could not be planned: nothing was saved. `cause` is why the planning failed, `trip` the name it was to be saved under. */
export class NotPlannedError extends Error {
  constructor(
    readonly cause: unknown,
    readonly trip: string,
  ) {
    super("the trip could not be planned");
    this.name = "NotPlannedError";
  }
}

/** The trip an update or a restore was refused for, as it is stored now: it was changed since this page opened it. Null for any other error. */
export function changedTrip(err: unknown): SavedTrip | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const b = err.body as { class?: string; trip?: SavedTrip } | null;
  return b?.class === "changed" && b.trip ? b.trip : null;
}

/** name, or "name (2)" and so on when a saved trip has it. */
export function freeTripName(name: string, trips: { name: string }[]): string {
  const taken = new Set(trips.map((t) => t.name));
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name} (${n})`)) n++;
  return `${name} (${n})`;
}

/** Why a trip was not saved, as whole sentences; null when there is no error. */
export function saveErrorText(err: unknown, trip: string): string | null {
  if (!err || changedTrip(err)) return null; // a changed trip has its own note, with what to do about it
  // Named, because another trip may have been opened since.
  if (!(err instanceof NotPlannedError)) return `Couldn't save “${trip}”: ${(err as Error).message}`;
  const { title, detail } = proLimitOf(err.cause) ? { title: "This plan is part of the Pro tier.", detail: "" } : err.cause instanceof NoTruckError ? { title: err.cause.message, detail: "" } : planErrorCopy(err.cause);
  return [`“${err.trip}” wasn't saved: the trip couldn't be planned.`, title, detail].filter(Boolean).join(" ");
}
