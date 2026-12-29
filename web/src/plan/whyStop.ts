// Why a charging stop is in a plan, from the plan's own figures: what the truck would arrive with at the next place it charges (or
// the destination) had it not charged here. Nothing is asked of anyone and nothing is guessed: no figures, no line.

export type WhyPoint = {
  // Charge on arrival and on leaving, %. 0 is also what a missing figure reads as.
  arrive: number;
  depart: number;
  name: string;
  // The arrival corrected for weather and the truck's setup, where the page has one for this place.
  corrected?: number;
  // "via": the person added it. Absent where the plan does not say (a shared trip).
  source?: string;
};

// The truck charges here: what it leaves with is more than it came with.
const charges = (p: WhyPoint) => p.depart - p.arrive > 0.5;

// Reaching the next place with this much or more without the charge does not say why the stop is there, so nothing is said.
// One figure for every page: a shared trip has no target of its own, and it must say what the planner says.
const EXPLAINS_BELOW = 10;

// points are the plan's places in route order, the destination last.
export function whyStopLine(points: WhyPoint[], i: number): string | null {
  const p = points[i];
  if (!p || i === points.length - 1 || !charges(p) || !(p.arrive > 0)) return null;
  if (p.source === "via") return "You added this stop.";
  let j = i + 1;
  // A place on the way with no departure figure may or may not be a charge: the next place to charge is not known.
  for (; j < points.length - 1 && !charges(points[j]); j++) if (!(points[j].depart > 0)) return null;
  const next = points[j];
  if (!next.name || !(next.arrive > 0)) return null;
  const added = p.depart - p.arrive;
  // Where the page's corrected arrival differs, here or at the next place, no percentage is true to both, and "wouldn't reach" is
  // said only if every reading agrees. The correction at this stop is read on its own: it drops out of the figure for a place
  // reached with more charge than this one.
  const differs = (q: WhyPoint) => q.corrected != null && Math.abs(q.corrected - q.arrive) >= 1;
  const without = (differs(next) ? Math.max(next.arrive, next.corrected!) : next.arrive) - added;
  const withoutFromHere = differs(p) ? p.corrected! - (p.depart - next.arrive) : without;
  // The figures are rounded, so a result within a point below zero is too close to call either way.
  if (without <= -1 && withoutFromHere <= -1) return `Without charging here you wouldn't reach ${next.name}.`;
  if (differs(p) || differs(next) || without <= 0 || without >= EXPLAINS_BELOW) return null;
  return `Without charging here you'd reach ${next.name} with ${without < 0.5 ? "under 1" : Math.round(without)}%.`;
}
