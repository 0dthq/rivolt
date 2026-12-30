// The parts of a charge's price editor, shared by the charge page (PricingCard) and the rows on Money, so there is one editor.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { backend, type Charge, type ChargingNetwork } from "../lib/api";
import { appPath } from "../lib/demo";
import { formatMoney } from "../lib/ledger";
import { SET_RATE_FIRST, SET_RATE_PATH, networkRateSet } from "../lib/networkRates";

export type PricingBody = Parameters<typeof backend.updateChargePricing>[1];

// The writes for one charge's price. Whatever is saved, everything built on the charges is read again: the Money statement is a
// server aggregate over them, and drive costs come from them.
export function useChargePricing(id: string) {
  const qc = useQueryClient();
  const reread = () => Promise.all([["charges"], ["drives"], ["ledger"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
  const update = useMutation({ mutationFn: (body: PricingBody) => backend.updateChargePricing(id, body), onSuccess: reread });
  const confirm = useMutation({ mutationFn: () => backend.confirmChargePricing(id), onSuccess: reread });
  const unconfirm = useMutation({ mutationFn: () => backend.unconfirmChargePricing(id), onSuccess: reread });
  return { update, confirm, unconfirm };
}

function ratePerKWhFromTotal(total: number, energyKWh: number): string {
  return (total / energyKWh).toFixed(5);
}

// trimRate shows a stored rate with at least 3 and up to 5 decimals, so a rate
// saved from a total reopens exactly and a re-save does not drift the cost.
function trimRate(v: number): string {
  return v.toFixed(5).replace(/0{1,2}$/, "");
}

export const memberRate = (n: ChargingNetwork): number =>
  n.member_active && (n.member_price_per_kwh ?? 0) > 0 ? n.member_price_per_kwh! : n.price_per_kwh;

// What is being typed for one charge: the rate and the total paid fill each other in (the rate is the single stored truth).
export function usePriceEntry(charge: Charge) {
  // Seed from PricePerKWh, but fall back to Cost/Energy so a row that only has a total cost (legacy data, ElectraFi import) still
  // round-trips without surprising the user.
  const energy = charge.EnergyAddedKWh;
  const seed = charge.PricePerKWh > 0 ? charge.PricePerKWh : charge.Cost > 0 && energy > 0 ? charge.Cost / energy : 0;
  const [ppk, setPpk] = useState(seed > 0 ? trimRate(seed) : "");
  const [total, setTotal] = useState(seed > 0 && energy > 0 ? (seed * energy).toFixed(2) : "");
  const [currency, setCurrency] = useState(charge.Currency || "USD");
  // The network picked from the list. Typing a rate or a total by hand drops it: the figure is no longer that network's.
  const [picked, setPicked] = useState("");
  const show = (v: string) => {
    setPpk(v);
    const n = Number(v);
    setTotal(n > 0 && energy > 0 ? (n * energy).toFixed(2) : "");
  };
  const ppkNum = Number(ppk);
  return {
    energy,
    ppk,
    ppkNum,
    total,
    currency,
    picked,
    previewCost: ppkNum > 0 && energy > 0 ? ppkNum * energy : 0,
    setCurrency: (v: string) => setCurrency(v.toUpperCase()),
    setRate: (v: string) => {
      setPicked("");
      show(v);
    },
    setTotalPaid: (v: string) => {
      setPicked("");
      setTotal(v);
      const t = Number(v);
      setPpk(t > 0 && energy > 0 ? ratePerKWhFromTotal(t, energy) : "");
    },
    // Fills the form only; Save applies it. The member rate when the person marked that network's membership active.
    prefill: (n: ChargingNetwork) => {
      setPicked(n.name);
      show(memberRate(n).toFixed(3));
      setCurrency(n.currency || "USD");
    },
  };
}
export type PriceEntry = ReturnType<typeof usePriceEntry>;

// The price book as a picker. A network with no rate entered can't price anything.
// `value`: the network the select shows as chosen. Without it the select goes back to its placeholder after a pick.
export function NetworkPrefillSelect({ networks, onPick, className, value }: { networks: ChargingNetwork[]; onPick: (n: ChargingNetwork) => void; className: string; value?: string }) {
  return (
    <select
      {...(value === undefined ? { defaultValue: "" } : { value })}
      onChange={(e) => {
        const n = networks.find((x) => x.name === e.target.value);
        if (n) onPick(n);
        // Back to the placeholder, so the same option can be picked again.
        if (value === undefined) e.target.value = "";
      }}
      className={className}
    >
      <option value="" disabled>
        Pick a network…
      </option>
      {networks.map((n) => {
        if (!networkRateSet(n)) {
          return (
            <option key={n.name} value={n.name} disabled>
              {n.name} - {SET_RATE_FIRST}
            </option>
          );
        }
        const suffix = n.member_active && (n.member_price_per_kwh ?? 0) > 0 ? " member" : (n.member_price_per_kwh ?? 0) > 0 ? " guest" : "";
        return (
          <option key={n.name} value={n.name}>
            {n.name} - {memberRate(n).toFixed(3)} {n.currency}/kWh{suffix}
          </option>
        );
      })}
    </select>
  );
}

export function UnsetRateHint() {
  return (
    <span data-testid="rate-unset-hint" className="mt-1 block text-[11px] text-neutral-500">
      {SET_RATE_FIRST} for the networks marked above.{" "}
      <Link to={appPath(SET_RATE_PATH)} className="underline underline-offset-2 hover:text-neutral-300">
        Open Settings
      </Link>
    </span>
  );
}

export const priceInputClass =
  "w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-sm text-neutral-200 tabular-nums focus:border-emerald-500/60 focus:outline-hidden disabled:opacity-50";

// "Price per kWh" and "Total paid", two cells of the form's grid.
export function PriceFields({ entry }: { entry: PriceEntry }) {
  const { energy, ppk, ppkNum, total, currency } = entry;
  return (
    <>
      <label className="block">
        <span className="block text-xs text-neutral-400 mb-1">Price per kWh</span>
        <input type="number" step="any" min="0" inputMode="decimal" value={ppk} onChange={(e) => entry.setRate(e.target.value)} placeholder="e.g. 0.43" className={priceInputClass} />
      </label>
      <label className="block">
        <span className="block text-xs text-neutral-400 mb-1">Total paid</span>
        <input type="number" step="any" min="0" inputMode="decimal" data-testid="total-paid" value={total} disabled={!(energy > 0)} onChange={(e) => entry.setTotalPaid(e.target.value)} placeholder="e.g. 18.40" className={priceInputClass} />
        {energy > 0 ? (
          ppkNum > 0 && total !== "" && (
            <span data-testid="total-paid-rate" className="mt-1 block text-[11px] text-neutral-500 tabular-nums">
              = {formatMoney(ppkNum, currency || "USD", 3)}/kWh over {energy.toFixed(1)} kWh
            </span>
          )
        ) : (
          <span data-testid="total-paid-off" className="mt-1 block text-[11px] text-neutral-500">
            Needs the energy added, which this charge doesn&apos;t have. Enter a rate instead.
          </span>
        )}
      </label>
    </>
  );
}

// What Save sends for what was typed. Zero clears; the server derives the cost from rate x energy itself when the rate is above zero.
export function typedPriceBody(entry: PriceEntry, keepNetworkName: boolean): PricingBody {
  return {
    cost: entry.previewCost,
    currency: entry.currency.trim().toUpperCase(),
    price_per_kwh: entry.ppkNum > 0 ? entry.ppkNum : 0,
    ...(keepNetworkName && entry.picked && entry.ppkNum > 0 && entry.energy > 0 ? { network: entry.picked } : {}),
  };
}

// What choosing a network (not typing a figure) sends: the server's own rate for a built-in one, the person's for their own.
export function networkPriceBody(n: ChargingNetwork, charge: Charge): PricingBody {
  if (n.slug) return { network_slug: n.slug };
  const rate = memberRate(n);
  const energy = charge.EnergyAddedKWh;
  // cost too, as Save does: a rate alone stores a NULL cost and the charge stays unpriced.
  return { price_per_kwh: rate, cost: energy > 0 ? rate * energy : undefined, currency: n.currency || charge.Currency || "USD", network: n.name };
}
