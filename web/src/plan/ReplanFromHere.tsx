import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, type FromPosition, type TripPlanMultidayDay, type TripPlanMultidayRequest, type TripPlanMultidayResponse } from "../lib/api";
import { inDemo } from "../lib/demo";
import { NoTruckError, orNoTruck } from "./noTruck";
import { NoTruckNotice } from "./NoTruckNotice";
import { failedOver, planErrorCopy } from "./plannerHelpers";
import { backupRequest, mergeReplan, replanRequest } from "./replan";
import { useDesignPreview } from "../lib/config";

const NO_POSITION_TITLE = "Your truck's position isn't available right now.";
const NO_POSITION_DETAIL = "Rivolt needs a recent reading from the truck to re-plan. Try again once it's awake.";

// ReplanFromHere: for a saved multi-day trip that is under way, plan the rest of it from where the
// truck is now. Only on an explicit tap: it asks Rivian's planner, so nothing here runs by itself.
// The page looks for this while it runs: Save and "Send to truck" are off until the new days are here. By the opening of the trip, so the next
// trip opened does not wait for it.
export const replanKey = (opened: number) => ["replan-from-here", opened];

// The new days, with the ones they were asked for and the opening of the trip those belong to.
export type ReplanAnswer = {
  resp: TripPlanMultidayResponse;
  opened: number;
  days: TripPlanMultidayDay[];
  base: TripPlanMultidayRequest;
  sent: TripPlanMultidayRequest;
  fromDay: number;
  position?: FromPosition;
  mid: boolean;
  from?: string;
};

