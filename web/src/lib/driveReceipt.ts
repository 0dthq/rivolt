import type { Drive } from "./api";
import { driveDurationSeconds } from "./drives";
import { formatMoney } from "./ledger";
import type { DistanceUnit } from "./preferences";
import type { TripCardParts } from "./shareParts";
import { hmin, type ReceiptModel } from "./tripReceipt";

// The receipt image of one finished drive (Share drive on a drive). Like the other receipts the model is the privacy guarantee: display text and the
// server's trimmed route only, so no address or coordinate can reach the painter. Town or county names only with Places on; the time of day
// only in Full details.

export const DRIVE_RECEIPT_FOOTER = ["Recorded with Rivolt · rivolt.dev/app", "Not affiliated with Rivian."];

/** The file name carries the kind and the day, never a place or the time. */
export const driveReceiptFile = (startedAt: string): string => {
  const d = new Date(startedAt);
  const day = Number.isFinite(d.getTime()) ? `-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "";
  return `rivolt-drive${day}.png`;
};

/** The drive's ends as the server names them (town or county), asked for only with Places on. */
export type DrivePlaces = { start: string; end: string };

/** Which way each leg of a merged round trip goes: there up to the leg that ends farthest from the start, back after it.
 *  The start is where the chain closes, the last leg's end: it is recorded while parked, and a drive's recorded start can be well down the road.
 *  Empty when that can't be told: no end or start recorded, or the truck was back there partway through (two errands). */
export function legWays(start: { StartLat: number; StartLon: number }, legs: { EndLat: number; EndLon: number }[]): ("out" | "back")[] {
  const set = (lat: number, lon: number) => !!(lat || lon);
  const last = legs[legs.length - 1];
  const [lat, lon] = last && set(last.EndLat, last.EndLon) ? [last.EndLat, last.EndLon] : [start.StartLat, start.StartLon];
  if (!set(lat, lon)) return [];
  const k = Math.cos((lat * Math.PI) / 180);
  // Degrees of latitude from there; 0 for a leg with no recorded end, so it is never the farthest.
  const far = legs.map((l) => (set(l.EndLat, l.EndLon) ? Math.hypot(l.EndLat - lat, (l.EndLon - lon) * k) : 0));
  if (legs.slice(0, -1).some((l, i) => set(l.EndLat, l.EndLon) && far[i] < 0.005)) return []; // about 500 m
  const turn = far.indexOf(Math.max(...far));
  return legs.map((_, i) => (i <= turn ? "out" : "back"));
}

const clock = (d: Date, zone = false) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", ...(zone && { timeZoneName: "short" }) });

export function buildDriveReceiptModel(d: Drive, o: { model: string; unit: DistanceUnit; parts: TripCardParts; segments: string[] | null; ways?: ("out" | "back")[]; places?: DrivePlaces | null; full?: boolean; sample: boolean }): ReceiptModel {
  const k = o.unit === "km" ? 1.609344 : 1;
  const miles = d.DistanceMi * k;
  const distance = `${Math.round(miles).toLocaleString()} ${o.unit}`;
  const start = new Date(d.StartedAt);
  // Driving time: on a merged round trip the wall span also holds the parked gaps between legs.
  const seconds = Number.isFinite(start.getTime()) && Number.isFinite(new Date(d.EndedAt).getTime()) ? Math.max(0, driveDurationSeconds(d)) : 0;
  // The day. The time of day only in Full details, in the viewer's zone, which it names.
  const day = Number.isFinite(start.getTime()) ? start.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) : "";
  const end = new Date(d.EndedAt);
  const times = o.full && Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) ? `${clock(start)} – ${clock(end, true)}` : "";
  // Both ends or neither: one name alone would read as the whole drive. The same area twice is said once.
  const p = o.parts.places && o.places?.start && o.places.end ? o.places : null;
  const way = p ? (p.start === p.end ? p.start : `${p.start} → ${p.end}`) : "";
  // A merged round trip says so and counts its real legs; the figures are the sum.
  const legs = d.round_trip_legs ?? 1;
  const totals: ReceiptModel["totals"] = [];
  if (d.EnergyUsedKWh > 0 && d.DistanceMi > 0) totals.push({ label: "Efficiency", value: `${(miles / d.EnergyUsedKWh).toFixed(2)} ${o.unit}/kWh` });
  if (d.StartSoCPct > 0 && d.EndSoCPct > 0) totals.push({ label: "Battery", value: `${Math.round(d.StartSoCPct)}% → ${Math.round(d.EndSoCPct)}%` });
  const cost = o.parts.cost && d.estimated_cost && d.estimated_cost > 0 ? { label: "Charging cost (estimate)", value: formatMoney(d.estimated_cost, d.estimated_currency || "USD") } : null;
  return {
    head: [legs > 1 ? "RIVOLT · ROUND TRIP" : "RIVOLT · DRIVE", o.model],
    title: way || day || "Drive",
    sub: [way ? day : "", times, legs > 1 ? `${legs} legs` : "", o.sample ? "Sample data" : ""].filter(Boolean).join(" · "),
    map: o.parts.map && o.segments?.length ? o.segments : null,
    mapNames: !!way,
    ways: o.parts.map && o.ways?.includes("out") && o.ways.includes("back") ? { each: o.ways, there: "There", back: "Back" } : undefined,
    timed: !!times,
    lines: [],
    totals,
    cost,
    big: [distance, seconds > 0 ? hmin(Math.floor(seconds / 60) * 60) : ""],
    footer: DRIVE_RECEIPT_FOOTER,
  };
}

/** What the image shows, in plain words. `mapNamed`: the drawn map carries names. */
export function driveReceiptSays(m: ReceiptModel, mapNamed = false): string {
  const named = !!m.mapNames;
  const timed = !!m.timed;
  const has = ["the day", ...(timed ? ["start and end time"] : []), "distance", "driving time", ...(named ? ["start and destination areas"] : []), ...(m.totals.some((t) => t.label === "Efficiency") ? ["efficiency"] : []), ...(m.totals.some((t) => t.label === "Battery") ? ["charge levels"] : []), ...(m.cost ? ["estimated charging cost"] : [])];
  const map = m.map ? `${mapNamed ? " The map names states or larger cities. It" : " The map"} leaves out the area around home, the start and the destination.` : " No map.";
  return `Shows ${has.slice(0, -1).join(", ")} and ${has[has.length - 1]}.${named ? "" : " No places are named."}${map}`;
}
