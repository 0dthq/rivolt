// The charge pill on the plan map: "25 min · 40→80%". On a corrected plan the minutes are a floor when the charge takes longer, and a
// place the truck does not get to says only that.
export function chargePillText(minutes: number, arrivalSoC: number, departureSoC: number, longer?: boolean, notReached?: boolean): string {
  if (notReached) return "not reached";
  return `${minutes}${longer ? "+" : ""} min · ${Math.round(arrivalSoC)}→${Math.round(departureSoC)}%`;
}
