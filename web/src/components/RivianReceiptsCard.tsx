import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, backend } from "../lib/api";
import { Card, Toggle } from "./ui";

const KEY = ["rivian-receipts"];
const plain = "rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:border-neutral-500 disabled:opacity-50";
const danger = "rounded-md bg-rose-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-rose-600 disabled:opacity-40";

// Settings -> Charging: the switch for reading Rivian charging receipts, off by default. Turning it off deletes what was stored, so it
// asks first. Where the operator has receipts off there is nothing to offer, except to an account that is still opted in: it can turn it off.
export function RivianReceiptsCard() {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: KEY, queryFn: () => backend.rivianReceiptsGet(), retry: 0 });
  const [confirming, setConfirming] = useState(false);
  const put = useMutation({
    mutationFn: (optIn: boolean) => backend.rivianReceiptsPut(optIn),
    onSuccess: (r, optIn) => {
      qc.setQueryData(KEY, r);
      // Charges, costs and ledgers carry billed amounts that are gone now.
      if (!optIn) void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== KEY[0] });
    },
    // The server saves the choice before it deletes, so a failed request may still have turned it off: ask before saying anything.
    onError: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const data = state.data;
  if (!data) {
    if (!state.isError || (state.error instanceof ApiError && state.error.status === 404)) return null;
    return (
      <Card title="Rivian charging receipts" id="receipts">
        <p role="alert" className="text-sm text-rose-400">Couldn&apos;t load this setting: {(state.error as Error).message}</p>
        <button type="button" className={`${plain} mt-2`} onClick={() => void state.refetch()}>Try again</button>
      </Card>
    );
  }
  const on = data.opt_in;
  if (!data.available && !on && put.isIdle) return null;
  const turningOff = put.variables === false;
  const change = (optIn: boolean) => {
    setConfirming(false);
    put.mutate(optIn);
  };
  return (
    <Card title="Rivian charging receipts" id="receipts">
      <div className="flex items-start justify-between gap-4">
        <div>
          <label htmlFor="receipts-toggle" className="text-sm text-neutral-100">Read my Rivian charging receipts</label>
          <p className="mt-1 text-xs text-neutral-500">
            Rivolt reads the charging sessions Rivian has billed to your account (amount, energy, times, vendor, city and, away from home, the
            charger name), so public charging shows what you actually paid. Off by default. Turning it off deletes the stored receipts.{" "}
            <a href="/privacy" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-neutral-300">Privacy</a>
          </p>
        </div>
        <Toggle
          id="receipts-toggle"
          checked={on}
          disabled={put.isPending || (!data.available && !on)}
          onChange={(v) => {
            put.reset();
            if (v) change(true);
            else setConfirming(true);
          }}
        />
      </div>
      {!data.available && on && (
        <p data-receipts-paused className="mt-2 text-xs text-amber-300">
          Rivolt isn&apos;t reading receipts at the moment, so nothing new is fetched. You can still turn this off, which deletes the stored ones.
        </p>
      )}
      {confirming && on && (
        <div role="alertdialog" aria-label="Turn off and delete receipts" className="mt-3 rounded-md border border-rose-500/40 bg-rose-500/10 p-3 text-sm">
          <p className="font-medium text-rose-200">Turn off and delete receipts?</p>
          <p className="mt-1 text-xs text-neutral-300">
            This deletes the receipts Rivolt stored. Charges that show a billed amount or receipt energy go back to Rivolt&apos;s own figures. Your
            drives and charges stay.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={danger} onClick={() => change(false)}>Turn off and delete</button>
            <button type="button" className={plain} onClick={() => setConfirming(false)}>Keep on</button>
          </div>
        </div>
      )}
      {put.isPending && <p role="status" className="mt-2 text-xs text-neutral-400">{turningOff ? "Deleting…" : "Saving…"}</p>}
      {put.isSuccess && !on && <p role="status" className="mt-2 text-xs text-emerald-300">Off. The stored receipts are deleted.</p>}
      {put.isError && (
        <div role="alert" className="mt-2 text-xs text-rose-400">
          {state.isError ? (
            <p>Couldn&apos;t confirm the change: {(put.error as Error).message}. Reload to see where it stands.</p>
          ) : turningOff && !on ? (
            <>
              <p>Reading is off, but deleting the stored receipts failed: {(put.error as Error).message}</p>
              <button type="button" className={`${plain} mt-2`} onClick={() => change(false)}>Delete them again</button>
            </>
          ) : turningOff ? (
            <p>Couldn&apos;t turn it off, so nothing was deleted: {(put.error as Error).message}</p>
          ) : !on ? (
            <p>Couldn&apos;t turn it on: {(put.error as Error).message}</p>
          ) : null}
        </div>
      )}
    </Card>
  );
}
