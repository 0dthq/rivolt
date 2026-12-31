// What a charge's row on Money offers: confirm the price as found, in one tap, or go to the charge to change it.
import { type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, backend, type Charge } from "../lib/api";
import { isOpenNetworkState } from "../lib/autoNetwork";
import { detailPath } from "../lib/demo";
import { Icon, doneIcon } from "../icons";
import { formatMoney } from "../lib/ledger";
import { saveErrorText } from "../lib/saveError";

export const networkOf = (c: Charge): string | null => c.network || c.network_evidence?.candidates?.[0]?.network || null;
export const hasPrice = (c: Charge): boolean => c.PricePerKWh > 0;

export function priceLine(c: Charge): string {
  if (!hasPrice(c)) return "No price found";
  return `${networkOf(c) ?? "Network"} · ${formatMoney(c.PricePerKWh, c.Currency || "USD", 3)}/kWh`;
}

function confirmErrorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) return "This one can't be confirmed as it is. Use Modify.";
  return saveErrorText(err);
}

export const button = "inline-flex h-9 items-center rounded-md border px-3 text-xs disabled:opacity-50";
export const green = `${button} border-emerald-700/50 bg-emerald-900/30 text-emerald-300 hover:bg-emerald-900/50`;
const quiet = "inline-flex h-9 items-center px-2 text-xs text-neutral-400 underline underline-offset-4 hover:text-neutral-100";

// The line of buttons under a charge. It is the same height before and after a confirm, so the next row stays where it is.
// `line`: what the row says about the price.
export function PriceActions({ charge, line }: { charge: Charge; line?: ReactNode }) {
  const qc = useQueryClient();
  const reread = () => Promise.all([["charges"], ["drives"], ["ledger"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
  const confirm = useMutation({ mutationFn: () => backend.confirmChargePricing(charge.ID), onSuccess: reread });
  const unconfirm = useMutation({ mutationFn: () => backend.unconfirmChargePricing(charge.ID), onSuccess: reread });
  const open = isOpenNetworkState(charge.network_state);
  const confirmed = charge.network_state === "confirmed" && (charge.CostSource === "network_estimate" || charge.CostSource === "observed_estimate");
  const failed = confirm.isError ? confirmErrorText(confirm.error) : unconfirm.isError ? saveErrorText(unconfirm.error) : null;
  const to = `${detailPath("charges", charge.ID)}#pricing`;
  return (
    <div data-testid="price-actions" data-charge={charge.ID} className="min-w-0">
      {line}
      <div className="mt-1.5 flex min-h-9 flex-wrap items-center gap-2">
        {open && !hasPrice(charge) ? (
          // Nothing matched, so there is nothing to confirm.
          <Link to={to} className={green}>
            Add price
          </Link>
        ) : (
          <>
            {open ? (
              <button type="button" disabled={confirm.isPending} onClick={() => confirm.mutate()} className={green}>
                {confirm.isPending ? "Confirming…" : "Confirm"}
              </button>
            ) : confirmed ? (
              <>
                <span role="status" className="inline-flex h-9 items-center gap-1 text-xs text-emerald-300">
                  <Icon svg={doneIcon} /> Confirmed
                </span>
                <button
                  type="button"
                  disabled={unconfirm.isPending}
                  onClick={() => {
                    confirm.reset();
                    unconfirm.mutate();
                  }}
                  className={`${button} border-neutral-700 text-neutral-300 hover:bg-neutral-800`}
                >
                  {unconfirm.isPending ? "Undoing…" : "Undo"}
                </button>
              </>
            ) : (
              <span role="status" className="inline-flex h-9 items-center gap-1 text-xs text-emerald-300">
                <Icon svg={doneIcon} /> Saved
              </span>
            )}
            <Link to={to} className={quiet}>
              Modify
            </Link>
          </>
        )}
      </div>
      {failed && (
        <p role="alert" className="mt-1 text-xs text-rose-400">
          {failed}
        </p>
      )}
    </div>
  );
}

// One stop with several sessions still to confirm: one Confirm settles them all, one Undo takes it back.
export function StopActions({ charges }: { charges: Charge[] }) {
  const qc = useQueryClient();
  const reread = () => Promise.all([["charges"], ["drives"], ["ledger"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
  const open = charges.filter((c) => isOpenNetworkState(c.network_state));
  const confirmed = charges.filter((c) => c.network_state === "confirmed" && (c.CostSource === "network_estimate" || c.CostSource === "observed_estimate"));
  const confirm = useMutation({
    mutationFn: () => backend.confirmAllCharges(open.map((c) => ({ id: c.ID, price_per_kwh: c.PricePerKWh }))),
    onSuccess: reread,
    onError: reread,
  });
  const undo = useMutation({
    mutationFn: async () => {
      for (const c of confirmed) await backend.unconfirmChargePricing(c.ID);
    },
    onSettled: reread,
  });
  const failed = confirm.isError ? confirmErrorText(confirm.error) : undo.isError ? saveErrorText(undo.error) : null;
  // Modify goes to the first one still open.
  const to = `${detailPath("charges", (open[0] ?? charges[0]).ID)}#pricing`;
  return (
    <div data-testid="price-actions" data-charge={(open[0] ?? charges[0]).ID} className="min-w-0">
      {/* One line when the sessions share a network and rate. */}
      {[...new Set(charges.map(priceLine))].map((line) => (
        <p key={line} className="mt-1 text-xs text-neutral-400">{line}</p>
      ))}
      <div className="mt-1.5 flex min-h-9 flex-wrap items-center gap-2">
        {open.length > 0 ? (
          <button type="button" disabled={confirm.isPending} onClick={() => confirm.mutate()} className={green}>
            {confirm.isPending ? "Confirming…" : "Confirm"}
          </button>
        ) : confirmed.length > 0 ? (
          <>
            <span role="status" className="inline-flex h-9 items-center gap-1 text-xs text-emerald-300">
              <Icon svg={doneIcon} /> Confirmed
            </span>
            <button type="button" disabled={undo.isPending} onClick={() => { confirm.reset(); undo.mutate(); }} className={`${button} border-neutral-700 text-neutral-300 hover:bg-neutral-800`}>
              {undo.isPending ? "Undoing…" : "Undo"}
            </button>
          </>
        ) : (
          <span role="status" className="inline-flex h-9 items-center gap-1 text-xs text-emerald-300">
            <Icon svg={doneIcon} /> Saved
          </span>
        )}
        <Link to={to} className={quiet}>
          Modify
        </Link>
      </div>
      {failed && (
        <p role="alert" className="mt-1 text-xs text-rose-400">
          {failed}
        </p>
      )}
    </div>
  );
}
