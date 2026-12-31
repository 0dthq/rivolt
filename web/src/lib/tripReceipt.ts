import type { TripReceipt, TripCostEstimate } from "./api";
import { someUnpriced, spendView } from "./planCost";
import type { DistanceUnit } from "./preferences";
import { saysNot, type TripCardParts } from "./shareParts";

// The receipt image of a saved trip (Share this trip, design key trip_receipt). The model is the privacy guarantee, like shareCard's: it is built
// from the server's receipt (areas and rounded figures, never a stored label or a coordinate) and carries display text only, so nothing else can
// reach the painter. Drawn on the device (receiptCard.ts); nothing is uploaded.

export type ReceiptLine = { title: string; right: string; sub: string; subRight: string };
export type ReceiptModel = {
  head: [string, string];
  title: string;
  sub: string;
  /** The route on a map, as the server cut it (polyline6). */
  map: string[] | null;
  /** Per segment of `map`, and the legend's words, when the trip has a way there and a way back. */
  ways?: { each: ("out" | "back" | "")[]; there: string; back: string };
  /** Whether that map names states and larger cities: only on a picture that names places. */
  mapNames?: boolean;
  /** Whether the picture says the time of day (a drive's receipt). */
  timed?: boolean;
  lines: ReceiptLine[];
  totals: { label: string; value: string }[];
  // `note` is a small line of its own under the amount.
  cost: { label: string; value: string; note?: string } | null;
  big: [string, string];
  bigNote?: string; // a small line under the large time
  footer: string[];
};

/** What the image reveals, in plain words, for the parts that are really on it. The departure is there in Full details only, and comes first. */
export function receiptSays(p: TripCardParts, r?: Pick<TripReceipt, "depart_at" | "totals">, mapNamed = false): string {
  const has = [r?.depart_at && "your departure day and time", r?.totals.arrive_at && "arrival time", p.name && "the trip name as you saved it", p.exact ? "exact distances and times" : "distances and times", "charge levels", p.places && "start and destination areas", p.places ? "chargers" : "charging stops", p.cost && "estimated charging cost"].filter(Boolean) as string[];
  const round = p.exact ? "" : " Distances and times near the start, the destination and your stops are rounded.";
  const stops = p.places ? " Stops you added show only as an area." : "";
  const map = p.map ? `${mapNamed ? " The map names states or larger cities. It" : " The map"} leaves out the area around home, the start, the destination and stops you added.` : "";
  return `Shows ${has.slice(0, -1).join(", ")} and ${has[has.length - 1]}.${round}${stops}${map}${saysNot(p)}`;
}
// No place, date or name: the file name says the kind and nothing else (DA R9).
/** Whether the server can make a receipt of this saved plan (tripshare.Build): a one-day plan whose first route carries its line (polyline6).
 * A multi-day trip and a plan saved with no line get a 409, so Share is not offered for them. */
export function receiptPossible(plan: unknown): boolean {
  if (!plan || typeof plan !== "object") return false;
  const p = plan as { kind?: unknown; Routes?: unknown };
  if (p.kind === "multiday" || !Array.isArray(p.Routes) || p.Routes.length === 0) return false;
  const first = p.Routes[0] as { Geometry?: unknown; GeometryPrecision?: unknown } | null;
  if (!first || typeof first.Geometry !== "string" || first.Geometry === "") return false;
  const prec = first.GeometryPrecision;
  return prec === undefined || prec === null || prec === 0 || prec === 6;
}

export const RECEIPT_FILE = "rivolt-trip-plan.png";
export const RECEIPT_FOOTER = ["Planned with Rivolt · rivolt.dev/app", "An estimate; real conditions change it.", "Not affiliated with Rivian."];

const KM = 1000;
const MI = 1609.344;
// Whole minutes, like the pages: "1 h 27 min", "18 min".
export const hmin = (s: number) => {
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
};
const pct = (v: number) => `${Math.round(v)}%`;

// The clock in a zone, always with the zone's short name: the leave time is in the start's zone and the arrival in the destination's, so a
// reader can reconcile the two with the total time.
function clock(iso: string, zone: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: zone, timeZoneName: "short" }).format(d);
  } catch {
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(d);
  }
}

const leaveDay = (r: TripReceipt, zone: string): string => {
  const d = r.depart_at ? new Date(r.depart_at) : null;
  return d && Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: zone }).format(d) : "";
};

const money = (n: number, cur: string) => {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: cur, maximumFractionDigits: 0 }).format(n);
  } catch {
    return `${Math.round(n)} ${cur}`;
  }
};

/** The charging cost of the plan as the image says it, always as an estimate; null when the plan has none. */
export function receiptCost(c: TripCostEstimate | null | undefined): ReceiptModel["cost"] {
  const lo = c?.dcfc_spend_low ?? c?.dcfc_spend;
  const hi = c?.dcfc_spend_high ?? c?.dcfc_spend;
  if (!c || lo == null || hi == null || hi <= 0) return null;
  return { label: "Charging cost (estimate)", value: Math.round(lo) === Math.round(hi) ? money(hi, c.currency) : `${money(lo, c.currency)}–${money(hi, c.currency)}` };
}

