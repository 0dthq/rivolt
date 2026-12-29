import type { SavedTrip, SavedTripVersion } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { changedTrip } from "./plannerHelpers";
import { tripSubtitle } from "./tripSubtitle";

const BUTTON = "min-h-11 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-xs text-neutral-100 hover:border-neutral-500 disabled:opacity-50 sm:min-h-0";

// What the open saved trip held before it was changed, folded away. Bringing one back keeps the trip as it is now as an earlier version.
export function EarlierVersions({ versions, name, busy, onBringBack }: { versions: SavedTripVersion[]; name: string; busy: boolean; onBringBack: (id: string) => void }) {
  if (versions.length === 0) return null;
  return (
    <details data-earlier-versions className="mt-2 text-xs">
      <summary className="cursor-pointer py-1 text-neutral-400 hover:text-neutral-200">Earlier versions ({versions.length})</summary>
      <ul className="mt-1 space-y-2">
        {versions.map((v) => (
          <li key={v.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 text-neutral-400">
              <span className="block text-neutral-200">
                {v.name !== name && <>&ldquo;{v.name}&rdquo; · </>}
                {tripSubtitle(v.inputs)}
              </span>
              Saved {formatDateTime(v.saved_at)}
            </span>
            <button type="button" disabled={busy} onClick={() => onBringBack(v.id)} aria-label={`Bring back the version saved ${formatDateTime(v.saved_at)}`} className={`shrink-0 ${BUTTON}`}>
              Bring back
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

// An update was refused: the trip was changed elsewhere since this page opened it. Nothing was stored, and the page still has its own trip.
export function ChangedNote({ error, busy, onOpen, onSaveNew }: { error: unknown; busy: boolean; onOpen: (t: SavedTrip) => void; onSaveNew: () => void }) {
  const trip = changedTrip(error);
  if (!trip) return null;
  return (
    <div role="alert" data-trip-changed className="mt-2 text-xs text-amber-200">
      <p>&ldquo;{trip.name}&rdquo; was changed on another page or device since you opened it, so your changes weren&apos;t saved.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => onOpen(trip)} className={BUTTON}>
          Open the saved version
        </button>
        <button type="button" disabled={busy} onClick={onSaveNew} className={BUTTON}>
          Save as a new trip
        </button>
      </div>
    </div>
  );
}

// How an Undo or a "Bring back" went.
export function RestoreNote({ done, error, onOpen }: { done: SavedTrip | null; error: unknown; onOpen: (t: SavedTrip) => void }) {
  const trip = changedTrip(error);
  if (trip)
    return (
      <div role="alert" className="mt-2 text-xs text-amber-200">
        <p>&ldquo;{trip.name}&rdquo; was changed on another page or device since you opened it, so nothing was brought back.</p>
        <button type="button" onClick={() => onOpen(trip)} className={`mt-2 ${BUTTON}`}>
          Open the saved version
        </button>
      </div>
    );
  if (error)
    return (
      <p role="alert" className="mt-2 text-xs text-red-400">
        Couldn&apos;t bring the earlier version back: {(error as Error).message}
      </p>
    );
  if (!done) return null;
  return (
    <p role="status" className="mt-2 text-xs text-emerald-300">
      The earlier version of &ldquo;{done.name}&rdquo; is back.
    </p>
  );
}
