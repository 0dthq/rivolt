import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { backend } from "../lib/api";
import { useTripPlannerEnabled } from "../lib/config";
import { planState } from "../lib/plan";
import { useProPrompt } from "../lib/proPrompts";
import { readLastTrip } from "../plan/plannerHelpers";
import { Card } from "./ui";

// Now, for a connected truck with no history yet: the planner is what a new person can use at once. It goes once they hide it or have
// made a plan. The caller shows it only when there are no drives or charges.
export default function PlanOfferCard({ vehicleID }: { vehicleID: string }) {
  const planner = useTripPlannerEnabled();
  const me = useQuery({ queryKey: ["auth", "me"], queryFn: () => backend.whoami(), staleTime: 5 * 60_000 });
  const { hidden, dismiss } = useProPrompt("plan_offer", me.data);
  const plan = planState(me.data).kind;
  const offer = planner && !!me.data && !hidden && plan !== "paused" && me.data.planner_pro_only !== true && readLastTrip() === null;
  // Trips saved on another device count as planned. An unreadable list shows nothing rather than a wrong offer.
  const saved = useQuery({ queryKey: ["savedTrips"], queryFn: () => backend.savedTripsList(), enabled: offer, retry: 0 });
  // The planner fills the start from this same answer; without a position it cannot, and the card does not say it will.
  const start = useQuery({ queryKey: ["planStart", vehicleID], queryFn: () => backend.planStart(vehicleID), enabled: offer, staleTime: 30_000, retry: 0 });
  if (!offer || !saved.data || saved.data.length > 0 || start.isPending) return null;
  return (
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
}
