import type { Charge } from "./api";
import { isEnergyEstimated } from "./energyEstimated";

// Whether a charge's cost is an estimate, decided in one place for every screen that shows one (the ledger's isPriceEstimate is the
// server's twin). network_estimate: the user's own rate for the network the charge was matched to. observed_estimate: that network's
// typical public price. Neither was billed by anyone or entered by the user.
const ESTIMATED_SOURCES = ["network_estimate", "observed_estimate"] as const;

export const isEstimatedSource = (source: string | null | undefined): boolean => (ESTIMATED_SOURCES as readonly string[]).includes(source ?? "");

type Costed = Pick<Charge, "Cost" | "CostSource" | "cost_source" | "cost_source_effective" | "estimated_cost" | "EnergyEstimated">;

// The figure a screen shows for the charge (its cost, else the home-rate fallback) is an estimate. A cost that follows from an
// estimated energy figure is one too. False when there is no figure.
export function isCostEstimated(c: Costed): boolean {
  if (c.Cost > 0) return isEstimatedSource(c.cost_source_effective ?? c.CostSource ?? c.cost_source) || isEnergyEstimated(c);
  return (c.estimated_cost ?? 0) > 0;
}

// Any part of a total split by cost source is an estimate, so the total is one.
export function hasEstimatedPart(bySource: Record<string, number | undefined> | null | undefined): boolean {
  return Object.entries(bySource ?? {}).some(([source, amount]) => isEstimatedSource(source) && (amount ?? 0) > 0);
}
