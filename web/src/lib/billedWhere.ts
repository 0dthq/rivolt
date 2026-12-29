// Where Rivian's receipt says a billed session was, as one line: network, charger name, city. A part the charger's
// name already says is left out. "" when the receipt says nothing.
export function billedWhere(c: { billed_vendor?: string | null; billed_charger?: string | null; billed_city?: string | null }): string {
  const name = c.billed_charger?.trim() ?? "";
  const said = (s: string) => name.toLowerCase().includes(s.toLowerCase());
  const vendor = c.billed_vendor?.trim() ?? "";
  const city = c.billed_city?.trim() ?? "";
  return [vendor && !said(vendor) ? vendor : "", name, city && !said(city) ? city : ""].filter(Boolean).join(" · ");
}

// The charger to show for a charge: the name the person gave, else what Rivian's receipt says.
export function chargeWhere(c: Parameters<typeof billedWhere>[0] & { charger_name?: string | null }): string {
  return c.charger_name?.trim() || billedWhere(c);
}
