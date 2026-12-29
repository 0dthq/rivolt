// A plug-in that put nothing into the battery: a failed try. It has one label everywhere and no price is asked for it or estimated on it.

export const NO_ENERGY_TEXT = "No energy added";

// The server's crumb (ledger): under this a charge added no energy.
export const CRUMB_KWH = 0.05;

// No energy and no rise in charge level. A rise with no energy is a lost count, not a failed try.
export function addedNoEnergy(kwh: number, startSoC: number | null, endSoC: number | null): boolean {
  return kwh < CRUMB_KWH && !((endSoC ?? 0) - (startSoC ?? 0) >= 1);
}

// Money that was really charged or that the person typed (Free included), as against our estimate on a trace of energy.
export function realPrice(source: string | null | undefined, cost: number | null, billed?: number | null): boolean {
  return billed != null || source === "user" || (source === "rivian" && !!cost);
}
