import type { SendTripBody, SendTripOutcome, SendTripStop, TripPlanMultidayDay, TripRoute } from "../lib/api";
import { api, ApiError } from "../lib/api";
import { DROPPED_PIN_LABEL } from "../map/tripPure";
import { haversineMeters } from "./plannerHelpers";
import { placeOfLabel } from "./routeBar";
import { shortPlace } from "./tripSubtitle";
import { isChargingWaypoint } from "./waypoints";

// A stop of the trip. planned: a charging stop Rivolt's plan picked, which the person can leave to the truck.
export type TripStop = SendTripStop & { planned?: true };

export type TripToSend = Omit<SendTripBody, "send_id" | "stops"> & { stops: TripStop[] };

type Place = { lat: number; lon: number; label: string; place?: string };

// What a plan was made from.
export type PlannedTrip = {
  places: Place[];
  target: string;
  avoidAdapter: boolean;
  // Planned without naming a truck, because the list could not be loaded: the server took one of the person's.
  anyTruck?: true;
  prefs?: SendTripBody["route_preferences"];
};

// Each planned route with what it was planned from. Kept by the route itself, because the form, a plan that is still running and one that failed
// all move on while an older result stays on screen: that one must never be sent with their places.
const plannedFrom = new WeakMap<TripRoute, PlannedTrip>();

export function rememberPlanned(routes: (TripRoute | undefined)[], trip: PlannedTrip) {
  for (const r of routes) if (r && !plannedFrom.has(r)) plannedFrom.set(r, trip);
}

export const plannedTripOf = (route: TripRoute | undefined): PlannedTrip | undefined => (route ? plannedFrom.get(route) : undefined);

// A plan made for any truck is not offered for sending to the picked one when the person has more than one: its charge may be another's.
export const forThisTruck = (made: PlannedTrip, trucks: number) => !made.anyTruck || trucks <= 1;

// plannedEnds are the start and the end a plan on screen was made with; the form's only for a plan that has none. The form can hold other places
// by now (picked, swapped), and a plan keeps its own until there is a new one.
export function plannedEnds(route: TripRoute | undefined, form: { origin: Place | null; destination: Place | null }): { origin: Place | null; destination: Place | null } {
  const places = plannedTripOf(route)?.places;
  return places?.length ? { origin: places[0], destination: places[places.length - 1] } : form;
}

export const routesOfDays = (days: { plan?: { Routes?: TripRoute[] } }[]): (TripRoute | undefined)[] => days.map((d) => d.plan?.Routes?.[0]);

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

// How far an end of a route may be from the place it was planned for: the planner moves it to the nearest road. Further off, the plan and the
// place don't belong together (a trip saved with a changed form and its older plan), and nothing may go out under that name.
const END_M = 1000;

const at = (w: { Latitude: number; Longitude: number }, p: Place | undefined): p is Place => !!p && haversineMeters({ lat: w.Latitude, lon: w.Longitude }, p) <= END_M;

// stopName is what a stop on the way is called: the planner's name for it, else, for a stop the person added, the short name of their place (the
// plan holds only its coordinates), as the start and end are named. "" for a dropped pin and where nothing names it.
export function stopName(route: TripRoute, w: TripRoute["Waypoints"][number]): string {
  if (w.Name) return w.Name;
  const places = w.Source === "via" ? plannedTripOf(route)?.places : undefined;
  const p = places && nearest(w, places.slice(1, -1));
  return !p || p.label === DROPPED_PIN_LABEL ? "" : p.place?.trim() || placeOfLabel(p.label);
}

// tripStops is what goes to the truck for a planned route: its start, every stop on the way in driving order, its end. Rivian's send has no kind
// of stop, so a planned charger goes as the app sends one a person added: a place with Rivian's id of the charger. places are what the route was
// planned with, its two ends included; there are no stops when the route doesn't start and end there.
export function tripStops(route: Pick<TripRoute, "Waypoints">, places: Place[]): TripStop[] {
  const last = route.Waypoints.length - 1;
  const [start, end] = [places[0], places[places.length - 1]];
  if (last < 1 || !at(route.Waypoints[0], start) || !at(route.Waypoints[last], end)) return [];
  return route.Waypoints.map((w, i) => {
    const charger = i > 0 && i < last && isChargingWaypoint(w);
    const place = i === 0 ? start : i === last ? end : w.Source === "planner" ? undefined : nearest(w, places);
    const planned = charger && (w.Source ? w.Source === "planner" : !place);
    const label = place?.label || w.Name || (i === 0 ? "Start" : i === last ? "Destination" : "Stop");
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

// dayPlaces are the places one day was planned with, as the planner answered them. A day that ends at a night is named after the night.
// A saved trip can hold a day without a start or an end: it has no places, so tripStops gives nothing to send.
export function dayPlaces(d: Partial<Pick<TripPlanMultidayDay, "start" | "vias" | "end" | "overnight">>): Place[] {
  if (!d.start || !d.end) return [];
  const p = (e: TripPlanMultidayDay["end"], label?: string): Place => ({ lat: e.latitude, lon: e.longitude, label: label || e.label || "" });
  return [p(d.start), ...(d.vias ?? []).map((v) => p(v)), p(d.end, d.overnight?.name)];
}

// withBackupStop is a day's stops when that day starts at the backup of the night before (backupStart): the truck is still at the night's place,
// so that is the start and the backup is the first stop. With no stops there is nothing to send, as before.
export function withBackupStop(stops: TripStop[], night: Place, backup: Place): TripStop[] {
  if (stops.length === 0) return stops;
  return [{ name: shortPlace(night.label) || night.label, lat: night.lat, lon: night.lon }, { name: backup.label, lat: backup.lat, lon: backup.lon }, ...stops.slice(1)];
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

// The most places the server takes in one trip (rivian.MaxSendStops).
export const MAX_SEND_STOPS = 25;

// newSendID is crypto.randomUUID, which a browser only has on https; a self-hosted server may be on plain http.
export function newSendID(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
}

// outcomeOfError: a request our server turned down sent nothing. Anything else (no connection, a gateway error) says nothing about the trip.
export function outcomeOfError(e: unknown): SendTripOutcome {
  if (e instanceof ApiError && e.status === 429) return { result: "not_sent", reason: "limit" };
  return { result: e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 ? "not_sent" : "unknown" };
}

const NOT_SENT: Record<string, string> = {
  paused: "Rivolt has paused its requests to Rivian for now. Try again later.",
  busy: "Rivolt is making many requests to Rivian right now. Try again in a minute.",
  limit: "Too many requests in a short time. Try again in a few minutes.",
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

const sendURL = (vehicleID: string) => `/api/send-to-truck/${encodeURIComponent(vehicleID)}`;

// The two requests of the button. Here and not in lib/api.ts, which every page loads.
export const sendAPI = {
  // Whether this account may send trips to the truck (asks Rivian, seldom).
  canSendTrip: async (vehicleID: string): Promise<boolean> => (await api.get<{ can_send?: boolean }>(sendURL(vehicleID)))?.can_send === true,
  // Sends the trip to the truck. One call is one send: never call it from anything but the user's press.
  sendTrip: async (vehicleID: string, body: SendTripBody): Promise<SendTripOutcome> => {
    const r = await api.post<SendTripOutcome | undefined>(sendURL(vehicleID), body);
    return r && typeof r === "object" && typeof r.result === "string" ? r : { result: "unknown" };
  },
};
