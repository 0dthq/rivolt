// Campgrounds from Recreation.gov (RIDB): what to say about one, and the only links we draw from the data.
import type { HookupId } from "./hookups";
import type { POI } from "../lib/poi";
import type { OvernightBackup, OwnFastCharge } from "../lib/api";
import { displayTimeZone } from "../lib/format";
import { drivingHoursLabel } from "./drivingBudget";

export const CAMP_WARNING = "Reservation required. Listed, not guaranteed. Some parks don't allow EV charging; ask first.";

// The credit CC BY asks for: who, the licence, and that Rivolt filtered the data. Fixed text and links, never from a response.
export const RIDB_CREDIT = {
  lead: "Data: ",
  source: { label: "Recreation.gov (RIDB)", href: "https://catalog.data.gov/dataset/recreation-information-database-ridb" },
  licence: { label: "CC BY 4.0", href: "https://creativecommons.org/licenses/by/4.0/" },
  tail: "; filtered by Rivolt",
} as const;
export const RIDB_CREDIT_TEXT = `${RIDB_CREDIT.lead}${RIDB_CREDIT.source.label}, ${RIDB_CREDIT.licence.label}${RIDB_CREDIT.tail}`;

// A link to the campground's page on Recreation.gov: only the page, never the reservation flow, and only for a numeric id.
const CAMP_PAGE = /^https:\/\/www\.recreation\.gov\/camping\/campgrounds\/(\d+)$/;
export function campgroundPageUrl(sourceUrl: string | undefined, ridbId?: string): string {
  if (sourceUrl) {
    const m = CAMP_PAGE.exec(sourceUrl);
    return m ? `https://www.recreation.gov/camping/campgrounds/${m[1]}` : "";
  }
  const id = /^(?:ridb\/)?(\d+)$/.exec(ridbId ?? "")?.[1];
  return id ? `https://www.recreation.gov/camping/campgrounds/${id}` : "";
}

export type CampConnector = "j1772" | "nema_14_50" | "nema_tt_30";

// The planner's hookup for a campground outlet.
export const hookupForConnector = (c: CampConnector | undefined): HookupId => (c === "nema_14_50" ? "nema_14_50" : c === "nema_tt_30" ? "tt_30" : "j1772");

export function outletLabel(h: HookupId): string {
  if (h === "nema_14_50") return "50 A hookup (NEMA 14-50)";
  if (h === "tt_30") return "30 A hookup (TT-30)";
  if (h === "outlet_120") return "120 V outlet";
  return "J1772 station";
}

// The power line on a campground card; always an estimate, always the Portable Charger by name.
export function campPowerLine(h: HookupId, kw: number): string {
  if (h === "nema_14_50") return `About ${kw} kW (estimate) on a 50 A site with Rivian's Portable Charger.`;
  if (h === "tt_30") return `30 A, 120 V: needs an adapter not included with the truck; slow (about ${kw} kW, estimate).`;
  return `The station's power varies; planned at ${kw} kW (estimate).`;
}

export const sitesLine = (electric?: number, sites?: number): string =>
  electric && sites && sites >= electric ? `${electric} of ${sites} sites have power` : "";

// From a map pin (amps only): the hookup and planned kW, or null for 15-20 A sites, which are not offered.
export function hookupFromAmps(amps: number | undefined): { hookup: HookupId; kw: number } | null {
  if (!amps) return null;
  if (amps >= 50) return { hookup: "nema_14_50", kw: 7.2 };
  if (amps >= 30) return { hookup: "tt_30", kw: 1.4 };
  return null;
}

// A map pin that is a campground with a hookup we offer, or null.
export function campgroundOfPoi(poi: POI): { hookup: HookupId; kw: number; url: string } | null {
  const ft = (poi.facilityType ?? "").toUpperCase();
  if (ft !== "CAMPGROUND" && ft !== "RV_PARK") return null;
  const h = hookupFromAmps(poi.hookupAmps);
  return h ? { ...h, url: campgroundPageUrl(undefined, poi.ridbID) } : null;
}

// Minutes of driving become a distance at the route's own average speed.
function windowM(min: number | undefined, route: { route_m: number; drive_sec: number }): number | null {
  if (min === undefined || !(min > 0) || !(route.drive_sec > 0) || !(route.route_m > 0)) return null;
  return min * 60 * (route.route_m / route.drive_sec);
}

