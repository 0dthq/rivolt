// A saved network rate and the sessions from before it: asked right after Save, and offered later as a button with the number.
// Nothing changes without a yes, and a yes can be undone.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, backend, type RatePreview } from "../lib/api";
import { saveErrorText } from "../lib/saveError";
import { button, green } from "./PriceActions";

const money = (v: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(v);
const rate = (v: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 3 }).format(v);
const sessions = (n: number) => `${n} ${n === 1 ? "session" : "sessions"}`;
const quiet = `${button} border-neutral-700 text-neutral-300 hover:bg-neutral-800`;

function question(p: RatePreview): string {
  const n = p.typical.count + p.unpriced.count;
  const one = n === 1;
  const lead = `${n} earlier ${one ? "session" : "sessions"}`;
  if (p.unpriced.count === 0) return `${lead} ${one ? "uses" : "use"} a typical price. Use your ${rate(p.price_per_kwh)} instead?`;
  if (p.typical.count === 0) return `${lead} ${one ? "has" : "have"} no price. Use your ${rate(p.price_per_kwh)}?`;
  return `${lead} have a typical price or none. Use your ${rate(p.price_per_kwh)} instead?`;
}

export function EarlierSessions({ slug, price, asked, onClose }: { slug: string; price: number; asked: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  // Read again only for this network: each read counts against the server's limit.
  const preview = useQuery({ queryKey: ["rate-preview", slug, price], queryFn: () => backend.previewNetworkRate(slug), refetchOnMount: "always" });
  const reread = () => Promise.all([["ledger"], ["charges"], ["drives"], ["rate-preview", slug]].map((queryKey) => qc.invalidateQueries({ queryKey })));
  const [opened, setOpened] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const [done, setDone] = useState<{ batch: string; priced: number } | null>(null);
  const [undone, setUndone] = useState<{ undone: number; left: number } | null>(null);
  const close = () => {
    setOpened(false);
    setEarlier(false);
    onClose();
  };
  const apply = useMutation({
    mutationFn: (p: RatePreview) => backend.applyNetworkRate(slug, p.token, earlier),
    onSuccess: async (r) => {
      await reread();
      close();
      setDone(r.priced > 0 ? r : null);
    },
    onError: reread, // a 409 means the question is behind
  });
  const undo = useMutation({
    mutationFn: (batch: string) => backend.undoNetworkRate(batch),
    onSuccess: async (r) => {
      await reread();
      setDone(null);
      setUndone(r);
    },
  });
  const p = preview.data;
  const main = p ? p.typical.count + p.unpriced.count : 0;
  const total = main + (p?.earlier.count ?? 0);
  const open = (asked || opened) && !!p && total > 0;
  const picked = p ? [p.typical, p.unpriced, ...(earlier ? [p.earlier] : [])] : [];
  const stale = apply.error instanceof ApiError && apply.error.status === 409;
  const failed = stale ? "These sessions changed since you were asked. Here they are now." : apply.isError ? saveErrorText(apply.error) : undo.isError ? saveErrorText(undo.error) : null;

  if (!open && !done && !undone && !failed && total === 0) return null;
  return (
    <div className="mt-2 text-xs" data-testid="earlier-sessions">
      {done ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-emerald-300">{sessions(done.priced)} updated</span>
          <button type="button" disabled={undo.isPending} onClick={() => undo.mutate(done.batch)} className={quiet}>
            {undo.isPending ? "Undoing…" : "Undo"}
          </button>
        </div>
      ) : open && p ? (
        <div role="group" aria-label={`Earlier sessions at ${p.network}`} className="rounded-md border border-emerald-700/60 bg-neutral-900/60 p-2.5">
          {main > 0 && <p className="text-sm text-neutral-100">{question(p)}</p>}
          {p.earlier.count > 0 && (
            <label className="mt-1.5 flex min-h-9 items-center gap-2 text-neutral-200">
              <input type="checkbox" checked={earlier} onChange={(e) => setEarlier(e.target.checked)} />
              <span>
                {sessions(p.earlier.count)} {p.earlier.count === 1 ? "uses" : "use"} {p.earlier_price > 0 ? `your earlier price of ${rate(p.earlier_price)}` : "an earlier price of yours"}
              </span>
            </label>
          )}
          {(main > 0 || earlier) && (
            <p className="mt-1 text-neutral-400 tabular-nums">
              Their total: {money(picked.reduce((s, g) => s + g.before, 0))} now, {money(picked.reduce((s, g) => s + g.after, 0))} after.
            </p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={apply.isPending || (main === 0 && !earlier)} onClick={() => apply.mutate(p)} className={green}>
              {apply.isPending ? "Updating…" : "Update them"}
            </button>
            <button
              type="button"
              disabled={apply.isPending}
              onClick={() => {
                apply.reset();
                close();
              }}
              className={quiet}
            >
              Keep as they are
            </button>
          </div>
        </div>
      ) : (
        total > 0 && (
          <button
            type="button"
            onClick={() => {
              setUndone(null);
              apply.reset();
              setOpened(true);
            }}
            className={quiet}
          >
            Update {main || total} earlier {(main || total) === 1 ? "session" : "sessions"}
          </button>
        )
      )}
      {undone && !done && (
        <p role="status" className="mt-1 text-neutral-400">
          {undone.undone > 0 ? "Put back as they were." : "Nothing was put back."}
          {undone.left > 0 && ` ${sessions(undone.left)} changed since ${undone.left === 1 ? "was" : "were"} left as ${undone.left === 1 ? "it is" : "they are"}.`}
        </p>
      )}
      {failed && <p role="alert" className="mt-1 text-rose-300">{failed}</p>}
    </div>
  );
}