// buildReceiptModel: a part is on the image only when the user asked for it. The totals are the sums of the rows as shown, so the card adds up;
// the time on the right is the whole trip, leave to arrive. `full` is Full details: only then does it say when the trip leaves and arrives.
export function buildReceiptModel(receipt: TripReceipt, o: { full: boolean; name: string; model: string; unit: DistanceUnit; parts: TripCardParts; cost?: TripCostEstimate | null; viewerTZ?: string }): ReceiptModel {
  const r: TripReceipt = o.full ? receipt : { ...receipt, depart_at: undefined, totals: { ...receipt.totals, arrive_at: undefined } };
  const { places } = o.parts;
  const units = (m: number) => Math.round(m / (o.unit === "km" ? KM : MI));
  const step = (isRounded: boolean | undefined) => (isRounded ? 5 : 1);
  const about = (rounded: boolean | undefined) => (rounded ? "~" : "");
  const battery = (row: { from_soc: number; to_soc: number }) => `${pct(row.from_soc)} → ${pct(row.to_soc)}`;
  const lines: ReceiptLine[] = r.rows.map((row) => {
    if (row.kind === "drive") {
      return {
        // A leg that rounds to nothing is "under one step" (the server rounds to 5), not "about 0".
        title: `DRIVE · ${units(row.dist_m ?? 0) === 0 ? `< ${step(row.rounded)} ${o.unit}` : `${about(row.rounded)}${units(row.dist_m ?? 0).toLocaleString()} ${o.unit}`}`,
        right: row.dur_s ? `${about(row.rounded)}${hmin(row.dur_s)}` : "",
        sub: places ? `${row.from ?? ""} → ${row.to ?? ""}` : "",
        subRight: battery(row),
      };
    }
    if (row.kind === "charge") {
      return { title: `CHARGE${row.max_kw ? ` · ${Math.round(row.max_kw)} kW` : ""}`, right: hmin(row.dur_s ?? 0), sub: places ? row.name ?? "" : "", subRight: battery(row) };
    }
    // An added stop: how long it lasts when the plan says so, and the battery only when it changes. The server's name is "Stop · <area>".
    const name = row.name ?? "";
    return { title: places ? name : name.split(" · ")[0], right: row.dur_s ? hmin(row.dur_s) : "", sub: "", subRight: Math.round(row.from_soc) === Math.round(row.to_soc) ? "" : battery(row) };
  });
  const t = r.totals;
  const viewerTZ = o.viewerTZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const drives = r.rows.filter((row) => row.kind === "drive");
  const rounded = drives.some((row) => row.rounded);
  const miles = drives.reduce((sum, row) => sum + units(row.dist_m ?? 0), 0);
  const minutes = (kind: "drive" | "charge") => r.rows.reduce((sum, row) => sum + (row.kind === kind ? Math.round((row.dur_s ?? 0) / 60) * 60 : 0), 0);
  // Exact, the whole trip is the two clock times as shown, which leave out the seconds.
  const clockMin = (iso?: string) => Math.floor(new Date(iso ?? "").getTime() / 60_000);
  const span = (clockMin(t.arrive_at) - clockMin(r.depart_at)) * 60;
  const tripS = o.parts.exact && span > 0 ? span : t.trip_s ?? t.drive_s + t.charge_s;
  // A charge that takes longer than planned makes these the least they could be, in the words of the trip page.
  // The cost says it on a line of its own: beside its long label there is no room ("CA$110–CA$140").
  const orMore = t.longer ? " or more" : "";
  const cost = o.parts.cost ? receiptCost(o.cost) : null;
  const totals = [
    { label: "Driving", value: `${about(rounded)}${hmin(minutes("drive"))}` },
    { label: `Charging · ${t.stops} ${t.stops === 1 ? "stop" : "stops"}`, value: `${hmin(minutes("charge"))}${orMore}` },
  ];
  if (t.arrive_at) totals.push({ label: "Arrive", value: `${about(!o.parts.exact)}${clock(t.arrive_at, r.tz || viewerTZ)}${t.longer ? " or later" : ""} · ${pct(t.arrival_soc)}` });
  const way = places ? `${r.start} → ${r.end}` : "";
  const startTZ = r.depart_tz || viewerTZ;
  const day = leaveDay(r, startTZ);
  const title = (o.parts.name && o.name) || way || day || "Trip plan";
  const leave = day ? `Leave ${title === day ? "" : `${day} · `}${clock(r.depart_at!, startTZ)} · start with ${pct(r.start_soc)}` : `Start with ${pct(r.start_soc)}`;
  return {
    head: ["RIVOLT · TRIP PLAN", o.model],
    title,
    sub: leave,
    map: o.parts.map && r.sketch?.length ? r.sketch : null,
    mapNames: places,
    lines: way && title !== way ? [{ title: "Route", right: "", sub: way, subRight: "" }, ...lines] : lines,
    totals,
    // The same for a stop with no price: it is left out of the amount.
    cost: cost && (t.longer || someUnpriced(spendView(o.cost ?? undefined)) ? { ...cost, note: "or more" } : cost),
    big: [miles === 0 ? `< ${step(rounded)} ${o.unit}` : `${about(rounded)}${miles.toLocaleString()} ${o.unit}`, `${about(!o.parts.exact)}${hmin(tripS)}`],
    ...(t.longer && { bigNote: "or more" }),
    footer: RECEIPT_FOOTER,
  };
}

// receiptText is every word the card says, for tests and the preview's accessible label.
export function receiptText(m: ReceiptModel): string {
  return [m.head.join(" "), m.title, m.sub, m.map ? "Route map" : "", ...m.lines.flatMap((l) => [l.title, l.right, l.sub, l.subRight]), ...m.totals.flatMap((x) => [x.label, x.value]), m.cost ? `${m.cost.label} ${m.cost.value}${m.cost.note ? ` ${m.cost.note}` : ""}` : "", `${m.big.join(" ")}${m.bigNote ? ` ${m.bigNote}` : ""}`, ...m.footer].join("\n");
}
