import { lazy, type ComponentProps } from "react";
import { ErrorBoundary } from "../components/ui";
import { loadTripMap } from "./loadTripMap";
import { DRAFT_EVENT } from "./plannerDraft";

// Lazy-load TripRouteMap so the MapLibre chunk (several hundred KB) only ships when the user actually opens a plan with a rendered map.
const TripRouteMap = lazy(() => loadTripMap().then((m) => ({ default: m.TripRouteMap })));

// A reload by hand does not pass through asset-guard, so the planner is told to keep its form here too.
const reload = () => {
  window.dispatchEvent(new Event(DRAFT_EVENT));
  window.location.reload();
};

// A map that does not load takes its own box only: without this the whole planner went, and with it the form asset-guard asks it to keep.
export function PlanRouteMap({ box, ...props }: ComponentProps<typeof TripRouteMap> & { box: string }) {
  return (
    <ErrorBoundary
      resetKey={props.route}
      fallback={() => (
        <div role="alert" className={`${box} flex flex-col items-center justify-center gap-2 rounded-lg border border-neutral-800 bg-neutral-900/50 p-4 text-center text-sm text-neutral-400`}>
          <p>The map didn&apos;t load.</p>
          <button type="button" onClick={reload} className="rounded-md border border-neutral-700 px-3 py-1.5 text-neutral-200 hover:bg-neutral-800">
            Reload the page
          </button>
        </div>
      )}
    >
      <TripRouteMap {...props} />
    </ErrorBoundary>
  );
}
