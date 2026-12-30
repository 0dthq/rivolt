// Confirming or changing one charge's price inside its row on Money, without opening the charge. The editor's parts are the charge
// page's (components/pricing), and so are the writes.
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, type Charge, type ChargingNetwork } from "../lib/api";
import { isOpenNetworkState } from "../lib/autoNetwork";
import { useDesignPreview } from "../lib/config";
import { formatMoney } from "../lib/ledger";
import { networkRateSet } from "../lib/networkRates";
import { saveErrorText } from "../lib/saveError";
import { ApiError } from "../lib/api";
import { NetworkPrefillSelect, PriceFields, UnsetRateHint, memberRate, networkPriceBody, type PricingBody, priceInputClass, typedPriceBody, useChargePricing, usePriceEntry } from "./pricing";

export const networkOf = (c: Charge): string | null => c.network || c.network_evidence?.candidates?.[0]?.network || null;
export const hasPrice = (c: Charge): boolean => c.PricePerKWh > 0;

export function confirmErrorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) return "This one can't be confirmed as it is. Use Change.";
  return saveErrorText(err);
}

export function priceLine(c: Charge): string {
  if (!hasPrice(c)) return "Pick a network or type the price";
  return `${networkOf(c) ?? "Network"} · ${formatMoney(c.PricePerKWh, c.Currency || "USD", 3)}/kWh`;
}

const button = "inline-flex h-9 items-center rounded-md border px-3 text-xs disabled:opacity-50";
const green = `${button} border-emerald-700/50 bg-emerald-900/30 text-emerald-300 hover:bg-emerald-900/50`;
const quiet = `${button} border-neutral-700 text-neutral-300 hover:bg-neutral-800`;

// `home`: a home charge, so the home rate is offered, or asked for once when there is none. `network`: whose rate the row is waiting for.
export type EditorFor = { home?: boolean; network?: { slug: string; name: string } | null };

// The rate the person pays from now on: the same writes as Settings makes, so the same rules apply there and here.
function useRememberRate(forWhat: EditorFor) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (rate: number) => {
      if (forWhat.home) {
        await backend.patchChargingRate({ home_price_per_kwh: rate });
        return;
      }
      const { slug, name } = forWhat.network!;
      // The list is saved whole: read it again so nothing changed since is lost.
      const nets = await backend.getChargingNetworks();
      const set = (n: ChargingNetwork): ChargingNetwork => (n.member_active && (n.member_price_per_kwh ?? 0) > 0 ? { ...n, member_price_per_kwh: rate } : { ...n, price_per_kwh: rate });
      await backend.setChargingNetworks(
        nets.some((n) => n.slug === slug) ? nets.map((n) => (n.slug === slug ? set(n) : n)) : [...nets, { name, slug, price_per_kwh: rate, currency: "USD" }],
      );
    },
    onSuccess: () => Promise.all([["charging-settings"], ["settings", "charging"], ["charging-networks"], ["ledger"]].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
}

