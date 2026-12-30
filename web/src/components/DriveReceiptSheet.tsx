import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { backend, type Drive } from "../lib/api";
import { inDemo } from "../lib/demo";
import { buildDriveReceiptModel, driveReceiptFile, driveReceiptSays, type DrivePlaces } from "../lib/driveReceipt";
import { usePreferences } from "../lib/preferences";
import { isFullDetails, type TripCardParts } from "../lib/shareParts";
import { ReceiptSheet } from "./ReceiptSheet";
import { ShareChoices, useShareParts } from "./ShareChoices";

// Share one drive as a receipt. Private shows the day, distance, time, efficiency and charge levels; places, the map and the cost are switches.
// Full details adds the time of day. The server is asked for names only with Places on.
export function DriveReceiptSheet({ drive, onClose }: { drive: Drive; onClose: () => void }) {
  const { distanceUnit } = usePreferences();
  const [parts, choose] = useShareParts("driveReceipt");
  const sample = inDemo();
  const vehicles = useQuery({ queryKey: ["vehicles", "owned"], queryFn: () => backend.listOwnedVehicles(), staleTime: 5 * 60_000, enabled: !sample });
  const vehicleModel = vehicles.data?.vehicles?.find((v) => v.rivian_vehicle_id === drive.VehicleID)?.model ?? "";
  // The optional map and names: the server's trimmed route, fetched when the sheet opens, and again with names once Places is on. A drive with
  // no usable route (no_route, too_short, outside the free window) or a failed fetch simply has neither switch. Kept with the drive it belongs
  // to: the sheet is reused as the page moves between drives.
  const [loaded, setLoaded] = useState<{ id: string; segments: string[] | null; asked: boolean; places: DrivePlaces | null } | null>(null);
  const askPlaces = parts.places;
  useEffect(() => {
    if (sample) return;
    const ac = new AbortController();
    backend
      .drivePostcard(drive.ID, askPlaces, ac.signal)
      .then((p) => {
        const places = askPlaces && p.start.label && p.end.label ? { start: p.start.label, end: p.end.label } : null;
        setLoaded({ id: drive.ID, segments: p.route.segments.length > 0 ? p.route.segments : null, asked: askPlaces, places });
      })
      .catch(() => {
        if (!ac.signal.aborted) setLoaded({ id: drive.ID, segments: null, asked: askPlaces, places: null });
      });
    return () => ac.abort();
  }, [sample, drive.ID, askPlaces]);
  const mine = loaded?.id === drive.ID ? loaded : null;
  const answered = sample || (!!mine && (!askPlaces || mine.asked));
  const segments = mine?.segments ?? null;
  const has: TripCardParts = { name: false, places: !!segments, map: !!segments, exact: false, cost: (drive.estimated_cost ?? 0) > 0 };
  // Full details is every part this drive has; a drive with none has no difference between it and Private, and stays without the time.
  const full = isFullDetails(parts, has) && (Object.keys(has) as (keyof TripCardParts)[]).some((k) => has[k] && parts[k]);
  const model = buildDriveReceiptModel(drive, { model: vehicleModel, unit: distanceUnit, parts, segments, places: mine?.places, full, sample });
  const missing = !answered ? "" : [askPlaces && !mine?.places && "places", parts.map && !segments && "map"].filter(Boolean).join(" or ");

  return (
    <ReceiptSheet model={model} says={(named) => driveReceiptSays(model, named)} file={driveReceiptFile(drive.StartedAt)} waiting={(parts.map || askPlaces) && !answered} choicesFirst heading="Share this drive" onClose={onClose}>
      <ShareChoices parts={parts} has={has} missing={missing} what="drive" onChoose={choose} />
    </ReceiptSheet>
  );
}
