import { useQueries, useQueryClient } from "@tanstack/react-query";
import { backend } from "../lib/api";
import { inDemo } from "../lib/demo";

type Place = { lat: number; lon: number };
const keyOf = (p: Place) => `${p.lat},${p.lon}`;
/** The query key a place's zone is kept under. */
export const zoneKey = (p: Place) => ["tripZone", keyOf(p)];

/**
 * The IANA zone at each place, asked once per place and kept; undefined while it is not known. The form only says whose clock a time is on with
 * it: the server reads the times on its own. The demo answers no such question, and its sample plans need none.
 */
export function useZones(places: Place[]): (p: Place | null | undefined) => string | undefined {
  const unique = [...new Map(places.map((p) => [keyOf(p), p])).values()];
  const qc = useQueryClient();
  const answers = useQueries({
    queries: unique.map((p) => ({
      queryKey: zoneKey(p),
      queryFn: () => backend.tripZones([{ lat: p.lat, lon: p.lon }]).then((r) => r.zones[0] ?? ""),
      enabled: !inDemo(),
      staleTime: Infinity,
      gcTime: Infinity, // a place's zone does not change, and a plan can need it long after its start left the form
      retry: false,
    })),
  });
  const zones = new Map(unique.map((p, i) => [keyOf(p), answers[i].data || undefined]));
  // A place that has left the form (a plan on screen can still start there) keeps the zone learned for it.
  return (p) => (p ? zones.get(keyOf(p)) ?? (qc.getQueryData<string>(zoneKey(p)) || undefined) : undefined);
}
