import { useState } from "react";
import { usePreferences } from "../lib/preferences";
import type { CostView, WholeTrip } from "../lib/wholeTrip";
import { buildTripCard, TRIP_CARD_FILE, TRIP_CARD_SAYS } from "../lib/wholeTripCard";
import { ReceiptSheet } from "./ReceiptSheet";

// Share a whole trip: the receipt sheet with the road-trip card. The cost is off on every open and never remembered, as on the trip receipt.
export function TripCardSheet({ trip, vehicleModel, cost: figure, onClose }: { trip: WholeTrip; vehicleModel: string; cost: CostView; onClose: () => void }) {
  const { distanceUnit } = usePreferences();
  const [cost, setCost] = useState(false);
  const model = buildTripCard(trip, { model: vehicleModel, unit: distanceUnit, includeCost: cost, cost: figure });
  return (
    <ReceiptSheet model={model} says={TRIP_CARD_SAYS} file={TRIP_CARD_FILE} onClose={onClose}>
      {trip.trip.cost > 0 && figure.text && (
        <label className="flex min-h-11 items-center gap-3 text-sm text-neutral-200">
          <input type="checkbox" className="size-5 accent-emerald-500" checked={cost} onChange={(e) => setCost(e.target.checked)} data-testid="trip-card-cost" />
          Include charging cost
        </label>
      )}
    </ReceiptSheet>
  );
}
