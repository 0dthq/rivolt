// "Confirm all N" over the list of charges to confirm: every detected price as shown, in one request, with one Undo. A charge
// without a price is not among them and stays in the list.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, backend, type Charge } from "../lib/api";
import { isOpenNetworkState } from "../lib/autoNetwork";
import { inDemo } from "../lib/demo";
import { Icon, doneIcon } from "../icons";
import { saveErrorText } from "../lib/saveError";
import { button, green, hasPrice } from "./PriceActions";

const MAX = 200; // the server's cap for one request

const confirmable = (c: Charge) =>
  isOpenNetworkState(c.network_state) && hasPrice(c) && (c.CostSource === "network_estimate" || c.CostSource === "observed_estimate");

export function ConfirmAll({ charges }: { charges: Charge[] }) {
  const qc = useQueryClient();
  const reread = () => Promise.all([["charges"], ["drives"], ["ledger"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
  const open = charges.filter(confirmable).slice(0, MAX);
  const all = useMutation({
    mutationFn: () => backend.confirmAllCharges(open.map((c) => ({ id: c.ID, price_per_kwh: c.PricePerKWh }))),
    onSuccess: reread,
    onError: reread, // a 409 means the list is behind
  });
  const undo = useMutation({
    mutationFn: (batch: string) => backend.undoConfirmAll(batch),
    onSuccess: async () => {
      await reread();
      all.reset();
    },
  });
  // Once shown, the line keeps its height, so no row moves under a finger.
  const [shown, setShown] = useState(false);
  const offer = open.length >= 2;
  if (!shown && offer) setShown(true);
  if (inDemo() || (!shown && !offer)) return null;

  const failed = all.isError
    ? all.error instanceof ApiError && all.error.status === 409
      ? "Something here changed, so nothing was confirmed. Look again."
      : saveErrorText(all.error)
    : undo.isError
      ? saveErrorText(undo.error)
      : null;
  const left = undo.data?.left ?? 0;
  return (
    <div data-testid="confirm-all">
      <div className="flex min-h-9 flex-wrap items-center gap-2">
        {all.data ? (
          <>
            <span role="status" className="inline-flex h-9 items-center gap-1 text-xs text-emerald-300">
              <Icon svg={doneIcon} /> {all.data.done} confirmed
            </span>
            <button
              type="button"
              disabled={undo.isPending}
              onClick={() => undo.mutate(all.data.batch)}
              className={`${button} border-neutral-700 text-neutral-300 hover:bg-neutral-800`}
            >
              {undo.isPending ? "Undoing…" : "Undo all"}
            </button>
          </>
        ) : (
          offer && (
            <button type="button" disabled={all.isPending} onClick={() => all.mutate()} className={green}>
              {all.isPending ? "Confirming…" : `Confirm all ${open.length}`}
            </button>
          )
        )}
      </div>
      {left > 0 && (
        <p role="status" className="mt-1 text-xs text-amber-300">
          {left === 1 ? "1 charge was" : `${left} charges were`} changed since and left as {left === 1 ? "it is" : "they are"}.
        </p>
      )}
      {failed && (
        <p role="alert" className="mt-1 text-xs text-rose-400">
          {failed}
        </p>
      )}
    </div>
  );
}
