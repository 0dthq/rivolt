import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { backend } from "../lib/api";
import { useTripPlannerEnabled } from "../lib/config";
import { planState } from "../lib/plan";
import { useProPrompt } from "../lib/proPrompts";
import { readLastTrip } from "../plan/plannerHelpers";
import { Card } from "./ui";

// Now, for a connected truck with no history yet: the planner is what a new person can use at once. It goes once they hide it or have
// made a plan. The caller shows it only when there are no drives or charges, and passes the cards that go under it: they are held back
// until this one is decided, so none of them jumps down when it arrives.
export default function PlanOfferCard({ children }: { children?: ReactNode }) {
  const planner = useTripPlannerEnabled();
  const me = useQuery({ queryKey: ["auth", "me"], queryFn: () => backend.whoami(), staleTime: 5 * 60_000 });
  const { hidden, dismiss } = useProPrompt("plan_offer", me.data);
  const plan = planState(me.data).kind;
  const offer = planner && !!me.data && !hidden && plan !== "paused" && me.data.planner_pro_only !== true && readLastTrip() === null;
  // Trips saved on another device count as planned. An unreadable list shows nothing rather than a wrong offer.
  const saved = useQuery({ queryKey: ["savedTrips"], queryFn: () => backend.savedTripsList(), enabled: offer, retry: 0 });
  // The planner starts from the first of the owned vehicles, not from the one selected on Now, and fills the start from this same
  // answer; without a position it cannot, and the card does not say it will.
  const owned = useQuery({ queryKey: ["vehicles", "owned"], queryFn: backend.listOwnedVehicles, enabled: offer, staleTime: 5 * 60_000, retry: 0 });
  const truck = owned.data?.vehicles?.[0]?.rivian_vehicle_id;
  const start = useQuery({ queryKey: ["planStart", truck], queryFn: () => backend.planStart(truck!), enabled: offer && !!truck, staleTime: 30_000, retry: 0 });
  // A read that has failed once does not hold them: a shared read can go on being retried for several seconds.
  const waiting = (q: { isPending: boolean; failureCount: number }) => q.isPending && q.failureCount === 0;
  const deciding = (planner && waiting(me)) || (offer && (waiting(saved) || waiting(owned) || (!!truck && waiting(start))));
  // Once decided it stays decided: a failed read asked again must not take the cards under it away.
  const [decided, setDecided] = useState(false);
  if (!decided) {
    if (!deciding) setDecided(true);
    return null;
  }
  const card = offer && saved.data?.length === 0 && (
    <Card>
      <div data-plan-offer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-[min(240px,100%)] flex-1">
          <h2 className="text-base font-semibold text-neutral-100">{start.data?.position ? "Plan a trip from where your truck is" : "Plan your first trip"}</h2>
          <p className="mt-1 text-sm text-neutral-400">
            Pick a destination and see where to charge on the way.{plan === "trial" && " Included in your 30-day trial."}
          </p>
        </div>
        <div className="flex items-center gap-4">
          <button type="button" onClick={() => void dismiss()} className="text-xs text-neutral-400 hover:text-neutral-200">
            Hide this
          </button>
          <Link to="/trips/plan" className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500">
            Plan a trip
          </Link>
        </div>
      </div>
    </Card>
  );
  return (
    <>
      {card}
      {children}
    </>
  );
}
