import type { DriveMode, Selection } from "./plannerHelpers";
import type { OvernightOptions } from "./days";
import type { RoutePrefs } from "./routePrefs";
import type { DepartureClock } from "./zones";

// What the planner form keeps across a reload that the app did not ask for: asset-guard reloads a tab whose JS chunk went missing in a deploy,
// and a reload empties React state. The page saves its form here when asset-guard says "rivolt:before-reload", and takes it back (once) on its
// next load. sessionStorage, so it goes with the tab and never outlives it; a draft older than DRAFT_MAX_AGE_MS is a different session of work
// and is dropped. Storage may throw (private windows); then nothing is saved and nothing breaks. The plan itself is not kept, only the
// inputs and whether one was being made or shown: after a reload the planner plans again by itself, once, and at the next one says so.
export const DRAFT_KEY = "rivolt.plannerDraft";
export const DRAFT_EVENT = "rivolt:before-reload";
export const DRAFT_MAX_AGE_MS = 10 * 60 * 1000;
const DRAFT_VERSION = 1;
// The form is also kept when the planner is left for Settings, where a truck is connected: under its own key (the demo's planner never takes it),
// for the account that typed it, and long enough to sign in to Rivian.
export const KEPT_KEY = "rivolt.plannerKept";
export const KEPT_MAX_AGE_MS = 60 * 60 * 1000;

export type PlannerDraft = {
  // The account that typed it, on a draft kept across Settings.
  who?: string;
  // The truck the form was on.
  vehicle?: string;
  origin: Selection;
  destination: Selection;
  extraStops: NonNullable<Selection>[];
  overnightFlags: boolean[];
  overnightOpts: Record<string, OvernightOptions>;
  maxOvernightSoCPct: number;
  overnightDepartureLocal: string;
  overnightL2Kw: number;
  targetSoc: string;
  startingSoc: string;
  driveMode: DriveMode;
  hasAdapter: boolean;
  departureAt: string;
  // Whose clock departureAt is on; a draft without it was made on the viewer's.
  departureClock?: DepartureClock;
  routePrefs: RoutePrefs;
  // A plan was being made or shown when the page reloaded.
  planAfter?: "again" | "tell";
};

// hasContent: a draft worth saving or restoring has at least one end or a stop; an empty form has nothing to lose.
function hasContent(d: PlannerDraft): boolean {
  return !!(d.origin || d.destination || d.extraStops.length > 0);
}

export function savePlannerDraft(d: PlannerDraft, now: number = Date.now(), key = DRAFT_KEY): void {
  if (!hasContent(d)) return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ v: DRAFT_VERSION, at: now, draft: d }));
  } catch {
    /* ignore */
  }
}

// takePlannerDraft returns the saved draft once and removes it, or null when there is none, it is too old, or it is not ours.
export function takePlannerDraft(now: number = Date.now(), key = DRAFT_KEY, maxAge = DRAFT_MAX_AGE_MS): PlannerDraft | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    window.sessionStorage.removeItem(key);
    const parsed = JSON.parse(raw) as { v?: number; at?: number; draft?: PlannerDraft };
    if (parsed.v !== DRAFT_VERSION || typeof parsed.at !== "number" || !parsed.draft) return null;
    if (now - parsed.at > maxAge || now < parsed.at) return null;
    const d = parsed.draft;
    if (!Array.isArray(d.extraStops) || !Array.isArray(d.overnightFlags) || typeof d.targetSoc !== "string") return null;
    return hasContent(d) ? d : null;
  } catch {
    return null;
  }
}

export function keepPlannerDraft(d: PlannerDraft, who: string, now: number = Date.now()): void {
  savePlannerDraft({ ...d, who }, now, KEPT_KEY);
}

// takeKeptDraft removes the kept form whoever asks, and gives it only to the account that typed it.
export function takeKeptDraft(who: string | undefined, now: number = Date.now()): PlannerDraft | null {
  const d = takePlannerDraft(now, KEPT_KEY, KEPT_MAX_AGE_MS);
  return d && who && d.who === who ? d : null;
}
