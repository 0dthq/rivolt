// The service tracker: what Rivian returned about the truck's service, as words. Everything is from GET /api/service-tracker/{vehicleID}, read when
// the page is opened or refreshed and kept nowhere. A part Rivian didn't give says so; nothing is filled in for it.
import { formatMoney } from "./ledger";
import { MI_PER_KM, type DistanceUnit } from "./preferences";
import { clockText, dayText, KIND_TEXT, zoneText, type ProblemEvent } from "./serviceReport";

export type PartState = "ok" | "refused" | "failed";
export type TrackerPart = "requests" | "visits" | "warranty" | "maintenance";
export type ServiceRequest = { title: string; created_at: string | null; status: string };
export type ServiceVisit = {
  kind: string;
  starts_at: string | null;
  ends_at: string | null;
  completed_at: string | null;
  location: string;
  status: string;
  estimate_state?: PartState;
  estimate_total: number | null;
  currency?: string;
};
export type ServiceWarranty = { name: string; active: boolean | null; ends_on?: string; miles: number | null };
export type ProblemsSince = {
  visit_at: string;
  fast_charges: number;
  other_charges: number;
  kinds: { kind: ProblemEvent["kind"]; fast: boolean; before: number; after: number }[];
};
export type ServiceTracker = {
  fetched_at: string;
  account_email?: string; // the Rivian account that was read
  account_role?: string; // that account's role on the truck, as Rivian names it ("primary-owner", "driver", ...)
  requests_state: PartState;
  requests: ServiceRequest[];
  visits_state: PartState;
  visits: ServiceVisit[];
  warranty_state: PartState;
  warranty: ServiceWarranty[];
  maintenance_state: PartState;
  maintenance: { description: string }[];
  // Parts that didn't answer this time and still show an earlier answer, with when that was read.
  kept?: Partial<Record<TrackerPart, string>>;
  since: ProblemsSince | null;
  since_failed?: boolean;
};

// What a part says when there is nothing to list, or null when there is. what names the part to the reader.
export function partNote(state: PartState, count: number, empty: string, what: string): string | null {
  if (state === "refused") return "Rivian didn't share this with your account.";
  if (state !== "ok") return `No answer from Rivian for ${what}. Refresh to try again.`;
  return count === 0 ? empty : null;
}

export const keptText = (at: string, tz: string) => `This didn't refresh. Shown as read ${dayText(at, tz)}, ${clockText(at, tz)}.`;

export const isDone = (v: ServiceVisit) => v.status === "done";

// Open visits first, soonest first, then the ones that are over, newest first.
export function sortVisits(visits: ServiceVisit[]): ServiceVisit[] {
  const at = (v: ServiceVisit) => (isDone(v) ? (v.completed_at ?? v.starts_at) : v.starts_at) ?? "";
  const open = visits.filter((v) => !isDone(v)).sort((a, b) => (at(a) || "9").localeCompare(at(b) || "9"));
  return [...open, ...visits.filter(isDone).sort((a, b) => at(b).localeCompare(at(a)))];
}

const KIND: Record<string, string> = { service_center: "Service center visit", mobile: "Mobile service visit" };
export const visitTitle = (v: ServiceVisit) => v.location || KIND[v.kind] || "Service visit";

const VISIT_STATUS: Record<string, string> = {
  draft: "Not confirmed yet",
  scheduled: "Scheduled",
  confirmed: "Confirmed",
  awaiting_approval: "Estimate waiting for your approval",
  in_progress: "Work in progress",
  ready: "Ready for pickup",
};

export function visitLines(v: ServiceVisit, tz: string): string[] {
  const out: string[] = [];
  if (v.location && KIND[v.kind]) out.push(KIND[v.kind]);
  if (isDone(v)) {
    out.push(v.completed_at ? `Completed ${dayText(v.completed_at, tz)}` : "Completed");
    return out;
  }
  if (v.starts_at) {
    const sameDay = v.ends_at && dayText(v.ends_at, tz) === dayText(v.starts_at, tz);
    const end = sameDay && v.ends_at ? ` to ${clockText(v.ends_at, tz)}` : "";
    out.push(`${dayText(v.starts_at, tz)}, ${clockText(v.starts_at, tz)}${end} ${zoneText(v.starts_at, tz)}`);
  } else {
    out.push("No appointment time given");
  }
  if (VISIT_STATUS[v.status]) out.push(VISIT_STATUS[v.status]);
  if (v.estimate_state === "ok") out.push(v.estimate_total != null && v.currency ? `Estimate total: ${formatMoney(v.estimate_total, v.currency)}` : "No estimate total yet");
  else if (v.estimate_state === "refused") out.push("Rivian didn't share the estimate with your account");
  else if (v.estimate_state === "failed") out.push("No answer from Rivian for the estimate");
  return out;
}