// The empty state's second sentence: how far the search looked on each side of the point the day's driving budget runs out.
export function searchedLine(
  t: { window_before_min?: number; window_after_min?: number },
  route: { route_m: number; drive_sec: number },
  hours: number,
  fmt: (km: number) => string,
): string {
  const before = windowM(t.window_before_min, route);
  const after = windowM(t.window_after_min, route);
  if (before === null || after === null) return "No hotels or campgrounds with Level 2 or a hookup found near here. Try a wider distance, or pick a stop by hand.";
  return `No hotel or campground with Level 2 or a hookup within about ${fmt(before / 1000)} before or ${fmt(after / 1000)} after your ${drivingHoursLabel(hours)} point. Pick a stop by hand.`;
}

// A stay that sits well away from the point the budget runs out says so: "about 40 mi before your 8 h point".
export const NEAR_TARGET_M = 16_000;
export function offTargetLine(targetAlongM: number, stayAlongM: number | undefined, hours: number, fmt: (km: number) => string): string {
  if (stayAlongM === undefined) return "";
  const d = targetAlongM - stayAlongM;
  if (Math.abs(d) < NEAR_TARGET_M) return "";
  return `about ${fmt(Math.abs(d) / 1000)} ${d > 0 ? "before" : "after"} your ${drivingHoursLabel(hours)} point`;
}

// "Nearest listed stay: Name, about 3.3 h short of the day (about 5.0 h in)." for each side the server found one, before first.
export function nearestLines(n: { before?: { name: string; drive_sec: number; offset_sec: number }; after?: { name: string; drive_sec: number; offset_sec: number } } | undefined): string[] {
  const h = (sec: number) => (Math.abs(sec) / 3600).toFixed(1);
  return [n?.before, n?.after].flatMap((s) =>
    s ? [`Nearest listed stay: ${s.name}, about ${h(s.offset_sec)} h ${s.offset_sec < 0 ? "short of the day" : "past the day"} (about ${h(s.drive_sec)} h in).`] : [],
  );
}

// A hotel with no charger listed says so, and names the fast charger the next morning starts at.
export function fastChargerLine(f: { name?: string; distance_m: number; max_power_kw?: number } | undefined, fmtKm: (km: number) => string): string {
  if (!f) return "No charger listed here.";
  // Within 150 m it is next door; "0 mi away" reads wrong. A power is said only when the listing gave one (almost none do).
  const away = f.distance_m < 150 ? ", right next to it" : `, ${fmtKm(f.distance_m / 1000)} away`;
  const kw = f.max_power_kw ? ` (${Math.round(f.max_power_kw)} kW)` : "";
  return `No charger listed here. Nearest fast charger: ${f.name || "a fast charger"}${away}${kw}.`;
}

// "Las Vegas, NV - Bridger Avenue - Tesla Supercharger" is "Bridger Avenue Supercharger" near the night's stop, which already says where it is.
// Farther away it can be another town, so the town stays: "Bridger Avenue Supercharger in Las Vegas, NV".
const SAME_TOWN_M = 8_000;
export function shortChargerName(name: string, distanceM: number): string {
  const m = /^(.+, [A-Z]{2}) - (?:(.+) - )?Tesla Supercharger$/.exec(name);
  if (!m) return name;
  const [, town, site] = m;
  if (!site) return `${town.replace(/, [A-Z]{2}$/, "")} Supercharger`;
  return `${site} Supercharger${distanceM > SAME_TOWN_M ? ` in ${town}` : ""}`;
}

// Under a night the plan charges on: a listing isn't proof the charger works or is free, so the plan says so and names a way out.
export function overnightBackupLine(b: OvernightBackup, fmtKm: (km: number) => string, needsAdapter: boolean): string {
  return `${b.tesla_charger ? teslaChargerLine(needsAdapter) : "This charger isn't confirmed."} ${[backupLine(b, fmtKm, needsAdapter), reachLine(b), ownNearLine(b, fmtKm)].filter(Boolean).join(" ")}`;
}

// A hotel whose listing names Tesla connectors only. It may work or not: never said to be either.
export const teslaChargerLine = (needsAdapter: boolean) => `Tesla charger: may not work with a Rivian${needsAdapter ? ", even with an adapter" : ""}.`;

// Whether the plan arrives at the stop with enough charge to drive to the backup; "" when the server didn't say.
export function reachLine(b: OvernightBackup): string {
  const need = `about ${Math.round(b.needs_soc_pct ?? 0)}% needed`;
  if (b.reach === "short" && b.corrected_soc_pct !== undefined) return `With weather and your truck's setup counted you arrive at about ${b.corrected_soc_pct}%, too little to reach it (${need}). Charge more before this stop.`;
  if (b.reach === "short") return `You arrive with too little charge to reach it (${need}). Charge more before this stop.`;
  if (b.reach === "added") return `This plan charges more on the way so you can reach it (${need}).`;
  return b.reach === "ok" ? `You arrive with enough charge to reach it (${need}).` : "";
}

