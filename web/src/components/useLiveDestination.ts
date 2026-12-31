import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend } from "../lib/api";
import type { LiveDestination } from "../lib/liveDestination";

// The destination (design_preview "live_destination") is asked for on the live cadence, only while this drive is on screen and the tab is
// visible (React Query pauses an interval in a hidden tab); the server allows 30 a minute.
export const LIVE_DESTINATION_REFRESH_MS = 5_000;

// Account and vehicle pairs whose destination answered 404 (the feature is off for the account): not asked again this session, wherever it
// is used. The user is part of the key, so another sign-in in the same tab asks again.
const destinationOff = new Set<string>();

// The trip the truck is navigating, or null. 204 (no trip) clears it; the first 404 means the feature is off for this account, and the
// asking stops. Nothing is kept once it is off screen (gcTime 0) and the answer is never logged.
export function useLiveDestination(vehicleId: string): LiveDestination | null {
  const offKey = `${useQueryClient().getQueryData<{ user_id?: string } | null>(["auth", "me"])?.user_id ?? ""}:${vehicleId}`;
  const [failed, setFailed] = useState(0);
  const q = useQuery<LiveDestination | null | "off">({
    queryKey: ["live-destination", vehicleId],
    enabled: !destinationOff.has(offKey),
    queryFn: () =>
      backend.liveDestination(vehicleId).then(
        (r) => { setFailed(0); if (r === "off") destinationOff.add(offKey); return r; },
        (e) => { setFailed((n) => n + 1); throw e; },
      ),
    refetchInterval: (query) => (query.state.data === "off" ? false : LIVE_DESTINATION_REFRESH_MS),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  });
  // A failed read (503) keeps the last answer on screen, but not for long: after three in a row the trip is dropped until a read lands.
  return q.data && q.data !== "off" && failed < 3 ? q.data : null;
}
