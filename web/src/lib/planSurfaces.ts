import type { ComponentType } from "react";
import { planState, type PlanFields, type PlanState } from "./plan";

// The plan banner and the paused view, with their wording, are chunks of their own: most accounts see neither, and the first load has no room
// for them. An account that does see one has it loaded before whoami answers, so the page is drawn with it in place and nothing moves.

type Paused = Extract<PlanState, { kind: "paused" }>;
export const surfaces: { Notice?: ComponentType; Paused?: ComponentType<{ state: Paused }> } = {};

// The states PlanNotice says something in. A paid plan has a banner only while a failed payment is in its grace days.
export function hasPlanNotice(state: PlanState): boolean {
  return state.kind === "trial" || state.kind === "grace" || state.kind === "paused" || state.kind === "lapsed" || (state.kind === "pro" && !!state.graceEnds);
}

// load fetches what the state shows. It does not fail: a chunk that will not come (offline, or gone after a deploy) leaves its surface unset.
export async function loadPlanSurfaces(state: PlanState): Promise<void> {
  const jobs: Promise<void>[] = [];
  // Optional reads: asset-guard.js answers a failed chunk by reloading the page, and Vite then resolves the import with nothing.
  if (hasPlanNotice(state)) jobs.push(import("../components/PlanNotice").then((m) => void (surfaces.Notice = m?.PlanNotice)));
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

export function rememberPlanSurface(me: PlanFields | null): void {
  try {
    if (hasPlanNotice(planState(me))) window.localStorage.setItem(SEEN, "1");
    else window.localStorage.removeItem(SEEN);
  } catch {
    /* no storage: the banner arrives with whoami, as before */
  }
}

// How long whoami waits for the chunks: past this the page is shown and they arrive when they arrive.
const WAIT_MS = 5000;

// A paused account is not held back: its view has its own wait, and until whoami answers nothing knows to hide the pages.
export async function withPlanSurfaces<T extends PlanFields | null>(me: T): Promise<T> {
  const state = planState(me);
  rememberPlanSurface(me);
  if (state.kind === "paused") {
    void loadPlanSurfaces(state);
    return me;
  }
  if (!hasPlanNotice(state)) return me;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([loadPlanSurfaces(state), new Promise<void>((done) => (timer = setTimeout(done, WAIT_MS)))]);
  clearTimeout(timer);
  return me;
}
