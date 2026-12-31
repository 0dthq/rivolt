// Every charge whose auto-detected network is awaiting a look, across all months, newest first, grouped by month. A confirmed row
// stays until the list is left, so nothing slides under the finger; going to a charge and back is not leaving it.
import { useEffect, useState } from "react";
import { Link, useNavigationType } from "react-router-dom";
import { ConfirmAll } from "./ConfirmAll";
import { type Charge } from "../lib/api";
import { isOpenNetworkState } from "../lib/autoNetwork";
import { detailPath } from "../lib/demo";
import { formatDateTime } from "../lib/format";
import { formatMoney, monthLabel } from "../lib/ledger";
import { hasPrice, PriceActions, priceLine } from "./PriceActions";

let listed: ReadonlySet<string> = new Set();

export function ToConfirmList({ charges }: { charges: Charge[] }) {
  // What was open when the list came up, or has been since. Coming back (history) brings the same rows.
  const back = useNavigationType() === "POP";
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => (back ? listed : new Set()));
  const opened = charges.filter((c) => isOpenNetworkState(c.network_state) && !seen.has(c.ID));
  if (opened.length > 0) setSeen(new Set([...seen, ...opened.map((c) => c.ID)]));
  useEffect(() => {
    listed = seen;
  }, [seen]);
  const rows = charges.filter((c) => seen.has(c.ID) || isOpenNetworkState(c.network_state)).sort((a, b) => b.StartedAt.localeCompare(a.StartedAt));
  if (rows.length === 0) return <p className="text-sm text-neutral-500">Nothing to confirm.</p>;

  const months = new Map<string, Charge[]>();
  for (const c of rows) {
    const key = new Date(c.StartedAt).toLocaleDateString("en-CA").slice(0, 7);
    months.set(key, [...(months.get(key) ?? []), c]);
  }
  return (
    <div className="space-y-4" data-testid="to-confirm-list">
      <ConfirmAll charges={rows} />
      {[...months].map(([period, list]) => (
        <section key={period} aria-label={monthLabel(period)}>
          <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-neutral-500">{monthLabel(period)}</h3>
          <ul className="divide-y divide-neutral-800/70">
            {list.map((c) => {
              const priced = hasPrice(c);
              return (
                <li key={c.ID} className="py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <Link to={detailPath("charges", c.ID)} className="truncate text-sm text-neutral-100 underline decoration-neutral-700 underline-offset-4 hover:text-emerald-300">
                      {formatDateTime(c.StartedAt)}
                    </Link>
                    <span className="shrink-0 text-sm tabular-nums text-neutral-100">{priced ? formatMoney(c.Cost, c.Currency || "USD") : "Unpriced"}</span>
                  </div>
                  <PriceActions
                    charge={c}
                    line={
                      <p className="mt-0.5 text-xs text-neutral-400">
                        {priceLine(c)}
                        {c.EnergyAddedKWh > 0 && ` · ${c.EnergyAddedKWh.toFixed(1)} kWh`}
                        {c.network_state === "needs_confirmation" && priced && <span className="text-amber-300"> · please check</span>}
                      </p>
                    }
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
