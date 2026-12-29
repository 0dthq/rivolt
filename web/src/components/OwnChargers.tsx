// Settings > Charging networks: the fast chargers the person named (design key named_chargers), to rename, undo or delete.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, type OwnCharger } from "../lib/api";
import { useDesignPreview } from "../lib/config";

const input = "w-full min-w-0 sm:w-auto sm:flex-1 rounded-sm border border-neutral-700 bg-neutral-900 px-2 py-1 text-sm text-neutral-100";
const link = "text-xs underline underline-offset-2 text-neutral-400 hover:text-neutral-100";

export function OwnChargersPanel() {
  const on = useDesignPreview("named_chargers");
  const q = useQuery({ queryKey: ["own-chargers"], queryFn: ({ signal }) => backend.ownChargers(signal), enabled: on });
  if (!on || !q.data?.chargers.length) return null;
  return (
    <section data-own-chargers className="mt-6 border-t border-neutral-800 pt-4">
      <h3 className="text-sm font-medium text-neutral-100">Chargers you named</h3>
      <p className="mt-1 text-xs text-neutral-500">Only you see these.</p>
      <ul className="mt-3 divide-y divide-neutral-800">
        {q.data.chargers.map((c) => (
          <Row key={c.id} charger={c} />
        ))}
      </ul>
    </section>
  );
}

function Row({ charger }: { charger: OwnCharger }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(charger.name);
  const [network, setNetwork] = useState(charger.network ?? "");
  const done = () => {
    setEditing(false);
    for (const key of ["own-chargers", "charges", "charge", "ledger"]) qc.invalidateQueries({ queryKey: [key] });
  };
  const edit = useMutation({ mutationFn: () => backend.editOwnCharger(charger.id, { name: name.trim(), network: network.trim() }), onSuccess: done });
  const unfill = useMutation({ mutationFn: () => backend.unfillOwnCharger(charger.id), onSuccess: done });
  const del = useMutation({ mutationFn: () => backend.deleteOwnCharger(charger.id), onSuccess: done });
  const failed = edit.isError || unfill.isError || del.isError;

  return (
    <li className="py-2 text-sm">
      {editing ? (
        <form
          className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) edit.mutate();
          }}
        >
          <input aria-label="Name" className={input} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          <input aria-label="Network (optional)" placeholder="Network (optional)" className={input} value={network} maxLength={40} onChange={(e) => setNetwork(e.target.value)} />
          <div className="flex gap-3">
            <button type="submit" className={link}>
              Save
            </button>
            <button type="button" onClick={() => setEditing(false)} className={link}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="min-w-0 break-words text-neutral-200">{charger.name}</span>
          <span className="text-xs text-neutral-500">
            {[charger.network, `${charger.charges} ${charger.charges === 1 ? "charge" : "charges"}`].filter(Boolean).join(" · ")}
          </span>
          <span className="ml-auto flex flex-wrap gap-3">
            <button type="button" onClick={() => setEditing(true)} className={link}>
              Edit
            </button>
            {charger.filled > 0 && (
              <button type="button" onClick={() => unfill.mutate()} disabled={unfill.isPending} className={link}>
                Undo {charger.filled} earlier
              </button>
            )}
            <button
              type="button"
              disabled={del.isPending}
              onClick={() => {
                if (window.confirm(`Delete "${charger.name}"? Its name comes off your charges. Prices stay.`)) del.mutate();
              }}
              className={link}
            >
              Delete
            </button>
          </span>
        </div>
      )}
      {failed && <p className="mt-1 text-xs text-rose-300">That didn't work. Try again.</p>}
    </li>
  );
}
