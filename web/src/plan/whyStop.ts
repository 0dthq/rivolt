// Why a charging stop is in a plan, from the plan's own figures: what the truck would arrive with at the next place it charges (or
// the destination) had it not charged here. Nothing is asked of anyone and nothing is guessed: no figures, no line.

export type WhyPoint = {
  // Charge on arrival and on leaving, %.
  arrive: number;
  depart: number;
  name: string;
  // "via": the person added it; "overnight": the night's charge. Absent where the plan does not say (a shared trip).
  source?: string;
};

// The truck charges here: what it leaves with is more than it came with.
const charges = (p: WhyPoint) => p.depart - p.arrive > 0.5;

// The arrival below which a stop explains itself, when the plan names no target of its own.
const DEFAULT_FLOOR = 10;

// points are the plan's places in route order, the destination last. floor is the person's target arrival charge, if they set one:
// reaching the next place with that much or more without this charge does not say why the stop is there, so nothing is said.
export function whyStopLine(points: WhyPoint[], i: number, floor?: number | null): string | null {
  const p = points[i];
  if (!p || i === points.length - 1 || !charges(p)) return null;
  if (p.source === "via") return "You added this stop.";
  if (p.source === "overnight") return "Overnight charge.";
  let j = i + 1;
  while (j < points.length - 1 && !charges(points[j])) j++;
  const next = points[j];
  // 0 is also what a missing figure reads as.
  if (!next.name || !(next.arrive > 0) || !(p.arrive >= 0)) return null;
  const without = next.arrive - (p.depart - p.arrive);
  if (without <= 0) return `Without charging here you wouldn't reach ${next.name}.`;
  if (without >= (floor ?? DEFAULT_FLOOR)) return null;
  return `Without charging here you'd reach ${next.name} with ${without < 0.5 ? "under 1" : Math.round(without)}%.`;
}