const REQUEST_STATUS: Record<string, string> = {
  awaiting_review: "Sent, waiting for Rivian",
  scheduled: "Scheduled",
  in_progress: "Work in progress",
  on_hold: "On hold",
  draft: "Draft, not sent yet",
};
export function requestLine(r: ServiceRequest, tz: string): string {
  return [r.created_at ? `Sent ${dayText(r.created_at, tz)}` : "", REQUEST_STATUS[r.status] ?? ""].filter(Boolean).join(". ");
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

// Whole months from today to a date with no time; negative once it has passed.
function monthsLeft(endsOn: string, now: Date): number {
  const [y, m, d] = endsOn.split("-").map(Number);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (new Date(y, m - 1, d) < today) return -1;
  return (y - now.getFullYear()) * 12 + (m - 1 - now.getMonth()) - (d < now.getDate() ? 1 : 0);
}

const distance = (mi: number, unit: DistanceUnit) => `${Math.round(unit === "km" ? mi / MI_PER_KM : mi).toLocaleString("en-US")} ${unit}`;

export type WarrantyText = { ends: string; left: string };
// Where a warranty ends and what is left of it. The odometer is Rivolt's own last reading, 0 when there is none.
export function warrantyText(w: ServiceWarranty, odometerMi: number, unit: DistanceUnit, now: Date): WarrantyText {
  const ends = [w.ends_on ? dayText(`${w.ends_on}T12:00:00Z`, "UTC") : "", w.miles != null ? distance(w.miles, unit) : ""].filter(Boolean);
  const text: WarrantyText = { ends: ends.length === 2 ? `Until ${ends[0]} or ${ends[1]}, whichever comes first` : ends.length ? `Until ${ends[0]}` : "No end given", left: "" };
  if (w.active === false) return { ...text, left: "Not active" };
  const months = w.ends_on ? monthsLeft(w.ends_on, now) : null;
  const miles = w.miles != null && odometerMi > 0 ? w.miles - odometerMi : null;
  if ((months != null && months < 0) || (miles != null && miles <= 0)) return { ...text, left: "Past its end" };
  const left: string[] = [];
  if (months != null) {
    const y = Math.floor(months / 12);
    const parts = [y ? plural(y, "year") : "", months % 12 ? plural(months % 12, "month") : ""].filter(Boolean);
    left.push(parts.join(" ") || "less than a month");
  }
  if (miles != null) left.push(distance(miles, unit));
  return { ...text, left: left.length ? `${left.join(" and ")} left` : "" };
}

// Whether the same kind of charging problem was recorded again after the last completed visit. It counts stops, never says a repair worked, and
// says when there was no charge to judge by.
export function sinceLines(s: ProblemsSince): string[] {
  const name = (k: ProblemsSince["kinds"][number]) => `${KIND_TEXT[k.kind]} (${k.fast ? "fast charging" : "slower charging"})`;
  if (s.fast_charges + s.other_charges === 0 && !s.kinds.some((k) => k.after > 0)) return ["No charge has been recorded since, so there is nothing to compare yet."];
  const charges = `${plural(s.fast_charges, "fast charge")} and ${plural(s.other_charges, "slower charge")} added energy since.`;
  const lines = s.kinds.map((k) => {
    const sessions = k.fast ? s.fast_charges : s.other_charges;
    if (k.before > 0 && k.after > 0) return `Recorded again: ${name(k)}, at ${plural(k.after, "stop")} since and ${k.before} before.`;
    if (k.after > 0) return `New since the visit: ${name(k)}, at ${plural(k.after, "stop")}.`;
    if (sessions === 0) return `Can't tell yet: ${name(k)}, at ${plural(k.before, "stop")} before. No ${k.fast ? "fast" : "slower"} charge since.`;
    return `Not recorded again: ${name(k)}, at ${plural(k.before, "stop")} before.`;
  });
  return [...(lines.length ? lines : ["No charging problems were recorded before or since."]), charges];
}

// The words for a read that failed as a whole.
export function trackerError(status: number, code: unknown): string {
  if (code === "sign_in") return "Your Rivian sign-in has ended. Sign in again in Settings.";
  if (code === "not_connected") return "Connect your Rivian in Settings first.";
  if (code === "paused") return "Reading from Rivian is paused right now. Try again later.";
  if (status === 429) return "Too many tries. Wait a minute, then try again.";
  return "Try again in a moment.";
}
