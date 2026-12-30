import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { backend } from "../lib/api";
import { planState, type PlanState } from "../lib/plan";
import { loadPlanSurfaces, needsNotice, surfaces } from "../lib/planSurfaces";
import { Spinner } from "./ui";

// Asks for the state's chunks if whoami did not already bring them; "failed" when they would not come.
function useSurfaces(state: PlanState, needed: boolean, have: boolean): "ready" | "loading" | "failed" {
  const [settled, setSettled] = useState("");
  const want = needed && !have ? state.kind : "";
  useEffect(() => {
    if (!want) return;
    let live = true;
    void loadPlanSurfaces(state).then(() => live && setSettled(want));
    return () => void (live = false);
    // The state is a new object on every render; its kind is what decides the chunks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want]);
  return !want ? "ready" : settled === want ? "failed" : "loading";
}

export function PlanNotice() {
  const me = useQuery({ queryKey: ["auth", "me"], queryFn: () => backend.whoami(), staleTime: 5 * 60_000 });
  const state = planState(me.data);
  const needed = needsNotice(me.data);
  useSurfaces(state, needed, !!surfaces.Notice);
  const Notice = surfaces.Notice;
  // A banner that cannot be loaded is left out; the pages under it work without it.
  return needed && Notice ? <Notice /> : null;
}

// In place of a paused account's pages, so while its chunk is missing this says so and never shows the page instead.
export function PausedView({ state }: { state: Extract<PlanState, { kind: "paused" }> }) {
  const load = useSurfaces(state, true, !!surfaces.Paused);
  const Paused = surfaces.Paused;
  if (Paused) return <Paused state={state} />;
  if (load !== "failed") return <Spinner />;
  return (
    <section data-paused-view className="mx-auto max-w-xl space-y-3 py-6">
      <h1 className="text-lg font-medium text-neutral-100">Recording is paused</h1>
      <p className="text-sm text-neutral-300">This screen did not load. Check your connection and reload.</p>
      <button type="button" className="rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:border-neutral-500" onClick={() => window.location.reload()}>
        Reload
      </button>
    </section>
  );
}