const awayLine = (m: number, fmtKm: (km: number) => string) => (m < 150 ? "right next to it" : `${fmtKm(m / 1000).replace(/^0 /, "under 1 ")} away`);

export function backupLine(b: OvernightBackup, fmtKm: (km: number) => string, needsAdapter: boolean): string {
  const kw = b.on_site?.max_power_kw ? `${Math.round(b.on_site.max_power_kw)} kW` : "";
  const site = b.on_site ? `This place also lists a fast charger${kw || (b.on_site.tesla_only && needsAdapter) ? ` (${[kw, b.on_site.tesla_only && needsAdapter ? "NACS adapter needed" : ""].filter(Boolean).join(", ")})` : ""}. ` : "";
  if (!b.charger) return `${site}No ${b.on_site ? "other " : ""}fast charger is listed within ${fmtKm(b.within_km)}.`;
  const { name, distance_m, tesla_only, own, entity_id } = b.charger;
  // A saved trip keeps the place of the account's own charge, not the charge: still say that no list has it.
  const about = own ? ` ${ownLine(own)}` : name || entity_id ? "" : ` ${UNLISTED}`;
  const away = awayLine(distance_m, fmtKm);
  return `${site}Backup: ${name ? shortChargerName(name, distance_m) : "a fast charger"}, ${away}${tesla_only && needsAdapter ? " (NACS adapter needed)" : ""}.${about}`;
}

// The account's own last fast charge there, dated: it says nothing about whether the charger works now.
const ownDay = (o: OwnFastCharge, now: Date) => {
  const at = new Date(o.at);
  const f = (d: Date, opt: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", { ...opt, timeZone: displayTimeZone() });
  const year = f(at, { year: "numeric" });
  return f(at, { month: "short", day: "numeric", ...(year !== f(now, { year: "numeric" }) ? { year: "numeric" } : {}) });
};
const UNLISTED = "Not in Rivolt's charger list.";
const ownTail = (o: OwnFastCharge, now: Date) => `on ${ownDay(o, now)}, up to ${Math.round(o.max_power_kw)} kW.${o.unlisted ? ` ${UNLISTED}` : ""}`;
export const ownLine = (o: OwnFastCharge, now: Date = new Date()) => `You fast charged there ${ownTail(o, now)}`;
// A place closer than the listed backup. It comes after everything said about the backup, and names the stop: "it" would be the backup.
export function ownNearLine(b: OvernightBackup, fmtKm: (km: number) => string, now: Date = new Date()): string {
  if (!b.own_near) return "";
  const m = b.own_near.distance_m;
  return `You also fast charged at a place ${m < 150 ? "right next to" : `${awayLine(m, fmtKm).replace(/ away$/, "")} from`} this stop ${ownTail(b.own_near, now)}`;
}

// The ODbL licence page, used when the answer carries no licence link of its own.
export const ODBL_URL = "https://opendatacommons.org/licenses/odbl/1-0/";
export const OSM_CREDIT = "© OpenStreetMap contributors";

// A link from a response is used only when it is an https URL; anything else (a javascript: URL, say) is replaced by `fallback`
// (or dropped, with none). Defence in depth: the values are our own server's today.
export function httpsOr(url: string | undefined, fallback?: string): string | undefined {
  return url && url.startsWith("https://") ? url : fallback;
}

type Stop = { lat: number; lon: number; label: string };
const near = (a: Stop, b: Stop) => Math.abs(a.lat - b.lat) < 0.0005 && Math.abs(a.lon - b.lon) < 0.0005;

// The trip's stops after a place becomes the night of a day, and then (for a hotel with no charger) the fast charger the next
// morning starts at as a plain stop after it. The flags run parallel to the stops. A place already on the trip becomes the night
// instead of being added twice.
export function withNight<S extends Stop>(stops: S[], flags: boolean[], night: S, thenVia?: S): { stops: S[]; flags: boolean[] } {
  const outStops = [...stops];
  const outFlags = stops.map((_, j) => !!flags[j]);
  const at = outStops.findIndex((s) => near(s, night));
  if (at >= 0) outFlags[at] = true;
  else {
    outStops.push(night);
    outFlags.push(true);
  }
  if (thenVia && !outStops.some((s) => near(s, thenVia))) {
    outStops.push(thenVia);
    outFlags.push(false);
  }
  return { stops: outStops, flags: outFlags };
}
