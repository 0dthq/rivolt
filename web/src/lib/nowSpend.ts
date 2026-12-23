import type { ChargeStats } from "./analytics";
import { hasEstimatedPart } from "./estimatedCost";
import { formatMoney, statementTotal, type MonthSummary } from "./ledger";

export type NowSpend = { total: number; currency: string; estimated: boolean };

// The Now page's "spent" from Money's own months, so the two pages agree.
export function spendOfMonths(months: Pick<MonthSummary, "spend">[], currency: string): NowSpend {
  return {
    total: months.reduce((a, m) => a + statementTotal(m), 0),
    currency,
    estimated: months.some((m) => hasEstimatedPart(m.spend.by_source)),
  };
}

// The same figure from the charge list, for when Money has no answer.
export const spendOfCharges = (cs: Pick<ChargeStats, "cost" | "currency" | "costEstimated">): NowSpend => ({ total: cs.cost, currency: cs.currency || "USD", estimated: cs.costEstimated });

// "~" as soon as any part of it is an estimate.
export const spendText = (s: NowSpend | null): string => (s ? `${s.estimated ? "~" : ""}${formatMoney(s.total, s.currency)}` : "—");
