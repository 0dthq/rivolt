// What each row of a plan's itinerary says about time: when it gets there and leaves on that place's own clock, the drive from the
// place before, and where the clock changes. Zones are named only at the start of a trip that has more than one clock, and in a line
// between the two places where it changes; a time whose zone is not known keeps the start's clock and says so.
import { knownZone, sameClock, wallOf } from "./zones";

export type TimedPlace = {
  arriveMs?: number | null;
  leaveMs?: number | null;
  /** Metres from the start along the route; 0 or absent when the plan does not say. */
  distanceM?: number;
  zone?: string;
};
export type StopTime = {
  arrive: string;
  leave: string;
  /** The drive from the place before, 0 when not known. */
  driveSec: number;
  driveM: number;
  /** "Mountain Time · clocks go back 1 hour", for the line above this row. */
  change: string;
  /** "Wednesday, January 21", for the line above the first row of a later day. */
  date: string;
};

const known = (ms: number | null | undefined): ms is number => ms != null && Number.isFinite(ms);
// How far a zone's clock is from UTC at that moment.
const offsetMs = (ms: number, zone: string) => Date.parse(`${wallOf(ms, zone)}Z`) - Math.floor(ms / 60_000) * 60_000;

const zoneLong = (ms: number, zone: string): string =>
  new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longGeneric" }).formatToParts(ms).find((x) => x.type === "timeZoneName")?.value ?? "";

export function changeLine(ms: number, from: string, to: string): string {
  if (sameClock(ms, from, to)) return "";
  const hours = (offsetMs(ms, to) - offsetMs(ms, from)) / 3_600_000;
  const n = Math.abs(hours);
  return `${zoneLong(ms, to)} · clocks go ${hours < 0 ? "back" : "forward"} ${n} ${n === 1 ? "hour" : "hours"}`;
}

/**
 * `startZone` is the start's zone (undefined = the viewer's own for the whole trip). `manyClocks` says the trip has more than one even if
 * these places do not (one day of a longer trip).
 */
export function stopTimes(places: TimedPlace[], startZone: string | undefined, manyClocks = false): StopTime[] {
  // A start whose zone is not known leaves on the viewer's clock, as long as some place names one.
  const start = knownZone(startZone) ?? (places.some((p) => knownZone(p.zone)) ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined);
  const zones = places.map((p) => (start ? knownZone(p.zone) : undefined));
  const at = (i: number) => places[i].arriveMs ?? places[i].leaveMs;
  const many = manyClocks || (!!start && places.some((_, i) => known(at(i)) && (zones[i] ? !sameClock(at(i)!, start, zones[i]) : !!knownZone(startZone))));
  const date = (ms: number, zone: string | undefined) => wallOf(ms, zone).slice(0, 10);
  const leftAt = places[0]?.leaveMs;
  let dayShown = known(leftAt) ? date(leftAt, start) : ""; // the day the list is on
  let clockZone = start; // the clock of the last place whose zone is known
  return places.map((p, i) => {
    const zone = zones[i] ?? start;
    const named = !!start && many && (i === 0 || !zones[i]);
    const write = (ms: number | null | undefined) =>
      known(ms) ? new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: zone, ...(named ? { timeZoneName: "short" } : {}) }) : "";
    const arrive = write(p.arriveMs);
    const leave = write(p.leaveMs);
    const prev = i > 0 ? places[i - 1] : undefined;
    const driveSec = prev && known(prev.leaveMs) && known(p.arriveMs) ? Math.max(0, Math.round((p.arriveMs - prev.leaveMs) / 1000)) : 0;
    const driveM = prev && p.distanceM ? Math.max(0, p.distanceM - (prev.distanceM ?? 0)) : 0;
    const when = at(i);
    const change = i > 0 && zones[i] && clockZone && known(when) ? changeLine(when, clockZone, zones[i]!) : "";
    if (zones[i]) clockZone = zones[i];
    let newDay = "";
    if (known(when) && dayShown && date(when, zone) !== dayShown) {
      dayShown = date(when, zone);
      newDay = new Date(when).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", timeZone: zone });
    }
    return { arrive, leave, driveSec, driveM, change, date: newDay };
  });
}

