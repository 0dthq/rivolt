import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, backend, type SavedTrip, type TripCostEstimate } from "../lib/api";
import { usePreferences } from "../lib/preferences";
import { buildReceiptModel, RECEIPT_FILE, RECEIPT_SAYS, RECEIPT_SKETCH_SAYS } from "../lib/tripReceipt";
import { ReceiptSheet } from "./ReceiptSheet";

const costOf = (t: SavedTrip): TripCostEstimate | null => {
  const plan = t.plan as { costs?: TripCostEstimate[] } | undefined;
  return plan?.costs?.[0] ?? null;
};

// Share this trip as a receipt: an image made on the device from the server's receipt (areas only, rounded near the ends), shared, saved or
// copied. It makes no link and uploads nothing. The route sketch and the cost are off on every open and never remembered.
export function TripReceiptSheet({ trip, vehicleModel, onClose }: { trip: SavedTrip; vehicleModel: string; onClose: () => void }) {
  const { distanceUnit } = usePreferences();
  const [sketch, setSketch] = useState(false);
  const [cost, setCost] = useState(false);

  // The base receipt, and once the sketch is asked for, the one with segments (the cut is drawn per request, so it is kept: the preview and every export match).
  const q = useQuery({
    queryKey: ["trip-receipt", trip.id, sketch, distanceUnit],
    queryFn: () => backend.tripReceipt(trip.id, { sketch, metric: distanceUnit === "km" }),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  });
  const model = q.data ? buildReceiptModel(q.data, { model: vehicleModel, unit: distanceUnit, includeSketch: sketch, includeCost: cost, cost: costOf(trip) }) : null;
  const hasCost = !!costOf(trip);
  const error = q.error instanceof ApiError && q.error.status === 409 ? "A receipt isn't available for this trip yet (multi-day trips and trips with no route line)." : q.error instanceof ApiError && q.error.status === 422 ? "This trip is too short for a receipt." : q.isError ? "Couldn't make the receipt. Try again." : null;

  // The server refused for good (409, 422): the switches and the privacy text would lead nowhere, so only the reason and Close are shown.
  const refused = q.error instanceof ApiError && (q.error.status === 409 || q.error.status === 422);

  return (
    <ReceiptSheet model={model} says={RECEIPT_SAYS} file={RECEIPT_FILE} error={error} refused={refused} onClose={onClose}>
      <label className="flex min-h-11 items-start gap-3 text-sm text-neutral-200">
        <input type="checkbox" className="mt-1 size-5 accent-emerald-500" checked={sketch} onChange={(e) => setSketch(e.target.checked)} data-testid="trip-receipt-sketch" />
        <span>
          Include route sketch
          <span className="block text-xs text-neutral-400">{RECEIPT_SKETCH_SAYS}</span>
        </span>
      </label>
      {hasCost && (
        <label className="flex min-h-11 items-start gap-3 text-sm text-neutral-200">
          <input type="checkbox" className="mt-1 size-5 accent-emerald-500" checked={cost} onChange={(e) => setCost(e.target.checked)} data-testid="trip-receipt-cost" />
          <span>
            Include charging cost
            <span className="block text-xs text-neutral-400">Adds the estimated charging cost of the trip.</span>
          </span>
        </label>
      )}
    </ReceiptSheet>
  );
}
