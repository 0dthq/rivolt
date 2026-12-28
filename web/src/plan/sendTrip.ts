import type { SendTripBody, SendTripOutcome, SendTripStop, TripRoute } from "../lib/api";
import { ApiError } from "../lib/api";
import { haversineMeters } from "./plannerHelpers";
import { shortPlace } from "./tripSubtitle";
import { isChargingWaypoint } from "./waypoints";

// A stop of the trip. planned: a charging stop Rivolt's plan picked, which the person can leave to the truck.
export type TripStop = SendTripStop & { planned?: true };

export type TripToSend = Omit<SendTripBody, "send_id" | "stops"> & { stops: TripStop[] };

type Place = { lat: number; lon: number; label: string };

// What a plan on screen was made from, kept because the form may be edited after it.
export type PlannedTrip = {
  places: Place[];
  target: string;
  avoidAdapter: boolean;
  prefs?: SendTripBody["route_preferences"];
};

// As far as the server looks for a via around a planned stop (rivian.ViaMatchM).
const MATCH_M = 250;

const nearest = (w: { Latitude: number; Longitude: number }, places: Place[]): Place | undefined => {
  let best: Place | undefined;
  let bestM = MATCH_M;
  for (const p of places) {
    const m = haversineMeters({ lat: w.Latitude, lon: w.Longitude }, p);
    if (m <= bestM) [best, bestM] = [p, m];
  }
  return best;
};

// tripStops is what goes to the truck for a planned route: its start, every stop on the way in driving order, its end. Rivian's send has no kind
// of stop, so a planned charger goes as the app sends one a person added: a place with Rivian's id of the charger.
export function tripStops(route: Pick<TripRoute, "Waypoints">, places: Place[], from: string, to: string): TripStop[] {
  const last = route.Waypoints.length - 1;
  return route.Waypoints.map((w, i) => {
    const charger = i > 0 && i < last && isChargingWaypoint(w);
    const place = w.Source === "planner" ? undefined : nearest(w, places);
    const planned = charger && (w.Source ? w.Source === "planner" : !place);
    const label = place?.label || (i === 0 ? from : i === last ? to : "") || w.Name || "Stop";
    const name = charger ? label : shortPlace(label) || label;
    return {
      name,
      ...(!charger && label.includes(",") ? { address: label } : {}),
      ...(charger && w.EntityID ? { place_id: w.EntityID } : {}),
      ...(planned ? { planned } : {}),
      lat: place?.lat ?? w.Latitude,
      lon: place?.lon ?? w.Longitude,
    };
  });
}

// tripToSend is null when there is no trip to send.
export function tripToSend(stops: TripStop[], planned: PlannedTrip): TripToSend | null {
  if (stops.length < 2) return null;
  const target = planned.target.trim() === "" ? NaN : Math.round(Number(planned.target));
  return {
    stops,
    ...(target >= 0 && target <= 100 ? { arrival_percent: target } : {}),
    avoid_adapter_required: planned.avoidAdapter,
    ...(planned.prefs ? { route_preferences: planned.prefs } : {}),
  };
}

// sendTripBody is the request of one press, with the plan's charging stops or without them.
export function sendTripBody(trip: TripToSend, withCharging: boolean, sendID: string): SendTripBody {
  const stops = trip.stops
    .filter((s) => withCharging || !s.planned)
    .map(({ name, address, place_id, lat, lon }) => ({ name, ...(address ? { address } : {}), ...(place_id ? { place_id } : {}), lat, lon }));
  return { ...trip, stops, send_id: sendID };
}

// outcomeOfError: a request our server turned down sent nothing. Anything else (no connection, a gateway error) says nothing about the trip.
export function outcomeOfError(e: unknown): SendTripOutcome {
  return { result: e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 ? "not_sent" : "unknown" };
}

const NOT_SENT: Record<string, string> = {
  paused: "Rivolt has paused its requests to Rivian for now. Try again later.",
  busy: "Rivolt is making many requests to Rivian right now. Try again in a minute.",
  sign_in: "Your Rivian sign-in has ended. Connect Rivian again in Settings.",
  role: "Rivolt couldn't see that your Rivian account is an owner or a driver of this truck.",
};

export function outcomeWords(o: SendTripOutcome): { tone: "ok" | "bad" | "unsure"; text: string } {
  switch (o.result) {
    case "sent":
      return { tone: "ok", text: "Rivian accepted the trip. Rivolt can't see whether it is on the truck's screen." };
    case "refused":
      return {
        tone: "bad",
        text: o.reason === "in_service" ? "Rivian refused the trip because the truck is in service." : "Rivian refused the trip.",
      };
    case "not_sent":
      return { tone: "bad", text: `The trip was not sent. ${(o.reason && NOT_SENT[o.reason]) || "Try again."}` };
    default:
      return { tone: "unsure", text: "No clear answer came back, so the trip may or may not have arrived. Check the truck's screen before you send it again." };
  }
}
