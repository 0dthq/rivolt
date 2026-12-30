import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useDesignPreview } from "../lib/config";
import { inDemo } from "../lib/demo";
import { usePreferences } from "../lib/preferences";
import { costView, fetchRoadTrips, NEW_TRIP_PATH, roadTripsCut, tripDates, tripDistance, wholeTripPath, type RoadTrip } from "../lib/wholeTrip";
import { Card, ErrorBox, Spinner } from "./ui";

const NONE: RoadTrip[] = [];
// The dot stays with what follows it (a no-break space), so no line ends with one.
const DOT = " ·\u00a0";

/** The trips of a period (design key whole_trip), newest first; empty until they are read, and where they are off. */
export function useRoadTrips(start: Date | null, end: Date | null, wanted: boolean) {
  const on = useDesignPreview("whole_trip");
  // Keyed by the minute: a period that ends "now" must not ask again on every render.
  const key = (d: Date | null) => (d ? Math.floor(d.getTime() / 60_000) : null);
  const q = useQuery({ queryKey: ["ledger", "trips", key(start), key(end)], queryFn: () => fetchRoadTrips(start, end), enabled: on && wanted, staleTime: 5 * 60_000, retry: 1 });
  return { trips: q.data?.trips ?? NONE, currency: q.data?.currency ?? "", loaded: !!q.data, failed: q.isError, again: () => void q.refetch(), cut: roadTripsCut(start, end), endless: !end };
}

/** Activity's Trips choice: every trip of the period, and the way to make one. when: "in December 2026". */
export function RoadTripsTab({ list, when }: { list: ReturnType<typeof useRoadTrips>; when: string }) {
  const own = useDesignPreview("own_trips") && !inDemo(); // the demo is read only
  const add = own && (
    <Link to={NEW_TRIP_PATH} className="inline-block rounded-lg border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:border-neutral-600 hover:text-neutral-50">New trip</Link>
  );
  if (!list.loaded) {
    if (!list.failed) return <Spinner />;
    return (
      <div className="space-y-3">
        <ErrorBox title="Couldn't load your trips" />
        <button type="button" onClick={list.again} className="rounded-lg border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:border-neutral-600">Try again</button>
      </div>
    );
  }
  const note = list.cut && <p className="text-xs text-neutral-500">From the last 12 months{list.endless ? "" : " of this period"}.</p>;
  if (list.trips.length === 0) {
    return (
      <Card>
        <div className="space-y-3" data-testid="road-trips-none">
          <p className="text-sm text-neutral-200">No trips {when}.</p>
          <p className="text-sm text-neutral-400">A trip appears by itself after a longer drive with a fast charge{own ? ", or you can make your own from any drives and charges" : ""}.</p>
          {note}
          {add}
        </div>
      </Card>
    );
  }
  return (
    <div className="space-y-3">
      {(note || add) && <div className="flex items-center justify-between gap-3">{note || <span />}{add}</div>}
      <ul className="space-y-2" data-testid="road-trips">
        {list.trips.map((t) => <li key={t.trip_id}><RoadTripLine t={t} currency={list.currency} fromList /></li>)}
      </ul>
    </div>
  );
}

/** One trip, opening its page: in the Activity feed on the day it ended, and in the Trips list (fromList), where its page leads back to. */
export function RoadTripLine({ t, currency, fromList }: { t: RoadTrip; currency: string; fromList?: boolean }) {
  const { distanceUnit } = usePreferences();
  const cost = costView(t.cost, t.cost * (t.estimated_share ?? 0), t.unpriced_sessions, currency);
  return (
    <Link to={wholeTripPath(t.trip_id)} state={fromList ? { roadTrips: true } : undefined} data-road-trip className="flex items-center gap-3 rounded-xl border border-neutral-800 bg-neutral-900/50 p-3 hover:border-neutral-700">
      {/* In the feed as wide as a drive's route picture, so the words line up. */}
      <span className={`flex shrink-0 justify-center text-emerald-400 ${fromList ? "w-8" : "w-16"}`}>
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M8 4 4 20M16 4l4 16M12 5v2.5M12 11v2.5M12 17v2.5" />
        </svg>
        <span className="sr-only">Trip</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 text-sm text-neutral-100 [overflow-wrap:anywhere]">{t.name || tripDates(t.started_at, t.ended_at)}</span>
          {/* The list doesn't say whether a zero is free or priced in another currency: the trip's page does. */}
          {t.cost > 0 && <span className={`shrink-0 text-sm tabular-nums text-neutral-200 ${cost.estimated ? "underline decoration-dotted underline-offset-4" : ""}`}>{cost.text}</span>}
        </span>
        <span className="mt-1 block text-xs text-neutral-500">
          {t.name && `${tripDates(t.started_at, t.ended_at)}${DOT}`}
          {tripDistance(t.miles, distanceUnit)}{DOT}{t.fast_sessions} fast {t.fast_sessions === 1 ? "charge" : "charges"}
          {t.unpriced_sessions > 0 && `${DOT}${t.unpriced_sessions} with no price`}
        </span>
        {cost.estimated && t.cost > 0 && <span className="mt-0.5 block text-xs text-neutral-500" data-estimate>{cost.notes[0]}</span>}
      </span>
    </Link>
  );
}
