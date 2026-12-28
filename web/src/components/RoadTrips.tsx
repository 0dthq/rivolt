import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useDesignPreview } from "../lib/config";
import { inDemo } from "../lib/demo";
import { usePreferences } from "../lib/preferences";
import { costView, fetchRoadTrips, NEW_TRIP_PATH, roadTripsCut, tripDates, tripDistance, wholeTripPath, type RoadTrip } from "../lib/wholeTrip";
import { Card } from "./ui";

const FIRST = 3;

// The period's road trips above the Activity feed, each opening its whole-trip page (design key whole_trip). Nothing when there are none, and
// nothing when they can't be read: the feed below has the same drives.
export function RoadTrips({ start, end }: { start: Date | null; end: Date | null }) {
  const own = useDesignPreview("own_trips") && !inDemo(); // the demo is read only
  const on = useDesignPreview("whole_trip");
  const [all, setAll] = useState(false);
  const { distanceUnit } = usePreferences();
  // Keyed by the minute: a period that ends "now" must not ask again on every render.
  const key = (d: Date | null) => (d ? Math.floor(d.getTime() / 60_000) : null);
  const q = useQuery({ queryKey: ["ledger", "trips", key(start), key(end)], queryFn: () => fetchRoadTrips(start, end), enabled: on, staleTime: 5 * 60_000, retry: 1 });
  const trips = q.data?.trips ?? [];
  if (!on || !q.data || (trips.length === 0 && !own)) return null;
  const currency = q.data.currency;
  const add = own ? <Link to={NEW_TRIP_PATH} className="text-sm text-emerald-400 hover:text-emerald-300">New road trip</Link> : undefined;
  if (trips.length === 0) {
    return (
      <Card title="Road trips" actions={add}>
        <p className="text-sm text-neutral-400" data-testid="road-trips-none">None in this period. A road trip appears by itself after a longer drive with a fast charge, or you can make your own from any drives and charges.</p>
      </Card>
    );
  }
  return (
    <Card title="Road trips" actions={add}>
      {roadTripsCut(start, end) && <p className="mb-2 text-xs text-neutral-500">From the last 12 months{end ? " of this period" : ""}.</p>}
      <ul className="divide-y divide-neutral-800" data-testid="road-trips">
        {(all ? trips : trips.slice(0, FIRST)).map((t) => (
          <li key={t.trip_id} className="py-2 first:pt-0 last:pb-0"><TripRow t={t} currency={currency} unit={distanceUnit} /></li>
        ))}
      </ul>
      {trips.length > FIRST && (
        <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} className="mt-3 text-xs text-neutral-400 hover:text-neutral-200">
          {all ? "Show fewer" : `Show ${trips.length - FIRST} more`}
        </button>
      )}
    </Card>
  );
}

function TripRow({ t, currency, unit }: { t: RoadTrip; currency: string; unit: "mi" | "km" }) {
  const cost = costView(t.cost, t.cost * (t.estimated_share ?? 0), t.unpriced_sessions, currency);
  return (
    <Link to={wholeTripPath(t.trip_id)} className="flex items-baseline justify-between gap-3 hover:text-neutral-100">
      <span className="min-w-0">
        <span className="block text-sm text-neutral-100 [overflow-wrap:anywhere]">{t.name || tripDates(t.started_at, t.ended_at)}</span>
        <span className="block text-xs text-neutral-500">
          {t.name && `${tripDates(t.started_at, t.ended_at)} · `}
          {tripDistance(t.miles, unit)} · {t.fast_sessions} fast {t.fast_sessions === 1 ? "charge" : "charges"}
          {t.unpriced_sessions > 0 && ` · ${t.unpriced_sessions} with no price`}
          {cost.estimated && t.cost > 0 && ` · ${cost.notes[0]}`}
        </span>
      </span>
      {/* The list doesn't say whether a zero is free or priced in another currency: the trip's page does. */}
      {t.cost > 0 && <span className={`shrink-0 text-sm tabular-nums text-neutral-200 ${cost.estimated ? "underline decoration-dotted underline-offset-4" : ""}`}>{cost.text}</span>}
    </Link>
  );
}
