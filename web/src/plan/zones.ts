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

/** The clock at the start (also for the stops on the way, whose own zones the plan does not say) and the one at the end of a route. */
export function tripClocks(zones: TripZones | undefined, arriveMs: number | null | undefined): { depart: Clock; arrive: Clock } {
  const depart = knownZone(zones?.depart);
  const arrive = knownZone(zones?.arrive);
  const apart = arriveMs != null && Number.isFinite(arriveMs) && !sameClock(arriveMs, depart, arrive);
  return { depart: clockIn(depart, apart), arrive: clockIn(arrive, apart) };
}
