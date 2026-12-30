import type { ComponentType } from "react";
import type { AuthUser } from "./api";
import { planState, TRIAL_BANNER_DAYS, trialDays, type PlanFields, type PlanState } from "./plan";

// The plan banner and the paused view, with their wording, are chunks of their own: most accounts see neither, and the first load has no room
// for them. An account that does see one has it loaded before whoami answers, so the page is drawn with it in place and nothing moves.

type Paused = Extract<PlanState, { kind: "paused" }>;
export const surfaces: { Notice?: ComponentType; Paused?: ComponentType<{ state: Paused }> } = {};

type Me = PlanFields & Partial<Pick<AuthUser, "pro_prompts_hidden">>;

// One dismissal per lapse, remembered in the browser (PlanNotice writes it).
export const LAPSE_DISMISSED = "rivolt.planNotice.dismissed";
export const lapseId = (state: PlanState): string => (state.kind === "lapsed" ? (state.endedOn ?? "lapsed") : "");
export function lapseDismissed(id: string): boolean {
  try {
    return window.localStorage.getItem(LAPSE_DISMISSED) === id;
  } catch {
    return false;
  }
}

// Whether there is a banner, or the paused view, to show now: the pages wait only for one of these.
export function surfaceDue(me: Me | null | undefined, now: Date = new Date()): boolean {
  const state = planState(me);
  switch (state.kind) {
    case "trial": {
      const n = state.endsOn === null ? null : trialDays(state, now);
      return n !== null && n <= TRIAL_BANNER_DAYS;
    }
    case "grace":
    case "paused":
      return true;
    case "pro":
      return state.source === "stripe" && !!state.graceEnds;
    case "lapsed":
      return !lapseDismissed(lapseId(state)) && !me?.pro_prompts_hidden?.includes("lapse_banner");
    default:
      return false;
  }
}

// Whether PlanNotice has work to do: a banner to show, or (lapsed) an old dismissal to carry over to the server.
export function needsNotice(me: Me | null | undefined): boolean {
  return surfaceDue(me) || planState(me).kind === "lapsed";
}

// load fetches what the state shows. It does not fail: a chunk that will not come (offline, or gone after a deploy) leaves its surface unset.
export async function loadPlanSurfaces(state: PlanState, notice = true): Promise<void> {
  const jobs: Promise<void>[] = [];
  // Optional reads: asset-guard.js answers a failed chunk by reloading the page, and Vite then resolves the import with nothing.
  if (notice) jobs.push(import("../components/PlanNotice").then((m) => void (surfaces.Notice = m?.PlanNotice)));
  if (state.kind === "paused") jobs.push(import("../components/PausedView").then((m) => void (surfaces.Paused = m?.PausedView)));
  await Promise.allSettled(jobs);
}

// Whether this browser's account last had a banner or the paused view. The layout then draws no page until whoami has answered, so the
// banner does not push a drawn page down and a paused account is not shown its pages first. Only such a browser waits.
const SEEN = "rivolt.planSurface";

export function expectsPlanSurface(): boolean {
  try {
    return window.localStorage.getItem(SEEN) === "1";
  } catch {
    return false;
  }
}

export function rememberPlanSurface(me: Me | null): void {
  try {
    if (surfaceDue(me)) window.localStorage.setItem(SEEN, "1");
    else window.localStorage.removeItem(SEEN);
  } catch {
    /* no storage: the banner arrives with whoami, as before */
  }
}

// The longest a page is held back, for the chunks or for whoami: past this it is drawn and they arrive when they arrive.
export const WAIT_MS = 3000;

// A paused account is not held back: its view has its own wait, and until whoami answers nothing knows to hide the pages.
export async function withPlanSurfaces<T extends Me | null>(me: T): Promise<T> {
  const state = planState(me);
  rememberPlanSurface(me);
  if (!needsNotice(me)) return me;
  const load = loadPlanSurfaces(state);
  if (state.kind === "paused" || !surfaceDue(me)) return me;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([load, new Promise<void>((done) => (timer = setTimeout(done, WAIT_MS)))]);
  clearTimeout(timer);
  return me;
}
