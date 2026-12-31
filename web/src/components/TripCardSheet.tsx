import { useQuery } from "@tanstack/react-query";
import { usePreferences } from "../lib/preferences";
import { fetchTripCard, type CostView, type WholeTrip } from "../lib/wholeTrip";
import { FULL_CARD, type TripCardParts } from "../lib/shareParts";
import { buildTripCard, TRIP_CARD_FILE, tripCardSays } from "../lib/wholeTripCard";
import { ReceiptSheet } from "./ReceiptSheet";
import { ShareChoices, useShareParts } from "./ShareChoices";

// Share a whole trip: the receipt sheet with the road-trip card. The user picks Private or Full details, or any mix of the parts; the last choice is
// kept on this device only.
export function TripCardSheet({ trip, vehicleModel, cost: figure, onClose }: { trip: WholeTrip; vehicleModel: string; cost: CostView; onClose: () => void }) {
  const { distanceUnit } = usePreferences();
  const [parts, choose] = useShareParts("tripCard");
  // The switches this trip has something to show for.
  const has: TripCardParts = { ...FULL_CARD, name: !!trip.trip.name, cost: trip.trip.cost > 0 && !!figure.text };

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
  return (
    <ReceiptSheet model={model} says={(named) => tripCardSays(shown, named)} file={TRIP_CARD_FILE} waiting={wanted && q.isPending} choicesFirst onClose={onClose}>
      <ShareChoices parts={parts} has={has} missing={wanted && !q.isPending ? missing : ""} failed={q.isError} onChoose={choose} />
    </ReceiptSheet>
  );
}
