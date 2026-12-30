import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, backend, type Drive } from "../lib/api";
import { inDemo } from "../lib/demo";
import { buildDriveReceiptModel, driveReceiptFile, driveReceiptSays, legWays, type DrivePlaces } from "../lib/driveReceipt";
import { usePreferences } from "../lib/preferences";
import { isFullDetails, type TripCardParts } from "../lib/shareParts";
import { ReceiptSheet } from "./ReceiptSheet";
import { ShareChoices, useShareParts } from "./ShareChoices";

// Share one drive as a receipt. Private shows the day, distance, time, efficiency and charge levels; places, the map and the cost are switches.
// The time of day is there only when the user chose Full details. The server is asked for names only with Places on, and never for a merged
// round trip: its id is the first leg's, so the names would be that leg's ends.
export function DriveReceiptSheet({ drive, onClose }: { drive: Drive; onClose: () => void }) {
  const { distanceUnit } = usePreferences();
  const [parts, choose] = useShareParts("driveReceipt");
  const sample = inDemo();
  const vehicles = useQuery({ queryKey: ["vehicles", "owned"], queryFn: () => backend.listOwnedVehicles(), staleTime: 5 * 60_000, enabled: !sample });
  const vehicleModel = vehicles.data?.vehicles?.find((v) => v.rivian_vehicle_id === drive.VehicleID)?.model ?? "";
  // The optional map and names: the server's trimmed route, fetched when the sheet opens, and again with names once Places is on. A drive with
  // no usable route (no_route, too_short, outside the free window) or a failed fetch simply has neither switch. Kept with the drive it belongs
  // to: the sheet is reused as the page moves between drives.
  // A merged round trip is mapped leg by leg, so the line covers the miles the receipt states. A leg with no route to share is left off; a leg
  // that couldn't be loaded leaves the whole map off.
  const [loaded, setLoaded] = useState<{ id: string; segments: string[] | null; ways?: ("out" | "back")[]; asked: boolean; failed: boolean; places: DrivePlaces | null } | null>(null);
  const oneLeg = (drive.round_trip_legs ?? 1) <= 1;
  const legs = oneLeg ? undefined : drive.round_trip_leg_list;
  const id = legs ? legs.map((l) => l.ID).join() : drive.ID;
  const askPlaces = parts.places && oneLeg;
  useEffect(() => {
    if (sample) return;
    const ac = new AbortController();
    const route = async () => {
      if (!legs) {
        const p = await backend.drivePostcard(drive.ID, askPlaces, ac.signal);
        const places = askPlaces && p.start.label && p.end.label ? { start: p.start.label, end: p.end.label } : null;
        return { segments: p.route.segments, ways: undefined, places };
      }
      const each = legWays(drive, legs);
      const got = await Promise.all(
        legs.map((l) =>
          backend.drivePostcard(l.ID, false, ac.signal).then(
            (p) => p.route.segments,
            (e: unknown) => {
              if (e instanceof ApiError && (e.status === 404 || e.status === 409)) return [];
              throw e;
            },
          ),
        ),
      );
      return { segments: got.flat(), ways: got.flatMap((segs, i) => segs.map(() => each[i])), places: null };
    };
    route()
      .then((r) => setLoaded({ id, segments: r.segments.length > 0 ? r.segments : null, ways: r.ways, asked: askPlaces, failed: false, places: r.places }))
      .catch(() => {
        // A route already in hand stays: a failed request for names doesn't take the map away.
        if (!ac.signal.aborted) setLoaded((l) => ({ id, segments: l?.id === id ? l.segments : null, ways: l?.id === id ? l.ways : undefined, asked: askPlaces, failed: true, places: null }));
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `id` names the drive and its legs
  }, [sample, id, askPlaces]);
  const mine = loaded?.id === id ? loaded : null;
  const answered = sample || (!!mine && (!askPlaces || mine.asked));
  const segments = mine?.segments ?? null;
  const has: TripCardParts = { name: false, places: !!segments && oneLeg, map: !!segments, exact: false, cost: (drive.estimated_cost ?? 0) > 0 };
  // `exact` is on only after the Full details button (a drive has no switch for it), so switches alone never add the time of day.
  const full = isFullDetails(parts, { ...has, exact: true });
  const model = buildDriveReceiptModel(drive, { model: vehicleModel, unit: distanceUnit, parts, segments, ways: mine?.ways, places: mine?.places, full, sample });
  const missing = !answered ? "" : [askPlaces && !mine?.places && "places", parts.map && !segments && "map"].filter(Boolean).join(" or ");

  return (
    <ReceiptSheet model={model} says={(named) => driveReceiptSays(model, named)} file={driveReceiptFile(drive.StartedAt)} waiting={(parts.map || askPlaces) && !answered} choicesFirst heading="Share this drive" onClose={onClose}>
      <ShareChoices parts={parts} has={has} missing={missing} failed={!!mine?.failed} what="drive" onChoose={choose} />
    </ReceiptSheet>
  );
}
