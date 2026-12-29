import { useQuery } from "@tanstack/react-query";
import { ApiError, backend, type SavedTrip, type TripCostEstimate } from "../lib/api";
import { usePreferences } from "../lib/preferences";
import { isFullDetails, type TripCardParts } from "../lib/shareParts";
import { buildReceiptModel, RECEIPT_FILE, receiptCost, receiptSays } from "../lib/tripReceipt";
import { shareableTripName } from "../plan/tripSubtitle";
import { ReceiptSheet } from "./ReceiptSheet";
import { ShareChoices, useShareParts } from "./ShareChoices";

const costOf = (t: SavedTrip): TripCostEstimate | null => {
  const plan = t.plan as { costs?: TripCostEstimate[] } | undefined;
  return plan?.costs?.[0] ?? null;
};

// Share this trip as a receipt: an image made on the device from the server's receipt (areas only, rounded near the ends), shared, saved or
// copied. It makes no link and uploads nothing. The user picks what it shows, as on the road trip card.
export function TripReceiptSheet({ trip, vehicleModel, onClose }: { trip: SavedTrip; vehicleModel: string; onClose: () => void }) {
  const { distanceUnit } = usePreferences();
  const [parts, choose] = useShareParts("tripReceipt");
  const cost = costOf(trip);
  const name = shareableTripName(trip.name, trip.inputs);
  const { exact } = parts;
  // The switches this trip has something to show for.
  const has: TripCardParts = { name: !!name, places: true, map: true, exact: true, cost: !!receiptCost(cost) };
  // When it leaves is on the image in Full details only, and the server is asked for it only then.
  const full = isFullDetails(parts, has);

  // The route comes with every answer (its cut is drawn per request, so the answer is kept: the preview and every export match).
  const q = useQuery({
    queryKey: ["trip-receipt", trip.id, exact, full, distanceUnit],
    queryFn: () => backend.tripReceipt(trip.id, { sketch: true, metric: distanceUnit === "km", exact, departure: full, viewer_tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  });
  const model = q.data ? buildReceiptModel(q.data, { full, name, model: vehicleModel, unit: distanceUnit, parts, cost }) : null;
  // What is really on the image: the sentence under it must not promise or hide anything.
  const shown: TripCardParts = { ...parts, name: parts.name && has.name, map: !!model?.map, cost: parts.cost && has.cost };
  const error = q.error instanceof ApiError && q.error.status === 409 ? "A receipt isn't available for this trip yet (multi-day trips and trips with no route line)." : q.error instanceof ApiError && q.error.status === 422 ? "This trip is too short for a receipt." : q.isError ? "Couldn't make the receipt. Try again." : null;

  // The server refused for good (409, 422): the switches and the privacy text would lead nowhere, so only the reason and Close are shown.
  const refused = q.error instanceof ApiError && (q.error.status === 409 || q.error.status === 422);

  return (
    <ReceiptSheet model={model} says={receiptSays(shown, q.data && (full ? q.data : { totals: q.data.totals }))} file={RECEIPT_FILE} error={error} refused={refused} waiting={q.isPending} choicesFirst onClose={onClose}>
      <ShareChoices parts={parts} has={has} missing={q.data && parts.map && !shown.map ? "map" : ""} onChoose={choose} />
    </ReceiptSheet>
  );
}
