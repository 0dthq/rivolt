// Every charge whose auto-detected network is awaiting a look, across all months, newest first, grouped by month. Each is settled
// in its row; a settled row stays until the list is left, so nothing slides under the finger.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { backend, type Charge } from "../lib/api";
import { isOpenNetworkState } from "../lib/autoNetwork";
import { detailPath } from "../lib/demo";
import { formatDateTime } from "../lib/format";
import { formatMoney, monthLabel } from "../lib/ledger";
import { confirmErrorText, hasPrice, networkOf, PriceActions, priceLine } from "./PriceActions";

// Charges confirmed together: the same network at the same rate. Never across networks, never without a price.
const groupKey = (c: Charge): string | null => {
  const net = networkOf(c);
  return net && hasPrice(c) ? `${net}|${c.PricePerKWh}|${c.Currency || "USD"}` : null;
};

export function ToConfirmList({ charges }: { charges: Charge[] }) {
  // What was open when the list came up, or has been since.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const opened = charges.filter((c) => isOpenNetworkState(c.network_state) && !seen.has(c.ID));
  if (opened.length > 0) setSeen(new Set([...seen, ...opened.map((c) => c.ID)]));
  const rows = charges.filter((c) => seen.has(c.ID) || isOpenNetworkState(c.network_state)).sort((a, b) => b.StartedAt.localeCompare(a.StartedAt));
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (rows.length === 0) return <p className="text-sm text-neutral-500">Nothing to confirm.</p>;

  const groups = new Map<string, Charge[]>();
  for (const c of rows) {
    const k = groupKey(c);
    if (k) groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const months = new Map<string, Charge[]>();
  for (const c of rows) {
    const key = new Date(c.StartedAt).toLocaleDateString("en-CA").slice(0, 7);
    months.set(key, [...(months.get(key) ?? []), c]);
  }
  return (
    <div className="space-y-4" data-testid="to-confirm-list">
      {[...groups].filter(([, g]) => g.length > 1).map(([key, g]) => <GroupBar key={key} rows={g} onErrors={setErrors} />)}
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
                    error={errors[c.ID]}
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

// "Confirm all 3" for one network and rate, and the way back. The bar stays in its place whichever it offers.
function GroupBar({ rows, onErrors }: { rows: Charge[]; onErrors: (e: Record<string, string>) => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const open = rows.filter((c) => isOpenNetworkState(c.network_state));
  const confirmed = rows.filter((c) => c.network_state === "confirmed" && c.CostSource === "network_estimate");
  const todo = open.length > 0 ? open : confirmed;
  const cur = rows[0].Currency || "USD";
  const sum = formatMoney(todo.reduce((n, c) => n + c.Cost, 0), cur);
  // One at a time: each is the same request as a single confirm, and a failure is named on its row.
  const run = async () => {
    setBusy(true);
    const failed: Record<string, string> = {};
    for (const c of todo) {
      try {
        await (open.length > 0 ? backend.confirmChargePricing(c.ID) : backend.unconfirmChargePricing(c.ID));
      } catch (e) {
        failed[c.ID] = confirmErrorText(e);
      }
    }
    onErrors(failed);
    await Promise.all([["charges"], ["drives"], ["ledger"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
    setBusy(false);
  };
  return (
    <div data-testid="confirm-group" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-800 bg-neutral-900/60 px-3 py-2">
      <p className="min-w-0 text-xs text-neutral-300">
        {networkOf(rows[0])} · {formatMoney(rows[0].PricePerKWh, cur, 3)}/kWh
      </p>
      <button
        type="button"
        disabled={busy || todo.length === 0}
        onClick={() => void run()}
        className={`inline-flex min-h-9 items-center rounded-md border px-3 py-1 text-xs tabular-nums disabled:opacity-50 ${
          open.length > 0 ? "border-emerald-700/50 bg-emerald-900/30 text-emerald-300 hover:bg-emerald-900/50" : "border-neutral-700 text-neutral-300 hover:bg-neutral-800"
        }`}
      >
        {busy ? "Saving…" : open.length > 0 ? `Confirm all ${open.length} · ${sum}` : `Undo all ${confirmed.length}`}
      </button>
    </div>
  );
}
