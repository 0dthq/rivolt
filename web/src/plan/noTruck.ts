import type { QueryClient } from "@tanstack/react-query";
import { ApiError, backend, type TripPlanMultidayResponse } from "../lib/api";
import { inDemo } from "../lib/demo";

// Why a plan cannot work for this account whatever is typed: no Rivian connected, one that was connected and no longer is, one Rivian wants a new
// sign-in for, or a connected one Rivolt has no truck from.
export type NoTruckReason = "unlinked" | "disconnected" | "reauth" | "no_truck";

const COPY: Record<NoTruckReason, { title: string; before: string; action: string }> = {
  unlinked: { title: "Planning needs a connected truck.", before: "", action: "Connect your Rivian" },
  disconnected: { title: "Planning needs a connected truck.", before: "Your Rivian is no longer connected. ", action: "Reconnect it" },
  reauth: { title: "Planning needs a connected truck.", before: "Rivian wants you to sign in again. ", action: "Reconnect your Rivian" },
  no_truck: { title: "Planning needs a truck.", before: "Your Rivian account is connected, but Rivolt has no truck from it yet. ", action: "Check it in Settings" },
};

export class NoTruckError extends Error {
  readonly reason: NoTruckReason;
  constructor(reason: NoTruckReason) {
    super(COPY[reason].title);
    this.name = "NoTruckError";
    this.reason = reason;
  }
  get copy() {
    return COPY[this.reason];
  }
}

// mayBeNoTruck: the refusals an account without a usable truck gets. The server keeps a disconnected account's vehicle on file, so such a plan is
// passed on to a connection nobody holds and comes back as the 503 a truck that is really reconnecting gets. An account Rivian wants a new sign-in
// for is still held, and its plan comes back as a 401 with class user_action.
function mayBeNoTruck(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  if (["route_service", "busy"].includes((err.body as { class?: string } | null)?.class ?? "")) return false; // ours, whatever the account
  if (err.status === 400) return /starting soc|vehicle|pack/i.test(err.message);
  if (err.status === 401) return (err.body as { class?: string } | null)?.class === "user_action";
  return err.status === 409 || err.status === 502 || err.status === 503;
}

// nothingPlanned: a plan by days answers 200 whatever happens to a day, so the same refusals on its first day are an answer without any day.
function nothingPlanned(answer: unknown): boolean {
  const a = answer as Partial<TripPlanMultidayResponse> | null;
  if (a?.failed_day !== 1 || (a.days?.length ?? 0) > 0) return false;
  return !a.error_class || a.error_class === "outage" || a.error_class === "user_action";
}

// The refusal itself must not be held back for long by the question about the account.
export const ASK_LIMIT_MS = 4000;

// noTruckReason asks Rivolt (not Rivian) how the account stands now. Null when a truck is connected, or when that cannot be told.
export async function noTruckReason(qc: QueryClient): Promise<NoTruckReason | null> {
  // The demo plans for its sample truck.
  if (inDemo()) return null;
  try {
    // Asked directly, not through the page's queries: joining one that is being retried would wait for all its tries.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("no answer about the account")), ASK_LIMIT_MS); });
    const [status, owned] = await Promise.race([Promise.all([backend.rivianStatus(), backend.listOwnedVehicles()]), late]).finally(() => clearTimeout(timer));
    // The rest of the page (the strip that offers connecting) then says the same.
    qc.setQueryData(["rivian", "status"], status);
    qc.setQueryData(["vehicles", "owned"], owned);
    if (!status.enabled) return null;
    const onFile = owned.vehicles.length > 0;
    if (!status.authenticated) return onFile ? "disconnected" : "unlinked";
    if (status.needs_reauth) return "reauth";
    return onFile ? null : "no_truck";
  } catch {
    return null;
  }
}

// orNoTruck runs a plan request. When it is refused in a way an account without a truck is refused, and the account has none, the error says so.
// It asks after the refusal, never before: a stale "not connected" on the page must not stop a plan that works.
export async function orNoTruck<T>(qc: QueryClient, run: () => Promise<T>): Promise<T> {
  let answer: T;
  try {
    answer = await run();
  } catch (err) {
    const reason = mayBeNoTruck(err) ? await noTruckReason(qc) : null;
    throw reason ? new NoTruckError(reason) : err;
  }
  const reason = nothingPlanned(answer) ? await noTruckReason(qc) : null;
  if (reason) throw new NoTruckError(reason);
  return answer;
}
