import { useState, type ReactNode } from "react";
import { ProLimitNotice } from "../components/ProLimitNotice";
import type { ProLimit } from "../lib/proLimit";

// SaveTripBar: Save trip, on the result itself. The only other place to save a trip is a name field on the
// Saved tab, away from the result, and the star next to each place saves a place, not the trip: people
// looked for Save on the plan and did not find it.
export function SaveTripBar({
  defaultName,
  activeName,
  saving,
  planning,
  error,
  savedName,
  otherSaved,
  limit,
  limitTrip,
  onSave,
  onShowSaved,
  onUndo,
  children,
}: {
  defaultName: string;
  // The saved trip this result came from or was last saved as, if any: Save then updates it.
  activeName: string | null;
  saving: boolean;
  // A plan is on its way: what a save would store is about to change.
  planning: boolean;
  // Whole sentences.
  error: string | null;
  // The name it was just saved under, until the next change.
  savedName: string | null;
  // The trip before this one was still being saved when this one was opened, and now it is: its name.
  otherSaved?: string | null;
  // A free account's cap on saved trips was hit (HTTP 402): the note replaces the error line.
  limit?: ProLimit | null;
  // The trip that was refused: another one may be open by now.
  limitTrip?: string;
  onSave: (name: string) => void;
  onShowSaved: () => void;
  // Brings back what the last save replaced; absent when there is nothing to bring back.
  onUndo?: () => void;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  function begin() {
    setName(activeName ?? defaultName);
    setOpen(true);
  }
  return (
    <div data-save-trip className="rounded-lg border border-neutral-800 bg-neutral-950/40 px-3 py-2 text-sm">
      {open ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const n = name.trim();
            if (!n) return;
            onSave(n);
            setOpen(false);
          }}
        >
          <label className="sr-only" htmlFor="save-trip-name">
            Name this trip
          </label>
          <input
            id="save-trip-name"
            type="text"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            className="min-w-40 flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100"
          />
          <button
            type="submit"
            disabled={saving || planning || !name.trim()}
            className="rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            {activeName && activeName === name.trim() ? "Update" : "Save"}
          </button>
          <button type="button" onClick={() => setOpen(false)} className="text-xs text-neutral-400 hover:text-neutral-200">
            Cancel
          </button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={begin}
            disabled={saving || planning}
            className="rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 hover:border-neutral-500 disabled:opacity-50"
          >
            {saving ? "Saving…" : activeName ? "Update saved trip" : "Save trip"}
          </button>
          {savedName && !error && (
            <span role="status" className="text-xs text-emerald-300">
              Saved as &ldquo;{savedName}&rdquo;.{" "}
              <button type="button" onClick={onShowSaved} className="underline hover:text-emerald-200">
                See Saved trips
              </button>
              {onUndo && (
                <>
                  {" "}
                  <button type="button" onClick={onUndo} disabled={saving} className="ml-1 underline hover:text-emerald-200 disabled:opacity-50">
                    Undo
                  </button>
                </>
              )}
            </span>
          )}
          {otherSaved && !error && (
            <span role="status" className="text-xs text-neutral-400">
              &ldquo;{otherSaved}&rdquo; was saved.
            </span>
          )}
        </div>
      )}
      {limit && (
        <div className="mt-2">
          {limitTrip && <p className="mb-1 text-xs text-neutral-300">{`“${limitTrip}” wasn't saved.`}</p>}
          <ProLimitNotice limit={limit} feature="saved-trips" />
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          {error}
        </p>
      )}
      {children}
    </div>
  );
}
