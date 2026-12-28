import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthUser } from "../lib/api";
import { usePreferences } from "../lib/preferences";
import { fetchTripCard, type CostView, type WholeTrip } from "../lib/wholeTrip";
import { buildTripCard, FULL_CARD, PRIVATE_CARD, rememberedParts, rememberParts, TRIP_CARD_FILE, tripCardSays, type TripCardParts } from "../lib/wholeTripCard";
import { ReceiptSheet } from "./ReceiptSheet";

const LABEL: Record<keyof TripCardParts, string> = {
  name: "Trip name",
  places: "Places: towns and chargers",
  map: "Route map",
  exact: "Exact distances and times",
  cost: "Charging cost",
};

// Share a whole trip: the receipt sheet with the road-trip card. The user picks Private or Full details, or any mix of the parts; the last choice is
// kept on this device only.
export function TripCardSheet({ trip, vehicleModel, cost: figure, onClose }: { trip: WholeTrip; vehicleModel: string; cost: CostView; onClose: () => void }) {
  const { distanceUnit } = usePreferences();
  const userID = useQueryClient().getQueryData<AuthUser | null>(["auth", "me"])?.user_id;
  const [parts, setParts] = useState(() => rememberedParts(userID));
  const choose = (p: TripCardParts) => {
    setParts(p);
    rememberParts(userID, p);
  };
  // The switches this trip has something to show for.
  const has: TripCardParts = { ...FULL_CARD, name: !!trip.trip.name, cost: trip.trip.cost > 0 && !!figure.text };
  const keys = (Object.keys(LABEL) as (keyof TripCardParts)[]).filter((k) => has[k]);

  const wanted = parts.places || parts.map;
  const q = useQuery({ queryKey: ["ledger", "trip", trip.trip.trip_id, "card", trip.trip.ended_at], queryFn: () => fetchTripCard(trip.trip.trip_id), enabled: wanted, staleTime: Infinity, gcTime: 0, retry: 1 });
  const extras = wanted ? q.data : undefined;
  // What is really on the image: the sentence under it must not promise or hide anything.
  const shown: TripCardParts = {
    name: parts.name && has.name,
    places: parts.places && !!extras && !!(extras.start || extras.end || extras.stops.length),
    map: parts.map && !!extras?.segments.length,
    exact: parts.exact,
    cost: parts.cost && has.cost,
  };
  const missing = [parts.places && !shown.places && "places", parts.map && !shown.map && "map"].filter(Boolean).join(" and ");
  const model = buildTripCard(trip, { model: vehicleModel, unit: distanceUnit, parts: shown, extras, cost: figure });
  // Private means nothing is on, a part this trip has no switch for included: it would show on the next trip that has one.
  const isPrivate = Object.values(parts).every((on) => !on), isFull = keys.every((k) => parts[k]);
  const turn = (k: keyof TripCardParts, on: boolean) => choose({ ...parts, name: parts.name && has.name, cost: parts.cost && has.cost, [k]: on });
  return (
    <ReceiptSheet model={model} says={tripCardSays(shown)} file={TRIP_CARD_FILE} waiting={wanted && q.isPending} choicesFirst onClose={onClose}>
      <div role="group" aria-label="What the image shows" className="grid grid-cols-2 gap-2">
        {([["Private", PRIVATE_CARD, isPrivate], ["Full details", FULL_CARD, isFull]] as const).map(([label, p, on]) => (
          <button
            key={label}
            type="button"
            aria-pressed={on}
            onClick={() => choose(p)}
            className={`min-h-11 rounded-lg border px-4 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 ${on ? "border-emerald-500 font-semibold text-neutral-50" : "border-neutral-700 text-neutral-300 hover:border-neutral-500"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div>
        {keys.map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-3 text-sm text-neutral-200">
            <input type="checkbox" className="size-5 accent-emerald-500" checked={parts[k]} onChange={(e) => turn(k, e.target.checked)} data-testid={`trip-card-${k}`} />
            {LABEL[k]}
          </label>
        ))}
      </div>
      {wanted && !q.isPending && missing && (
        <p role="status" className="text-xs text-amber-300" data-testid="trip-card-missing">
          {q.isError ? `The ${missing} couldn't be loaded, so the image leaves ${missing === "map" ? "it" : "them"} out.` : `This trip has no ${missing} that can be shared, so the image leaves ${missing === "map" ? "it" : "them"} out.`}
        </p>
      )}
    </ReceiptSheet>
  );
}
