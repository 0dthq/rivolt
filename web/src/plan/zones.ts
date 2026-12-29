// The clocks a plan's times are written on, the same rule as the iPhone app (TripPlanLogic.when and dayLine): a route leaves on the clock of the
// place it leaves from and arrives on the clock of the place it ends at. The zones are named when the two clocks differ, or when one is not the
// viewer's own; a trip on the viewer's clock says nothing extra. The clocks are compared at the moment shown, by what they read and not by name:
// Phoenix and Los Angeles agree in summer and not in winter.

/** IANA zones from the plan; one that is missing or unknown is the viewer's own (the browser's). */
export type TripZones = { depart?: string; arrive?: string };
/** Writes a moment as a time of day. */
export type Clock = (ms: number, hour?: "numeric" | "2-digit") => string;

/** The zone when this browser knows it, else undefined (the browser's own). */
export function knownZone(name: string | undefined): string | undefined {
  if (!name) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return name;
  } catch {
    return undefined;
  }
}

const reads = (ms: number, zone: string | undefined) =>
  new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" }).format(ms);

/** Whether two zones' clocks read the same at that moment (undefined = the browser's zone). */
export function sameClock(ms: number, a: string | undefined, b: string | undefined): boolean {
  return a === b || reads(ms, knownZone(a)) === reads(ms, knownZone(b));
}

const clockIn = (zone: string | undefined, named: boolean): Clock => (ms, hour = "2-digit") =>
  new Date(ms).toLocaleTimeString([], {
    hour,
    minute: "2-digit",
    timeZone: zone,
    ...(named || !sameClock(ms, zone, undefined) ? { timeZoneName: "short" as const } : {}),
  });

/** The browser's own clock, never named. */
export const plainClock: Clock = clockIn(undefined, false);

/**
 * The clock at the start and the one at the end of a route, and `at` for a stop on the way in the stop's own zone (the start's when that is not
 * known). Every time is named when any two of these clocks differ, and when a stop's zone is not known: its time is then never taken for local.
 */
export function tripClocks(zones: TripZones | undefined, arriveMs: number | null | undefined, stops: (string | undefined)[] = []): { depart: Clock; arrive: Clock; at: (zone: string | undefined) => Clock } {
  const depart = knownZone(zones?.depart);
  const arrive = knownZone(zones?.arrive);
  const known = arriveMs != null && Number.isFinite(arriveMs);
  const apart = known && (stops.some((z) => !z) || [zones?.arrive, ...stops].some((z) => !sameClock(arriveMs, depart, knownZone(z))));
  return { depart: clockIn(depart, apart), arrive: clockIn(arrive, apart), at: (zone) => clockIn(knownZone(zone) ?? depart, apart) };
}

/** What a zone's clock shows at that moment, as a datetime-local string ("2027-01-20T08:00"). */
export function wallOf(ms: number, zone: string | undefined): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: knownZone(zone), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(ms)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

const DAY_MS = 86_400_000;

/**
 * The moment a zone's clock shows `wall`, NaN when it is not a time. The server's rule (departureOf in internal/api/trip_zones.go): a time the
 * clocks skip is the hour after, a time they show twice is the first.
 */
export function wallMs(wall: string, zone: string | undefined): number {
  const z = knownZone(zone);
  if (!z || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(wall)) return new Date(wall).getTime();
  const utc = Date.parse(`${wall}Z`);
  if (Number.isNaN(utc)) return NaN;
  const minus = (near: number) => utc - (Date.parse(`${wallOf(near, z)}Z`) - near);
  const before = minus(utc - DAY_MS);
  const after = minus(utc + DAY_MS);
  return wallOf(before, z) !== wall && wallOf(after, z) === wall ? after : before;
}

/**
 * Whose clock a departure in the form is on: the start's, or the viewer's own for a trip saved before the start's clock was kept (it goes on
 * meaning the moment it always did, until the person picks a time), and for "+1h" while the start's zone is not known: that is a moment.
 */
export type DepartureClock = "start" | "yours";

/** The moment the form's departure names, as the API wants it; undefined for "leave now". */
export function departureMoment(wall: string, clock: DepartureClock, startZone: string | undefined): string | undefined {
  const ms = wall ? wallMs(wall, clock === "start" ? startZone : undefined) : NaN;
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/** The departure of a plan request. The server reads `local` on the start's clock itself, so the zone here need not be known yet. */
export function departureWire(wall: string, clock: DepartureClock, startZone: string | undefined): { at: string; local?: string } | null {
  const at = departureMoment(wall, clock, startZone);
  return at ? { at, ...(clock === "start" ? { local: wall } : {}) } : null;
}

/** A zone's short name at that moment ("PST"). */
export const zoneShort = (ms: number, zone: string | undefined): string =>
  new Intl.DateTimeFormat("en-US", { timeZone: knownZone(zone), timeZoneName: "short" }).formatToParts(ms).find((x) => x.type === "timeZoneName")?.value ?? "";

/** The zone's short name when the form's departure needs one: the start's clock and the viewer's differ then. "" otherwise. */
export function departureZoneName(wall: string, clock: DepartureClock, startZone: string | undefined): string {
  const at = departureMoment(wall, clock, startZone);
  if (!at || !knownZone(startZone) || sameClock(Date.parse(at), startZone, undefined)) return "";
  return zoneShort(Date.parse(at), clock === "start" ? startZone : undefined);
}
