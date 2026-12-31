import type { Sample } from "./api";

// GET /api/samples is scoped to the user, not the vehicle. For an
// account with two trucks (or a replay truck beside a real one) the
// window holds both tracks interleaved by time, which draws as a fan on
// the route map and a saw-tooth on the charts. Detail pages keep only
// their own vehicle's rows. When nothing matches (legacy rows whose
// vehicle id doesn't line up) the input is returned unchanged rather
// than blanking the page.
export function forVehicle(samples: Sample[], vehicleID: string | null | undefined): Sample[] {
  if (!vehicleID) return samples;
  const own = samples.filter((s) => s.VehicleID === vehicleID);
  return own.length > 0 ? own : samples;
}

// A truck out of signal mid-drive is drawn up to when it was last seen (`untilMs`, null while it is in signal): Rivian's re-sent snapshots
// are stored too, under new times, and they are not the drive. A sample stored within half a minute after is the last reading itself, placed
// at that time, so a graph's end reads the same as the card's "Last seen driving".
const ARRIVAL_SLACK_MS = 30_000;
export function upToLastSeen(samples: Sample[], untilMs: number | null): Sample[] {
  if (untilMs == null) return samples;
  return samples.flatMap((s) => {
    const at = Date.parse(s.At);
    return at > untilMs + ARRIVAL_SLACK_MS ? [] : [at > untilMs ? { ...s, At: new Date(untilMs).toISOString() } : s];
  });
}

// The drive's time, counted no further than when the truck was last seen.
export function secondsUpTo(elapsedSec: number, startedMs: number, untilMs: number | null): number {
  return untilMs == null || !Number.isFinite(startedMs) ? elapsedSec : Math.min(elapsedSec, Math.max(0, Math.round((untilMs - startedMs) / 1000)));
}