export function ReplanFromHere({
  tripId,
  vehicleID,
  trucks = "ready",
  onRetryTrucks,
  opened,
  days,
  base,
  onPlanned,
  planning = false,
}: {
  tripId: string;
  // The truck the planner is on: where it is, and what `base` plans for.
  vehicleID?: string;
  // The list that truck comes from. Until it is here nothing can be planned: the server would take any truck of the person's.
  trucks?: "ready" | "loading" | "failed";
  onRetryTrucks?: () => void;
  opened: number;
  days: TripPlanMultidayDay[];
  // The request the trip was planned with, or one rebuilt from the form for an older save.
  base: () => TripPlanMultidayRequest | null;
  onPlanned: (answer: ReplanAnswer) => void;
  // The whole trip is being planned anew: no second plan beside it.
  planning?: boolean;
}) {
  // What the person is asked to confirm: a plan from here, or one that starts at the backup because the hotel charger failed.
  const [asked, setConfirming] = useState<"here" | "backup" | null>(null);
  const qc = useQueryClient();
  const backupOn = useDesignPreview("hotel_backup");
  const active = useQuery({
    queryKey: ["trips", "active", tripId, vehicleID],
    queryFn: () => backend.savedTripActive(tripId, vehicleID),
    enabled: !inDemo(),
    retry: 0,
    placeholderData: keepPreviousData, // the panel stays while it is asked again for the picked truck
    staleTime: 30_000,
    // Cheap and read-only; refetches only while the page is visible.
    refetchInterval: 60_000,
  });
  const a = active.data;
  // What is here may be another truck's place and charge: nothing is offered on it.
  const waiting = trucks !== "ready" || active.isPlaceholderData;
  const prepared = a && a.kind === "multiday" && a.state === "active" ? (() => {
    const b = base();
    return b ? replanRequest(b, a) : null;
  })() : null;
  const backup = backupOn && prepared && a && !waiting ? (() => {
    const b = base();
    return b ? backupRequest(b, days, a) : null;
  })() : null;
  const run = useMutation({
    mutationKey: replanKey(opened),
    // Everything the answer belongs to is taken at the press: another trip may be here when it comes.
    mutationFn: async (p: { req: TripPlanMultidayRequest; fromDay: number; backup: ReturnType<typeof backupRequest>; base: TripPlanMultidayRequest; days: TripPlanMultidayDay[]; opened: number }) => {
      const resp = await orNoTruck(qc, () => backend.planTripMultiday(p.req));
      // A day of it could not be planned: the days on screen stay, and the reason stands here.
      const failed = failedOver(mergeReplan(p.days, p.fromDay, resp), p.fromDay - 1 + p.req.days.length, { days: p.days, total: resp.total });
      if (failed) throw failed;
      return { resp, opened: p.opened, days: p.days, base: p.base, fromDay: p.fromDay, sent: p.req, position: resp.from_position ?? a?.position ?? undefined, from: p.backup ? `leaving ${p.backup.name} with ${p.backup.soc}%` : undefined, mid: !p.backup && a?.phase !== "overnight" };
    },
    onSuccess: (answer) => {
      setConfirming(null);
      if (answer.position || answer.from) onPlanned(answer);
    },
  });
  // A question about a backup that is no longer on offer (the truck has left) is taken back for good. One that was answered stays until the
  // plan is here.
  if (asked === "backup" && !backup && !run.isPending) setConfirming(null);
  const confirming = run.isPending ? (run.variables.backup ? "backup" : "here") : asked;
  const shown = run.isPending ? run.variables.backup : backup;
  if (!a || a.kind !== "multiday" || a.state !== "active" || !a.current_day || !prepared) return null;
  const night = a.phase === "overnight" && !!a.next_day;
  const noPosition = !waiting && !a.position;
  const err = run.error ? planErrorCopy(run.error) : null;
  return (
    <section data-replan className="rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-3 text-sm" aria-label="Re-plan from here">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-neutral-200">
          {night
            ? `You're parked for the night; day ${a.next_day} of ${a.day_count} is next.`
            : `You're on day ${a.current_day} of ${a.day_count}.`}
        </p>
        {!confirming && (
          <div className="flex flex-wrap gap-2">
            {backup && (
              <button
                type="button"
                onClick={() => setConfirming("backup")}
                className="rounded-md border border-amber-500/40 px-3 py-1.5 text-xs text-amber-400 hover:bg-amber-500/10"
              >
                The charger here did not work
              </button>
            )}
            <button
              type="button"
              disabled={waiting || noPosition || planning}
              onClick={() => setConfirming("here")}
              className="rounded-md border border-emerald-700/50 bg-emerald-900/30 px-3 py-1.5 text-xs text-emerald-300 hover:bg-emerald-900/50 disabled:opacity-50"
            >
              Re-plan from here
            </button>
          </div>
        )}
      </div>
      {waiting && (trucks === "failed" ? (
        <p role="alert" className="mt-2 text-xs text-rose-300">
          Your trucks couldn&apos;t be loaded, so Rivolt can&apos;t re-plan from here.{" "}
          <button type="button" onClick={onRetryTrucks} className="underline underline-offset-2">Try again</button>
        </p>
      ) : (
        <p role="status" className="mt-2 text-xs text-neutral-400">Loading your truck…</p>
      ))}
      {noPosition && (
        <p className="mt-2 text-xs text-neutral-400">
          <span className="font-medium text-neutral-300">{NO_POSITION_TITLE}</span> {NO_POSITION_DETAIL}
        </p>
      )}
      {confirming && (
        <div className="mt-3 space-y-2" role="group" aria-label="Confirm re-plan">
          {confirming === "backup" && shown ? (
            <>
              <p className="text-neutral-300">
                Rivolt will plan day {shown.fromDay} from {shown.name}, leaving with {shown.soc}%. The original plan is kept for comparison.
              </p>
              {shown.short && <p className="text-xs text-amber-400">Your truck may not have enough charge to get there. Look for a closer charger first, or any outlet.</p>}
              <p className="text-xs text-neutral-400">Rivolt can&apos;t check whether {shown.name} is working or free. Drive there and charge first: the plan doesn&apos;t count that drive or the time and cost of that charge.</p>
            </>
          ) : <p className="text-neutral-300">
            Rivolt will plan the rest of {night ? "the trip" : "today"} from your truck&apos;s current location and charge ({Math.round(prepared.soc ?? 0)}%). The original plan is kept for comparison.
          </p>}
          {confirming === "here" && prepared.passed.length > 0 && (
            <p className="text-xs text-neutral-400">Stops you&apos;ve already passed are left out: {prepared.passed.join(", ")}.</p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={run.isPending || waiting || planning}
              onClick={() => {
                const p = confirming === "backup" ? backup : prepared;
                // The page may have been open for a while: a start that has passed is now.
                const start = new Date().toISOString();
                const b = base();
                if (p && b) run.mutate({ base: b, days, opened, req: confirming === "backup" && Date.parse(p.req.start_at ?? start) < Date.parse(start) ? { ...p.req, start_at: start } : p.req, fromDay: p.fromDay, backup: confirming === "backup" ? backup : null });
              }}
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              {run.isPending ? "Re-planning…" : "Re-plan"}
            </button>
            <button
              type="button"
              disabled={run.isPending}
              onClick={() => {
                run.reset();
                setConfirming(null);
              }}
              className="rounded-md border border-neutral-700 px-3 py-1.5 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {run.error instanceof NoTruckError ? <div className="mt-2"><NoTruckNotice error={run.error} /></div> : err && (
        <p role="alert" className="mt-2 text-xs text-rose-300">
          <span className="font-medium">{err.title}</span> {err.detail}
        </p>
      )}
    </section>
  );
}
