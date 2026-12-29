import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../lib/api";
import { renameTrip, TRIP_NAME_MAX } from "../lib/wholeTrip";

const BUTTON = "min-h-11 rounded-md px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:opacity-50";

// The road trip's name, kept in the account. Saved empty, the trip goes by its dates again.
export function TripNameForm({ id, name, dates, onDone }: { id: string; name: string; dates: string; onDone: () => void }) {
  const [text, setText] = useState(name);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => renameTrip(id, text),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["ledger"] }); // this page and the Activity list
      onDone();
    },
  });
  const status = save.error instanceof ApiError ? save.error.status : 0;
  const why = status === 404 ? "This trip has changed. Open it again from Activity." : status === 400 ? "This name can't be used. Remove any special characters and save again." : "The name wasn't saved. Try again in a moment.";
  return (
    <form
      data-testid="trip-name-form"
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}
      onKeyDown={(e) => { if (e.key === "Escape") onDone(); }}
    >
      <label className="min-w-0 grow basis-64 text-xs text-neutral-500 sm:max-w-md">
        Trip name
        <input
          autoFocus value={text} maxLength={TRIP_NAME_MAX} placeholder={dates} autoComplete="off" enterKeyHint="done" onChange={(e) => setText(e.target.value)}
          className="mt-1 block min-h-11 w-full rounded-md border border-neutral-700 bg-neutral-900 px-3 text-sm text-neutral-100 pointer-coarse:text-[16px] placeholder:text-neutral-500 focus:border-emerald-600 focus:outline-none"
        />
      </label>
      <button type="submit" disabled={save.isPending} className={`${BUTTON} bg-emerald-600 font-medium text-white hover:bg-emerald-500`}>{save.isPending ? "Saving" : "Save"}</button>
      <button type="button" onClick={onDone} className={`${BUTTON} text-neutral-300 hover:text-neutral-100`}>Cancel</button>
      <p className="basis-full text-xs text-neutral-500">Leave it empty to use the dates.</p>
      {save.isError && <p role="alert" className="basis-full text-xs text-red-400">{why}</p>}
    </form>
  );
}