export function Editor({ charge, onDone, onCancel, home, network }: { charge: Charge; onDone: () => void; onCancel?: () => void } & EditorFor) {
  const { update } = useChargePricing(charge.ID);
  const entry = usePriceEntry(charge);
  const keepsName = useDesignPreview("named_chargers");
  const networks = useQuery({ queryKey: ["charging-networks"], queryFn: () => backend.getChargingNetworks(), staleTime: 60_000 });
  const settings = useQuery({ queryKey: ["charging-settings"], queryFn: () => backend.getChargingSettings(), staleTime: 60_000, retry: 0, enabled: !!home });
  const list = networks.data ?? [];
  const picked = list.find((n) => n.name === entry.picked);
  // The network this price is already at, shown as chosen.
  const known = (hasPrice(charge) && list.find((n) => n.name === networkOf(charge))?.name) || "";
  const homeRate = home ? (settings.data?.home_price_per_kwh ?? 0) : 0;
  // Offered only when there is nothing to lose: no home rate yet, or a network the person has no rate of their own for.
  const rememberAs = home
    ? settings.isSuccess && !(homeRate > 0)
      ? "Save as my home rate for new charges"
      : null
    : network && !list.some((n) => n.slug === network.slug && memberRate(n) > 0)
      ? `Save as my ${network.name} rate for new charges`
      : null;
  const remember = useRememberRate({ home, network });
  const [keep, setKeep] = useState(true);
  const busy = update.isPending || remember.isPending;
  const save = (body: PricingBody) => update.mutate(body, { onSuccess: onDone });
  const failed = remember.isError ? remember.error : update.isError ? update.error : null;
  return (
    <form
      data-testid="price-editor"
      className="mt-2 grid grid-cols-2 gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(entry.ppkNum > 0)) return;
        if (rememberAs && keep && !picked) {
          try {
            await remember.mutateAsync(entry.ppkNum);
          } catch {
            return;
          }
        }
        save(picked ? networkPriceBody(picked, charge) : typedPriceBody(entry, keepsName));
      }}
    >
      {!home && list.length > 0 && (
        <label className="col-span-2 block">
          <span className="sr-only">Network</span>
          <NetworkPrefillSelect networks={list} onPick={entry.prefill} className={priceInputClass} value={entry.picked || known} />
          {list.some((n) => !networkRateSet(n)) && <UnsetRateHint />}
        </label>
      )}
      <PriceFields entry={entry} />
      {rememberAs && !picked && (
        <label className="col-span-2 flex min-h-9 items-center gap-2 text-xs text-neutral-300">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="h-4 w-4 accent-emerald-500" />
          {rememberAs}
        </label>
      )}
      <div className="col-span-2 flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy || !(entry.ppkNum > 0)} className={green}>
          {busy ? "Saving…" : "Save"}
        </button>
        {/* Not on a charge that is at it already: that tap would change nothing. */}
        {homeRate > 0 && entry.energy > 0 && !(charge.CostSource === "home_rate" && charge.PricePerKWh === homeRate) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => save({ use_home_rate: true })}
            className={quiet}
          >
            Use my home rate · {formatMoney(homeRate, settings.data?.home_currency || "USD", 3)}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => save({ free: true, currency: entry.currency || undefined })} className={quiet}>
          Free
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className={quiet}>
            Cancel
          </button>
        )}
      </div>
      {failed != null && (
        <p role="alert" className="col-span-2 text-xs text-rose-400">
          {saveErrorText(failed)}
        </p>
      )}
    </form>
  );
}

// The line of buttons under a charge. It is the same height before and after a confirm, so the next row stays where it is.
// `line`: what the row says about the price, when the row has no such line of its own. `error`: a failed "Confirm all".
export function PriceActions({ charge, line, error }: { charge: Charge; line?: ReactNode; error?: string | null }) {
  const { confirm, unconfirm } = useChargePricing(charge.ID);
  const [editing, setEditing] = useState(false);
  const open = isOpenNetworkState(charge.network_state);
  const confirmed = charge.network_state === "confirmed" && charge.CostSource === "network_estimate";
  const failed = confirm.isError ? confirmErrorText(confirm.error) : unconfirm.isError ? saveErrorText(unconfirm.error) : error;
  // Nothing matched, so there is nothing to confirm: the fields are there straight away.
  const unpriced = open && !hasPrice(charge);
  return (
    <div data-testid="price-actions" data-charge={charge.ID} className="min-w-0">
      {line}
      {unpriced ? (
        <Editor charge={charge} onDone={() => {}} />
      ) : (
        <div className={`mt-1.5 min-h-9 flex-wrap items-center gap-2 ${editing && open ? "hidden" : "flex"}`}>
          {open ? (
            // While the row is being changed, Save and Cancel are the only buttons.
            !editing && <>
              <button type="button" disabled={confirm.isPending} onClick={() => confirm.mutate()} className={green}>
                {confirm.isPending ? "Confirming…" : "Confirm"}
              </button>
              <button type="button" aria-expanded={editing} onClick={() => setEditing((v) => !v)} className={quiet}>
                Change
              </button>
            </>
          ) : confirmed ? (
            <>
              <span role="status" className="inline-flex h-9 items-center gap-1 text-xs text-emerald-300">
                <span aria-hidden>✓</span> Confirmed
              </span>
              <button
                type="button"
                disabled={unconfirm.isPending}
                onClick={() => {
                  confirm.reset();
                  unconfirm.mutate();
                }}
                className={quiet}
              >
                {unconfirm.isPending ? "Undoing…" : "Undo"}
              </button>
            </>
          ) : (
            <span role="status" className="inline-flex h-9 items-center gap-1 text-xs text-emerald-300">
              <span aria-hidden>✓</span> Saved
            </span>
          )}
        </div>
      )}
      {editing && open && !unpriced && <Editor charge={charge} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />}
      {failed && (
        <p role="alert" className="mt-1 text-xs text-rose-400">
          {failed}
        </p>
      )}
    </div>
  );
}
