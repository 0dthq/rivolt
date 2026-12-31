// Pure builder for the Activity feed (ux-report S3, v1 without trips):
// drives and charges merged into day groups, short errands folded into
// one expandable row. No coordinates leave this module: places are
// "Home" or nothing.

import { formatMoney } from "./ledger";
import type { Charge, Drive } from "./api";
import type { RoadTrip } from "./wholeTrip";
import { displayTimeZone, isActiveCharge } from "./format";
import { isEnergyEstimated } from "./energyEstimated";

export const ERRAND_MAX_MI = 3;
export const HOME_RADIUS_M = 250;

export type Filter = "all" | "drives" | "charges";

export type DriveItem = { kind: "drive"; at: number; drive: Drive; from: string | null; to: string | null };
export type ChargeItem = { kind: "charge"; at: number; charge: Charge; atHome: boolean; fast: boolean };
export type ErrandItem = {
  kind: "errands";
  at: number;
  drives: DriveItem[];
  miles: number;
  // null when any leg lacks a cost (never a partial sum).
  cost: number | null;
  currency: string;
};
export type FeedItem = DriveItem | ChargeItem | ErrandItem;
export type FeedDay = { day: string; items: FeedItem[] };
export type FeedDayWithTrips = FeedDay & { trips: RoadTrip[] };

type Pt = { latitude: number; longitude: number } | null;

function metersBetween(a: { latitude: number; longitude: number }, lat: number, lon: number): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(lat - a.latitude);
  const dLon = rad(lon - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function isHome(home: Pt, lat: number, lon: number): boolean {
  if (!home || (lat === 0 && lon === 0)) return false;
  return metersBetween(home, lat, lon) <= HOME_RADIUS_M;
}

export function dayKey(ms: number, tz: string | undefined = displayTimeZone()): string {
  // en-CA gives YYYY-MM-DD, sortable and timezone-correct.
  return new Date(ms).toLocaleDateString("en-CA", { timeZone: tz });
}

export function isErrand(d: Drive): boolean {
  return d.DistanceMi > 0 && d.DistanceMi <= ERRAND_MAX_MI;
}

export function buildFeed(
  drives: Drive[],
  charges: Charge[],
  opts: { home: Pt; filter: Filter; tz?: string; collapseErrands?: boolean },
): FeedDay[] {
  const items: (DriveItem | ChargeItem)[] = [];
  if (opts.filter !== "charges") {
    for (const d of drives) {
      items.push({
        kind: "drive",
        at: new Date(d.StartedAt).getTime(),
        drive: d,
        from: isHome(opts.home, d.StartLat, d.StartLon) ? "Home" : null,
        to: isHome(opts.home, d.EndLat, d.EndLon) ? "Home" : null,
      });
    }
  }
  if (opts.filter !== "drives") {
    for (const c of charges) {
      // A duplicate the ledger drops (§16.1) isn't a session of its own.
      if (c.ledger_flags?.includes("superseded")) continue;
      items.push({
        kind: "charge",
        at: new Date(c.StartedAt).getTime(),
        charge: c,
        // The server's classification when present (matches Money);
        // geometry and peak power only for older builds.
        atHome: c.place ? c.place === "home" : isHome(opts.home, c.Lat, c.Lon),
        fast: c.kind ? c.kind === "dcfc" : c.MaxPowerKW >= 50,
      });
    }
  }
  items.sort((a, b) => b.at - a.at);

  const byDay = new Map<string, FeedItem[]>();
  for (const it of items) {
    const k = dayKey(it.at, opts.tz);
    const arr = byDay.get(k) ?? [];
    arr.push(it);
    byDay.set(k, arr);
  }
  const days: FeedDay[] = [];
  for (const [day, list] of byDay) {
    days.push({ day, items: opts.collapseErrands === false ? list : foldErrands(list) });
  }
  days.sort((a, b) => (a.day < b.day ? 1 : -1));
  return days;
}

// Runs of >= 2 adjacent short drives (no charge between them) fold
// into one row. A lone short drive stays a normal card.
function foldErrands(list: FeedItem[]): FeedItem[] {
  const out: FeedItem[] = [];
  let run: DriveItem[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const miles = run.reduce((a, r) => a + r.drive.DistanceMi, 0);
      const costs = run.map((r) => r.drive.estimated_cost);
      const cost = costs.every((c) => c != null) ? (costs as number[]).reduce((a, c) => a + c, 0) : null;
      out.push({
        kind: "errands",
        at: run[0].at,
        drives: run,
        miles,
        cost,
        currency: run[0].drive.estimated_currency || "",
      });
    } else out.push(...run);
    run = [];
  };
  for (const it of list) {
    if (it.kind === "drive" && isErrand(it.drive)) run.push(it);
    else {
      flush();
      out.push(it);
    }
  }
  flush();
  return out;
}

