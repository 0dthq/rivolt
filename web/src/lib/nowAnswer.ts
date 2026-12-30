// The words at the top of the Now card: the one answer first, the same shape in every state (the iPhone's NowChargeAnswer,
// NowDriveAnswer and NowParkedAnswer). Pure: nothing here is worked out anew, the figures are the card's and the truck's own.
import { chargeFinishMs, clock } from "./nowState";
import type { EtaSource } from "./chargeEta";

export type NowAnswer = {
  // The quiet line above the figure.
  label: string;
  // The figure itself: a clock time without its AM/PM, or the range.
  big: string;
  // "AM"/"PM" beside a clock time, set smaller; null for a 24-hour clock and for the range.
  unit: string | null;
  // The line under it; null holds no words but keeps the line.
  sub: string | null;
  // That line is a note, not part of the answer.
  subQuiet: boolean;
  // The range sits under the ring, unless the range is the answer itself.
  rangeUnderRing: boolean;
};

// A clock time as its figures and its "AM"/"PM", so the mark can be set smaller.
export function clockParts(ms: number): { time: string; mark: string | null } {
  const parts = clock(ms).split(/\s+/);
  return { time: parts[0] ?? "", mark: parts.length > 1 ? parts.slice(1).join(" ") : null };
}

// "30 min", "3 h 26 min". A time left rounds up to the whole minute: never say less than there is.
export function minutesLeft(hours: number): string {
  const m = Math.max(1, Math.ceil(hours * 60 - 1e-6));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

// Charging: with a finish time the truck is live for, that time leads; without one, or while the reading is old (a finish time counted
// from now would then move on by itself), the range leads and the layout stays the same. An `offline` truck may have stopped charging
// since, and one with no power is not charging yet: for both (`offline`) nothing says that it is.
export function chargeAnswer(i: { etaHours: number | null; etaSource: EtaSource | null; live: boolean; offline?: boolean; limitPct: number | null; range: string | null; nowMs: number }): NowAnswer {
  const limit = i.limitPct != null ? Math.round(i.limitPct) : null;
  if (i.etaHours == null || !(i.etaHours > 0) || !i.live) {
    return { label: "Range", big: i.range ?? "—", unit: null, sub: limit != null && !i.offline ? `Charging to ${limit}%` : null, subQuiet: true, rangeUnderRing: false };
  }
  const t = clockParts(chargeFinishMs(i.etaHours, i.nowMs));
  const label = limit == null ? "Done at" : limit < 100 ? `Reaches ${limit}% at` : "Full at";
  return { label, big: t.time, unit: t.mark, sub: `${minutesLeft(i.etaHours)} left${i.etaSource === "truck" ? "" : " (est.)"}`, subQuiet: false, rangeUnderRing: true };
}

// Driving: with a destination in the truck's navigation the arrival time leads; with none, the range left leads and says why. `known` is
// false while the destination read has not answered or is switched off, and for an old reading: then nothing is claimed about the truck.
export function driveAnswer(i: { destination: { name: string; eta: string; left: string | null } | null; known: boolean; range: string | null }): NowAnswer {
  const d = i.destination;
  const eta = d ? Date.parse(d.eta) : NaN;
  if (!d || !Number.isFinite(eta)) {
    return { label: "Range left", big: i.range ?? "—", unit: null, sub: i.known ? "No destination set in the truck" : null, subQuiet: true, rangeUnderRing: false };
  }
  const t = clockParts(eta);
  const name = d.name.trim();
  const sub = !name ? (d.left ? `${d.left} to go` : null) : d.left ? `${d.left} to ${name}` : `To ${name}`;
  return { label: "Arrive", big: t.time, unit: t.mark, sub, subQuiet: false, rangeUnderRing: true };
}

// Parked, plugged or asleep: the range leads, then what the battery lost since it parked (the parked graph's own figure, in percent).
export function parkedAnswer(i: { range: string | null; change: { value: string; since: string; afterCharge?: boolean } | null }): NowAnswer {
  const c = i.change;
  const sub = !c ? null : c.since === "in 24 h" || c.afterCharge ? `${c.value} ${c.since}` : `${c.value} since parked`;
  return { label: "Range", big: i.range ?? "—", unit: null, sub, subQuiet: false, rangeUnderRing: false };
}

// "343 mi when done": the range at the limit, at today's distance per percent. Null without the battery, the range or the limit.
export function rangeAtLimit(soc: number, rangeMi: number | null, limitPct: number | null): number | null {
  return soc > 0 && rangeMi != null && limitPct != null ? (rangeMi / soc) * limitPct : null;
}

// The share of the way driven, by the clock, from the drive's start to the truck's arrival time; never under a fifth, so the line has a
// driven part to show. Null with no start or arrival, a trip of under a minute, or an arrival time already past.
export function driveProgress(startMs: number, etaMs: number, nowMs: number): number | null {
  const whole = etaMs - startMs;
  if (!Number.isFinite(whole) || whole <= 60_000 || etaMs <= nowMs) return null;
  return Math.min(Math.max((nowMs - startMs) / whole, 0.2), 1);
}

// "25 min to go", from the truck's own arrival time.
export function toGo(etaMs: number, nowMs: number): string | null {
  const min = Math.ceil((etaMs - nowMs) / 60_000);
  if (!(min > 0)) return null;
  return min < 60 ? `${min} min to go` : `${Math.floor(min / 60)} h ${min % 60} min to go`;
}