// The feed's days with the road trips that ended on them, each above that day's drives. A trip is a pointer to its page, not a record: it is
// outside every count and never uses up a "Show more" step. One that ends after the period (or is under way) goes on its last day inside it.
// days: the days shown; more: older ones are still behind "Show more", and so are their trips.
export function withRoadTrips(days: FeedDay[], trips: RoadTrip[], opts: { end: Date | null; more: boolean; tz?: string }): FeedDayWithTrips[] {
  const out = new Map<string, FeedDayWithTrips>(days.map((d) => [d.day, { ...d, trips: [] }]));
  const oldest = days.length > 0 ? days[days.length - 1].day : "";
  const ended = (t: RoadTrip) => new Date(t.ended_at).getTime();
  for (const t of [...trips].sort((a, b) => ended(b) - ended(a))) {
    const day = dayKey(opts.end ? Math.min(ended(t), opts.end.getTime() - 1) : ended(t), opts.tz);
    if (opts.more && day < oldest) continue;
    const d = out.get(day) ?? { day, items: [], trips: [] };
    d.trips.push(t);
    out.set(day, d);
  }
  return [...out.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
}

export type CostLine = { text: string; tone: "ok" | "est" | "missing" };

export const NO_ENERGY_TEXT = "No energy added";

export function chargeAddedNothing(c: Charge): boolean {
  return !!c.no_energy;
}

// A failed try with no charged or typed price: no price is shown, asked or estimated for it, anywhere.
export function chargeNoPrice(c: Charge): boolean {
  return !!c.no_price;
}

// chargeCostLine reads the server's effective classification
// (cost_source_effective) so the feed agrees with Money. Builds that
// predate it fall back to the stored fields, where homeRate lets legacy
// fast charges stamped at the home rate read "Estimate pending".
// A charge whose energy is an estimate has a cost that follows from it: shown as an estimate too (dotted), unless it is free or
// has no price to mark.
export function chargeCostLine(c: Charge, homeRate?: number | null): CostLine {
  const line = baseChargeCostLine(c, homeRate);
  // Nothing was added: no price to ask for, and no estimate on a trace.
  if (chargeNoPrice(c)) return { text: "", tone: "ok" };
  if (isEnergyEstimated(c) && line.tone === "ok" && line.text !== "Free" && line.text !== "Charging now") {
    return { text: line.text, tone: "est" };
  }
  return line;
}

function baseChargeCostLine(c: Charge, homeRate?: number | null): CostLine {
  if (isActiveCharge(c)) return { text: "Charging now", tone: "ok" };
  // The server couldn't classify (settings unreadable): say so rather
  // than guess with client rules.
  if (c.classification_unavailable) return { text: "Price unavailable", tone: "missing" };
  const money = formatMoney(c.Cost, c.Currency || "USD");
  const est = { text: money, tone: "est" as const };
  const src = c.cost_source_effective;
  if (src) {
    switch (src) {
      case "unknown":
        return { text: "Unpriced", tone: "missing" };
      case "home_rate_misapplied":
        return { text: "Estimate pending", tone: "missing" };
      case "user":
        return c.Cost === 0 ? { text: "Free", tone: "ok" } : { text: money, tone: "ok" };
      case "network_estimate":
        if (c.Cost <= 0) return { text: "Unpriced", tone: "missing" };
        return c.network_state === "confirmed" ? { text: money, tone: "ok" } : est;
      default:
        // rivian / home_rate. A derived source was worked out from the
        // home rate rather than recorded: show it as an estimate.
        if (c.Cost > 0) return c.cost_source_derived ? est : { text: money, tone: "ok" };
        if (c.estimated_cost && c.estimated_cost > 0) {
          return { text: formatMoney(c.estimated_cost, c.estimated_currency || "USD"), tone: "est" };
        }
        return { text: "Unpriced", tone: "missing" };
    }
  }
  if (c.CostSource === "user" && c.Cost === 0) return { text: "Free", tone: "ok" };
  if (c.CostSource === "network_estimate" && c.Cost > 0) return c.network_state === "confirmed" ? { text: money, tone: "ok" } : est;
  if (
    c.Cost > 0 &&
    !c.CostSource &&
    c.MaxPowerKW >= 50 &&
    homeRate != null &&
    homeRate > 0 &&
    Math.abs(c.PricePerKWh - homeRate) < 0.0005
  ) {
    return { text: "Estimate pending", tone: "missing" };
  }
  if (c.Cost > 0) return { text: money, tone: "ok" };
  if (c.estimated_cost && c.estimated_cost > 0) {
    return { text: formatMoney(c.estimated_cost, c.estimated_currency || "USD"), tone: "est" };
  }
  return { text: "Unpriced", tone: "missing" };
}

// A drive that used battery but has no energy: shown, flagged, and
// never given a made-up cost.
export function driveMissingEnergy(d: Drive): boolean {
  return d.DistanceMi > 0.1 && !(d.EnergyUsedKWh > 0);
}
