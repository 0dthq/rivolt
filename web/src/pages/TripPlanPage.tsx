import { restScroll } from "../plan/mapRest";
import { onPersonScrolls } from "../plan/personScrolls";
import "../styles/next-plan.css";
import { endpointColor, endpointGlow } from "../plan/endpointColors";
import { movableVia, moveVia, viaMoveLabel, viaPosition, viaRemoveLabel } from "../plan/reorderVias";
import { comparableSpend } from "../lib/planCost";
import { type OvernightOptions } from "../plan/days";
import { DEFAULT_OVERNIGHT_KW, HOOKUPS, type HookupId, KW_MAX, KW_MIN, clampKw, hookupById, hookupForKw, hookupNote } from "../plan/hookups";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { atHome, homeChip, savedPlaceChips, type PlaceChip } from "../plan/places";
import type { HomePoint } from "../plan/plannerHelpers";
import { PlanTabPanel, PlanTabs, usePlanTab, type PlanTabSpec } from "../plan/PlanTabs";
import { usePlanner } from "../plan/usePlanner";
import { NoTruckError } from "../plan/noTruck";
import { NoTruckNotice } from "../plan/NoTruckNotice";
import { freeTripName, nextDay, nextLocalOccurrence, NotPlannedError, planErrorCopy, relabelIfHome, saveErrorText, type Selection } from "../plan/plannerHelpers";
import { sameClock, wallOf, zoneShort, type DepartureClock } from "../plan/zones";
import { PlannerNetworks } from "../plan/PlannerNetworks";
import { RouteBar } from "../plan/RouteBarPanel";
import { countNonDefaultOptions, formatResultSummaryParts, geocodePlace, useRouteBarCollapse, EDIT_EVENT } from "../plan/routeBar";
import { PlanSelectionProvider } from "../plan/selection";
import { ReserveProvider, reservePct } from "../plan/reserve";
import { ConnectHint } from "../components/DemoBanner";
import { appPath, inDemo } from "../lib/demo";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { PlanVsActualSection } from "../components/PlanVsActual";
import { ApiError, backend, vehicleNeedsTeslaAdapter, type DemoTripPreset, type GeocodeResult, type SavedMultidayPlan, type SavedTrip, type TripPlan, type TripPlanMultidayDay, type TripRoute } from "../lib/api";
import { Card, ErrorBoundary, ErrorBox, Spinner } from "../components/ui";
import ConnectRivianPrompt from "../components/ConnectRivianPrompt";

import { AvoidToggles } from "../plan/AvoidToggles";
import { StopAdder } from "../plan/tripTypes";
import { multiDayFirst, suggestedTripName, tripSubtitle, tripTag } from "../plan/tripSubtitle";
import { isAIOff, useAIConsent } from "../lib/aiConsent";
import { SaveTripBar } from "../plan/SaveTripBar";
import { ChangedNote, EarlierVersions, RestoreNote } from "../plan/EarlierVersions";
import { SendToTruck } from "../plan/SendToTruck";
import { dayPlaces, forThisTruck, plannedEnds, plannedTripOf, tripStops, tripToSend, withBackupStop } from "../plan/sendTrip";
import { backupStart } from "../plan/replan";
import { MultidayResult } from "../plan/MultidayResult";
import { replanKey, ReplanFromHere } from "../plan/ReplanFromHere";
import { NextStopSwitch } from "../plan/NextStopSwitch";
import { ProNote, ProTag } from "../components/ProTag";
import { TripPlanResult } from "../plan/TripPlanResult";
import { withNight } from "../plan/stays";
import { ProLimitNotice } from "../components/ProLimitNotice";
import { TripShareSheet } from "../components/TripShareSheet";
import { TripReceiptSheet } from "../components/TripReceiptSheet";
import { receiptPossible } from "../lib/tripReceipt";
import { useDesignPreview, useTripShare } from "../lib/config";
import { proLimitOf, type ProLimit } from "../lib/proLimit";
import { usePinnedBar } from "../lib/usePinnedBar";
import { notReached } from "../plan/corrected";
import { Icon, addIcon, dateIcon, homeIcon, moveDownIcon, moveUpIcon, nextIcon, previousIcon, savedIcon, timeIcon } from "../icons";


// Preset destinations come from the user's saved favorites
// (settings.planner.favorites) now; the planner used to ship a
// hardcoded Texas list but that's wrong as soon as a user lives
// anywhere else.

// SearchNearContext is where the place searches look first: the chosen start when there is one, else the truck. It only ranks
// nearer places higher; a far exact name still comes back.
const SearchNearContext = createContext<{ lat: number; lon: number } | null>(null);

export default function TripPlanPage() {
  const { ownedQuery, routeBar, origin, destination, setOrigin, setDestination, extraStops, setExtraStops, overnightFlags, setOvernightFlags, optsFor, updateOvernight, targetSoc, setTargetSoc, plannedTargetRef, startingSoc, setStartingSoc, startSoc, lineSoc, autoStart, chargeLimit, driveMode, setDriveMode, hasAdapter, setHasAdapter, routePrefs, setRoutePrefs, departurePlanned, departureAt, setDepartureAt, departureClock, departureZone, leaves, startZone, zoneOf, vehicle, stateQuery, socLoading, profileQuery, currentPosition, home, favorites, saveAsFavorite, homeUnset, autoReplanAfterAddRef, replanAfterEdit, planMutation, adviceMutation, hasOvernightStops, multidayMutation, savedTripsQuery, loadedSnapshot, setLoadedSnapshot, multiday, multidaySnapshot, shownPlan, daysWith, replanBase, applyReplan, opened, activeTripId, saveTripMutation, undoId, saveIsOfOpenTrip, earlierVersions, unsavedChanges, restoreMutation, deleteTripMutation, loadSavedTrip, fireAdvice, departureOf, aiEnabled, planForm, onSubmit, hasResult, routeSummary, resultKey, needsStop, noPlanAfterReload } = usePlanner();
  const [planTab, setPlanTab] = usePlanTab();
  // A free account for which all trip planning is Pro: the Planner tab says so in place of the form (Saved still lists and deletes its trips).
  const plannerGated = useQuery({ queryKey: ["auth", "me"], queryFn: () => backend.whoami(), staleTime: 5 * 60_000 }).data?.planner_pro_only === true;
  // plan_v2 (preview): once a plan is shown the result takes over and the form folds to one summary line.
  const v2 = useDesignPreview("plan_v2");
  // plan_v2: the result is judged against the target it was planned with, so editing the field does not retint it before planning again.
  const plannedReserve = useMemo(() => reservePct(plannedTargetRef.current), [plannedTargetRef, resultKey]);
  const aiConsent = useAIConsent();
  // When a plan arrives, bring it into view. Phones: the map (or the multi-day result) up under the top bar so
  // it fills the space above the sheet's peek. Wide screens: only when the result starts well below the fold
  // (a multi-day trip under a tall form); a map or a result beside the form is already in sight. Focus is not moved (the results announcement keeps it).
  // The page is put there before the result is first painted: from the moment Edit can be pressed, nothing moves away under the finger. If something above
  // the map still changes its height in the first second (a banner), the page goes along, so what is on the screen stays where it is. A person who has
  // scrolled or typed since Plan was pressed, or moved the page since, keeps it where it is; an open form is left alone.
  const planning = planMutation.isPending || multidayMutation.isPending;
  const replanning = useIsMutating({ mutationKey: replanKey(opened) }) > 0;
  const askedAtRef = useRef<number | null>(null);
  const scrolledAtRef = useRef(0);
  // Where the page rested when a new plan was asked for over a folded result: a wide screen goes back there. Without plan_v2 a wide screen's
  // form never folds, so there is no such place.
  const pressedRef = useRef<number | null>(null);
  useEffect(() => onPersonScrolls(() => { scrolledAtRef.current = performance.now(); }), []);
  useEffect(() => {
    if (!planning && !replanning) return;
    askedAtRef.current = performance.now();
    pressedRef.current = v2 && hasResult && !document.querySelector("[data-plan-edit][aria-expanded='true']") ? window.scrollY : null;
  }, [planning, replanning]); // eslint-disable-line react-hooks/exhaustive-deps
  const openedPlan = !!(loadedSnapshot || (multidaySnapshot && !multidaySnapshot.replan));
  const openedPlanRef = useRef(openedPlan);
  openedPlanRef.current = openedPlan;
  useLayoutEffect(() => {
    if (!resultKey || planTab !== "planner") return;
    // A saved plan was opened, not asked for: what counts is from now on.
    const from = (openedPlanRef.current ? null : askedAtRef.current) ?? performance.now();
    askedAtRef.current = null;
    const pressed = openedPlanRef.current ? null : pressedRef.current;
    pressedRef.current = null;
    const start = performance.now();
    let frame = 0;
    let put: number | null = null; // where this effect left the page
    const look = () => {
      if (scrolledAtRef.current > from) return;
      const top = document.querySelector("[data-plan-edit][aria-expanded='true']") ? null : restScroll(v2); // null too while the form is open over the plan
      if (top !== null) {
        const el = document.querySelector("[data-plan-area='map']:not([data-empty]), [data-plan-wide]");
        const off = (y: number) => Math.abs(window.scrollY - y) > 1;
        if (put === null && window.innerWidth >= 1024 && el) {
          // The plan was asked for from here, to the result: the page is back, from the Plan button it went to meanwhile.
          if (pressed !== null) return window.scrollTo({ top: pressed, behavior: "instant" });
          const at = el.getBoundingClientRect().top;
          const under = document.querySelector("header.sticky")?.getBoundingClientRect().bottom ?? 0;
          if (at >= under && at < window.innerHeight * 0.7) return;
          // Its start is above the screen (Plan was pressed at the foot of a tall form): shown from the page's top, if it is in sight from there.
          if (at < under && at + window.scrollY < window.innerHeight * 0.7) return window.scrollTo({ top: 0, behavior: "instant" });
        }
        if (put !== null && off(put) && off(top)) return; // moved by a person, also by the iPhone's clock
        if (off(top)) window.scrollTo({ top, behavior: "instant" });
        put = window.scrollY;
      }
      if (performance.now() - start <= 1000) frame = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [resultKey, planTab, v2]);
  // A turned phone: the browser keeps the scroll position, but the map's place on the page has moved. A page that rested on the map rests on it again;
  // one scrolled elsewhere is left alone, and so is one with its form open.
  useEffect(() => {
    const wide = () => document.documentElement.clientWidth; // not innerWidth: a pinch zoom changes that in iPhone Safari
    let width = wide();
    let resting = false;
    let t = 0;
    let edited = 0;
    const onScroll = () => {
      if (t || wide() !== width) return; // the browser's own move on the turn
      const top = restScroll(v2);
      resting = top !== null && Math.abs(window.scrollY - top) <= 2;
    };
    // Edit unfolds the form above the map, or folds it, often without a scroll: look again once the page has its new layout.
    const onEdit = () => {
      window.clearTimeout(t);
      window.clearTimeout(edited);
      t = 0;
      resting = false;
      edited = window.setTimeout(onScroll, 100);
    };
    const onResize = () => {
      if (wide() === width) return;
      width = wide();
      window.clearTimeout(t);
      t = 0;
      if (!resting || window.innerWidth >= 1024 || !document.querySelector("[data-plan-bar][data-collapsed='true']")) return;
      t = window.setTimeout(() => {
        t = 0;
        window.scrollTo({ top: restScroll(v2) ?? window.scrollY, behavior: "auto" });
      }, 150);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    window.addEventListener(EDIT_EVENT, onEdit);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(edited);
      window.removeEventListener(EDIT_EVENT, onEdit);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, [v2]);
  // The form's pieces, laid out by the map-first route bar (RouteBar).
  const departureEl = <DeparturePicker value={departureAt} onChange={setDepartureAt} zone={startZone} named={departureZone} clock={departureClock} planned={departurePlanned} />;
  const targetSocEl = (
<label className="flex flex-col gap-1 text-sm">
              <span className="text-neutral-400">Target arrival SoC %</span>
              <input
                type="number"
                min={0}
                max={100}
                value={targetSoc}
                onChange={(e) => setTargetSoc(e.target.value)}
                className="rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-neutral-100 focus:border-neutral-500 focus:outline-hidden"
              />
            </label>
  );
  const driveModeEl = (
              <div role="radiogroup" aria-label="Drive mode" className="flex flex-col gap-1 text-sm">
                <span className="text-neutral-400">Drive mode</span>
                <div className="flex gap-1.5">
                  {([["EVERYDAY", "All-Purpose"], ["DISTANCE", "Conserve"]] as const).map(([v, l]) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={driveMode === v}
                      onClick={() => setDriveMode(v)}
                      className={`rounded-full border px-3 py-1.5 text-xs transition-colors ${driveMode === v ? "border-emerald-600/60 bg-emerald-600/15 text-emerald-200" : "border-neutral-700 text-neutral-300 hover:border-neutral-500"}`}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </div>
            );
  const needsAdapter = vehicleNeedsTeslaAdapter(profileQuery.data, vehicle?.model_year);
  const adapterEl = needsAdapter ? (

              <div className="flex flex-col gap-1 text-sm">
                <span className="text-neutral-400">Tesla NACS adapter</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={hasAdapter}
                  onClick={() => setHasAdapter((v) => !v)}
                  className={`flex items-center justify-between rounded-md border border-neutral-700 px-3 py-2 transition-colors ${
                    hasAdapter ? "bg-emerald-900/30" : "bg-neutral-900"
                  }`}
                >
                  <span className="text-neutral-300">{hasAdapter ? "Yes" : "No"}</span>
                  <span
                    className={`inline-flex h-5 w-9 items-center rounded-full px-0.5 transition-colors ${
                      hasAdapter ? "bg-emerald-600 justify-end" : "bg-neutral-700 justify-start"
                    }`}
                  >
                    <span className="inline-block h-4 w-4 rounded-full bg-white shadow-sm" />
                  </span>
                </button>
              </div>
            
  ) : null;
  const saved = savedPlaceChips(favorites, home);
  const pickDestination = (s: Selection) => setDestination(s ? relabelIfHome(s, home) : null);
  const fromEl = (
<LocationField
            heading="From"
            value={origin}
            onChange={(s) => setOrigin(s ? relabelIfHome(s, home) : null)}
            onSaveAsFavorite={saveAsFavorite}
            home={home}
            presets={[
              // At home the truck's position is Home, listed once.
              ...(currentPosition && !atHome(currentPosition, home)
                ? [{
                    key: "truck",
                    label: currentPosition.label,
                    lat: currentPosition.lat,
                    lon: currentPosition.lon,
                  }]
                : []),
              ...homeChip(home),
              ...saved,
            ]}
          />
  );
  const viaEl = (
<ViaStopList
            home={home}
            stops={extraStops}
            overnightFlags={overnightFlags}
            onRemove={(i) => {
              setExtraStops((prev) => prev.filter((_, j) => j !== i));
              setOvernightFlags((prev) => prev.filter((_, j) => j !== i));
            }}
            onMove={(i, dir) => {
              const m = moveVia(extraStops, overnightFlags, i, dir);
              setExtraStops(m.stops);
              setOvernightFlags(m.flags);
            }}
            onAdd={(stop) => {
              const labeled = relabelIfHome(stop, home);
              setExtraStops((prev) =>
                prev.some(
                  (s) =>
                    Math.abs(s.lat - labeled.lat) < 0.0005 &&
                    Math.abs(s.lon - labeled.lon) < 0.0005,
                )
                  ? prev
                  : [...prev, labeled],
              );
              setOvernightFlags((prev) => [...prev, false]);
            }}
          />
  );
  // Makes a place the night of a day: a new stop flagged as an overnight, or the existing stop at
  // that place. A listed charger's power (from a hotel pick) belongs to that night alone.
  const addOvernightStop = (stop: { lat: number; lon: number; label: string; l2Kw?: number; hookup?: HookupId; campground?: boolean; thenVia?: { lat: number; lon: number; label: string } }) => {
    const labeled = { ...relabelIfHome(stop, home) };
    const at = extraStops.findIndex(
      (s) => Math.abs(s.lat - labeled.lat) < 0.0005 && Math.abs(s.lon - labeled.lon) < 0.0005,
    );
    // Already a stop on the trip: it becomes the night. Else a new stop flagged as the night, and the fast charger after a hotel with
    // no charger as the plain stop the next day starts at.
    const next = withNight(extraStops, overnightFlags, labeled, stop.thenVia);
    setExtraStops(next.stops);
    setOvernightFlags(next.flags);
    // A place of your own starts as a J1772 station at 7.0 kW (you pick the hookup); a listed charger keeps its own power.
    const target = at >= 0 ? extraStops[at] : labeled;
    if (stop.hookup && stop.l2Kw !== undefined) updateOvernight(target, { l2Kw: stop.l2Kw, hookup: stop.hookup, campground: !!stop.campground }, false);
    else if (stop.l2Kw !== undefined) updateOvernight(target, { l2Kw: stop.l2Kw }, false);
    else updateOvernight(target, { l2Kw: DEFAULT_OVERNIGHT_KW, hookup: "j1772" }, false);
  };
  // Use from the result (a "Where to sleep" pick or the map popup): with the form folded away an
  // edit alone shows nothing, so the trip re-plans with the night at once. The demo can't re-plan.
  // One plan per tap (a double click must not spend the shared quota twice); the name shows while it plans.
  // A ref, not the pending flag: the second click of a double click lands before that renders.
  const [usingNight, setUsingNight] = useState<string | null>(null);
  const pickBusyRef = useRef(false);
  const submitBar = usePinnedBar<HTMLDivElement>();
  // The result on screen stays while the trip is planned again, also from the result itself (Re-plan now, a stop or a night added there), so the
  // page goes to the Plan button that shows it, and to the reason when it failed. Save plans too and says both at its own button.
  const planningHere = planning && !saveTripMutation.isPending;
  const planFailed = planMutation.error ?? multidayMutation.error;
  useEffect(() => {
    if (!hasResult || !(planningHere || (planFailed && !saveTripMutation.isPending && !(saveTripMutation.error instanceof NotPlannedError)))) return;
    const asked = performance.now();
    let frame = 0;
    let still = 0; // frames in a row with the button where it can be seen
    // One jump, once the form has unfolded (a frame can come first, then the button is still hidden). The browser may move the page again as the
    // form takes its room, so it looks for a few frames more. A person who moves the page keeps it.
    const look = () => {
      if (scrolledAtRef.current > asked) return;
      const el = document.querySelector(planFailed ? "[data-plan-submit-error]" : "[data-plan-submit]");
      const box = el?.getBoundingClientRect();
      if (el && box?.height) {
        const bottom = Math.min(document.querySelector("[data-plan-sheet]")?.getBoundingClientRect().top ?? window.innerHeight, window.innerHeight);
        if (box.top >= 64 && box.bottom <= bottom) still++;
        else {
          still = 0;
          el.scrollIntoView({ block: "center", behavior: "instant" });
        }
      }
      if (still < 10 && performance.now() - asked < 1000) frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [planningHere, planFailed]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (planning) return;
    pickBusyRef.current = false;
    setUsingNight(null);
  }, [planning]);
  const pickOvernightNow = (stop: Parameters<typeof addOvernightStop>[0]) => {
    if (planning || pickBusyRef.current) return;
    addOvernightStop(stop);
    if (inDemo()) return;
    pickBusyRef.current = true;
    setUsingNight(stop.label);
    replanAfterEdit();
  };
  const overnightsEl = (
    <OvernightList
      stops={extraStops}
      overnightFlags={overnightFlags}
      optsFor={optsFor}
      onChange={updateOvernight}
      onRemove={(i) => {
        setExtraStops((prev) => prev.filter((_, j) => j !== i));
        setOvernightFlags((prev) => prev.filter((_, j) => j !== i));
      }}
      onAdd={addOvernightStop}
      zoneOf={zoneOf}
      at={leaves ? Date.parse(leaves.at) : Date.now()}
    />
  );
  const toEl = (
<LocationField
            heading="To"
            value={destination}
            onChange={pickDestination}
            onSaveAsFavorite={saveAsFavorite}
            home={home}
            offerSetHome={homeUnset && !inDemo()}
            presets={[...homeChip(home), ...saved]}
          />
  );
  const planButtonEl = (
      <button
              type="submit"
              disabled={planMutation.isPending || multidayMutation.isPending || !origin || !destination}
              className="rounded-md bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-neutral-800 disabled:text-neutral-500"
            >
              {v2 && hasResult
                ? hasOvernightStops ? `Update ${overnightFlags.filter(Boolean).length + 1}-day plan` : "Update plan"
                : hasOvernightStops ? `Plan ${overnightFlags.filter(Boolean).length + 1}-day trip` : "Plan trip"}
            </button>
  );
  const planSpinnerEl = (planMutation.isPending || multidayMutation.isPending) && (
    <>
      <Spinner />
      {hasResult && usingNight && <span aria-hidden="true" className="text-xs text-neutral-400">Re-planning with {usingNight} as the night…</span>}
    </>
  );
  const planTipEl = (
      <span className="text-xs text-neutral-500">
              Tip: configure your charging settings in{" "}
              <a
                href={appPath("/settings?tab=charging")}
                className="underline hover:text-neutral-300"
              >
                Settings &rarr; Charging
              </a>{" "}
              to see accurate per-stop costs and membership savings.
            </span>
  );
  const moreCount = countNonDefaultOptions({
    viaStops: extraStops.filter((_, i) => !overnightFlags[i]).length,
    targetSoc,
    driveModeIsDefault: driveMode === "EVERYDAY",
    hasAdapter,
    avoidCount: [routePrefs.avoidTolls, routePrefs.avoidFerries, routePrefs.avoidHighways].filter(Boolean).length,
  });
  const formEl = (
    <SearchNearContext.Provider value={origin ? { lat: origin.lat, lon: origin.lon } : currentPosition}>
      {inDemo() ? (
        <DemoPresetPicker activeId={activeTripId} onOpen={loadSavedTrip} />
      ) : (
      <FormShell hasResult={hasResult} resultKey={resultKey} planning={planningHere} v2={v2} socLoading={socLoading && !lineSoc.trim()} summary={routeSummary} v2Summary={v2 ? formatResultSummaryParts({ ...routeBar, startingSoc: lineSoc, departureZone }, typeof stateQuery.data?.battery_level_pct === "number" ? stateQuery.data.battery_level_pct : null) : undefined}>
        {vehicle && (
          <p className="mb-3 text-xs text-neutral-500">
            Vehicle: <span className="font-mono">{vehicle.display_name || vehicle.rivian_vehicle_id}</span>
            {(ownedQuery.data?.vehicles?.length ?? 0) > 1 && <> · <Link to="/" className="underline underline-offset-2 hover:text-neutral-300">Pick another on Now</Link></>}
          </p>
        )}
        <form onSubmit={onSubmit} className="space-y-4" data-plan-form>
            <RouteBar
              from={fromEl}
              to={toEl}
              overnights={overnightsEl}
              onSwap={routeBar.swap}
              when={departureEl}
              soc={{
                value: startingSoc,
                live: typeof stateQuery.data?.battery_level_pct === "number" ? stateQuery.data.battery_level_pct : null,
                limit: chargeLimit,
                auto: autoStart,
                onChange: setStartingSoc,
              }}
              moreCount={moreCount}
              more={
                <>
                  {viaEl}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-4" data-plan-settings>
                    {targetSocEl}
                    {driveModeEl}
                    {adapterEl}
                  </div>
                  <AvoidToggles value={routePrefs} onChange={setRoutePrefs} />
                  {!inDemo() && <PlannerNetworks action={!vehicle || !origin || !destination || multiday ? "save" : hasResult ? "again" : "plan"} onSaved={() => { if (vehicle && origin && destination && !multiday) planForm().catch(() => undefined); }} />}
                  {planTipEl}
                </>
              }
              submit={
                <>
                  <div className="flex items-center gap-3" data-plan-submit ref={submitBar}>
                    {planButtonEl}
                    {planSpinnerEl}
                  </div>
                  {needsStop && <p role="alert" data-plan-needs-stop className="text-sm text-neutral-400">From and To are the same place. Add a stop to plan a round trip.</p>}
                  {noPlanAfterReload && <p role="alert" ref={bringIntoView} className="text-sm text-neutral-400">The page couldn&apos;t finish loading, so there is no plan yet. Your trip is still filled in.</p>}
                  {/* Right under the button that was pressed, not under the result area far below it; it stays in the flow when the button is pinned. */}
                  {(planMutation.error || multidayMutation.isError) && (
                    <div data-plan-submit-error>
                      {/* A save plans changed places first; with no result left on screen this is where it says that nothing was saved. */}
                      {!hasResult && saveTripMutation.error instanceof NotPlannedError && <p className="mb-2 text-xs text-red-400">The trip wasn&apos;t saved.</p>}
                      <PlanError error={planMutation.error ?? multidayMutation.error} overnight={!planMutation.error && hasOvernightStops} />
                    </div>
                  )}
                </>
              }
            />
        </form>
      </FormShell>
      )}
    </SearchNearContext.Provider>
  );
  const pvaEl = (
    <>
      <PlanVsActualSection trips={savedTripsQuery.data ?? []} highlightId={activeTripId} ready={savedTripsQuery.isSuccess} />
    </>
  );
  // The trip being shown, named for a Save that is one tap on the result.
  const defaultTripName = suggestedTripName(origin?.label, destination?.label, overnightFlags.filter(Boolean).length + 1);
  // By the list: a trip deleted on another device is not there to update.
  const activeTripName = savedTripsQuery.data?.find((t) => t.id === activeTripId)?.name ?? null;
  const savingName = saveTripMutation.variables?.name ?? "";
  // A save, an undo or a "bring back" is on its way, or what it would store is about to change.
  const busySaving = saveTripMutation.isPending || restoreMutation.isPending || planning || replanning;
  const openSaved = (t: SavedTrip) => {
    openingTrip(t.name);
    loadSavedTrip(t);
    setPlanTab("planner");
  };
  const changedEl = <ChangedNote error={saveTripMutation.error} busy={busySaving} onOpen={openSaved} onSaveNew={saveIsOfOpenTrip ? () => saveTripMutation.mutate({ name: freeTripName(savingName, savedTripsQuery.data ?? []), id: null }) : undefined} />;
  const onUndo = undoId ? () => restoreMutation.mutate(undoId) : undefined;
  const activeTrip = savedTripsQuery.data?.find((t) => t.id === activeTripId);
  // Filled in when there is no name yet, so Save is never a dead button with no hint why.
  const [tripName, setTripName, openingTrip] = useTripName(planTab, activeTrip?.id, activeTrip?.name, origin && destination ? defaultTripName : undefined);
  // How an Undo or a "Bring back" went: on both tabs, as Undo is.
  const restoreEl = (restoreMutation.data || restoreMutation.error) && <RestoreNote done={restoreMutation.data?.trip ?? null} error={restoreMutation.error} onOpen={openSaved} />;
  const bringBack = (id: string) => {
    if (!unsavedChanges || confirm("Bring this version back? Your changes since the last save will be lost.")) restoreMutation.mutate(id);
  };
  // The open saved trip's earlier versions. A trip past the free plan's cap is read-only.
  const versionsEl = activeTrip && !inDemo() && !activeTrip.read_only && earlierVersions.length > 0 && (
    <EarlierVersions versions={earlierVersions} name={activeTrip.name} busy={busySaving} onBringBack={bringBack} />
  );
  const savedEl = (
    <>
      <SavedTripsCard
        changedNote={<>{changedEl}{restoreEl}</>}
        savedName={saveTripMutation.isSuccess && !restoreMutation.data ? saveTripMutation.data.name : undefined}
        onUndo={onUndo}
        trips={savedTripsQuery.data ?? []}
        loading={savedTripsQuery.isLoading}
        activeId={activeTripId}
        name={tripName}
        onName={setTripName}
        canSave={!!origin && !!destination}
        saveDisabled={busySaving}
        onLoad={openSaved}
        readOnly={inDemo()}
        vehicleModel={vehicle?.model ?? ""}
        onDelete={(id) => deleteTripMutation.mutate(id)}
        onSave={(name, id) => saveTripMutation.mutate({ name, id })}
        saveError={proLimitOf(saveTripMutation.error) ? undefined : (saveErrorText(saveTripMutation.error, savingName) ?? undefined)}
        saveLimit={proLimitOf(saveTripMutation.error)}
        saveLimitTrip={savingName}
      />
    </>
  );
  const saveBarEl =
    hasResult && !inDemo() ? (
      <SaveTripBar
        defaultName={defaultTripName}
        activeName={activeTripName}
        saving={saveTripMutation.isPending || restoreMutation.isPending}
        planning={planning || replanning}
        error={proLimitOf(saveTripMutation.error) ? null : saveErrorText(saveTripMutation.error, savingName)}
        limit={proLimitOf(saveTripMutation.error)}
        limitTrip={savingName}
        savedName={saveTripMutation.isSuccess && saveIsOfOpenTrip ? saveTripMutation.data.name : null}
        otherSaved={saveTripMutation.isSuccess && !saveIsOfOpenTrip ? saveTripMutation.data.name : null}
        onSave={(name) => saveTripMutation.mutate({ name, id: activeTripName === name ? activeTripId : null })}
        onShowSaved={() => setPlanTab("saved")}
        onUndo={onUndo}
      >
        {activeTripId && <NextStopSwitch key={activeTripId} tripId={activeTripId} />}
        {changedEl}
        {restoreEl}
        {versionsEl}
      </SaveTripBar>
    ) : null;
  // "Send to truck" for one route: the trip, or one day of it. A simulated plan is of a sample truck and has none.
  const sendEl = (route: TripRoute | undefined, simulated: boolean | undefined, dayOf?: TripPlanMultidayDay) => {
    if (!route || simulated || !vehicle || inDemo()) return null;
    const made = plannedTripOf(route);
    if (!made) return null;
    const planned = { ...made, avoidAdapter: needsAdapter && made.avoidAdapter };
    const before = dayOf && multiday?.days.find((d) => d.index === dayOf.index - 1);
    const backup = before && backupStart(before, dayOf);
    const stops = tripStops(route, dayOf ? dayPlaces(dayOf) : planned.places);
    const night = before && dayPlaces(before).pop();
    const trip = tripToSend(backup && night ? withBackupStop(stops, night, { lat: backup.lat, lon: backup.lon, label: backup.name }) : stops, planned);
    return <SendToTruck key={JSON.stringify(trip)} vehicleID={vehicle.rivian_vehicle_id} vehicleName={vehicle.display_name || vehicle.model || "your truck"} trip={trip} planning={planning || replanning} planAgain={!forThisTruck(made, ownedQuery.data?.vehicles.length ?? 0)} />;
  };
  const daysEnds = plannedEnds(multiday?.days[0]?.plan.Routes?.[0], { origin, destination });
  const sendTripEl = !multiday ? sendEl(shownPlan?.Routes?.[0], shownPlan?.simulated) : null;
  // plan_v2: Save trip sits directly under the itinerary, inside the route card (and a phone's sheet); a multi-day plan has no single card, so it keeps it last.
  const saveInCard = v2 && !multiday && (shownPlan?.Routes.length ?? 0) > 0;
  const resultEl = (
    <>
      {!v2 && saveBarEl}
      {!v2 && sendTripEl}

      {multiday && (
        <div data-plan-wide data-plan-beside={inDemo() ? "" : undefined} className="space-y-3">
          {multidaySnapshot && activeTripId && !inDemo() && (
            <ReplanFromHere
              key={opened}
              tripId={activeTripId}
              vehicleID={vehicle?.rivian_vehicle_id}
              trucks={ownedQuery.data ? "ready" : ownedQuery.isFetching ? "loading" : "failed"}
              onRetryTrucks={() => void ownedQuery.refetch()}
              opened={opened}
              days={multidaySnapshot.response.days}
              base={replanBase}
              onPlanned={applyReplan}
              planning={planning}
            />
          )}
          {multidaySnapshot && !multidaySnapshot.replan && (
            <SnapshotBanner
              name={multidaySnapshot.name}
              updatedAt={multidaySnapshot.updatedAt}
              onReplan={() => {
                planForm().catch(() => undefined); // the failure shows from the mutation
              }}
              replanPending={planning}
            />
          )}
          <MultidayResult
            response={multiday}
            originLabel={daysEnds.origin?.label ?? ""}
            destLabel={daysEnds.destination?.label ?? ""}
            departureAt={daysWith?.at}
            onAddOvernight={pickOvernightNow}
            stays={daysWith?.stays}
            needsAdapter={needsAdapter}
            hasAdapter={hasAdapter}
            replan={multidaySnapshot?.replan}
            dayAction={(d) => sendEl(d.plan.Routes?.[0], multiday.simulated || d.plan.simulated, d)}
          />
        </div>
      )}

      {(() => {
        // Don't render the single-day card if the user just produced
        // a multi-day plan — the form's current state is multi-day.
        if (multiday) return null;
        const displayPlan = shownPlan;
        const displayAdvice = loadedSnapshot?.advice ?? adviceMutation.data;
        if (!displayPlan) return null;
        const ends = plannedEnds(displayPlan.Routes?.[0], { origin, destination });
        const leavesPlanned = departureOf(displayPlan);
        // The plan + advice shapes have evolved over releases; a
        // snapshot saved against an older schema can throw during
        // render. resetKey on activeTripId clears the boundary when
        // the user switches trips, and onReset drops the loaded
        // snapshot back to the live mutation path.
        return (
          <ErrorBoundary
            resetKey={activeTripId ?? "live"}
            onReset={() => setLoadedSnapshot(null)}
            fallback={(err, reset) => (
              <div
                role="alert"
                className="rounded-lg border border-rose-900 bg-rose-950/40 px-4 py-3 text-sm text-rose-200"
              >
                <div className="font-semibold">
                  {loadedSnapshot
                    ? "This saved trip can't be rendered"
                    : "Trip view crashed"}
                </div>
                <div className="mt-1 text-rose-300/80">
                  {loadedSnapshot
                    ? "Its snapshot is from an older version. Re-plan and re-save to refresh it."
                    : err.message}
                </div>
                <button
                  type="button"
                  onClick={reset}
                  className="mt-2 rounded-md bg-rose-800 px-2 py-1 text-xs font-medium text-white hover:bg-rose-700"
                >
                  {loadedSnapshot ? "Drop snapshot & re-plan" : "Dismiss"}
                </button>
              </div>
            )}
          >
            {loadedSnapshot && (
              <SnapshotBanner
                name={loadedSnapshot.name}
                updatedAt={loadedSnapshot.updatedAt}
                onReplan={() => {
                  planForm().catch(() => undefined);
                }}
                replanPending={planning}
              />
            )}
            <TripPlanResult
              plan={displayPlan}
              originLabel={ends.origin?.label ?? ""}
              destLabel={ends.destination?.label ?? ""}
              originPlace={ends.origin?.place}
              destPlace={ends.destination?.place}
              advice={displayAdvice}
              adviceLoading={adviceMutation.isPending}
              onAnalyze={() => fireAdvice(displayPlan)}
              aiEnabled={aiEnabled}
              aiOff={aiConsent.consent === false || isAIOff(adviceMutation.error)}
              adviceError={adviceMutation.error && !isAIOff(adviceMutation.error) ? (adviceMutation.error as Error).message : null}
              onPreviewStop={async (stop) => {
                if (!origin || !destination) return null;
                // The form names other places by now: a plan of those says nothing about a stop on this one.
                const made = plannedTripOf(displayPlan.Routes[0])?.places;
                const spots = (ps: { lat: number; lon: number }[]) => ps.map((p) => `${p.lat},${p.lon}`).join(";");
                if (made && spots(made) !== spots([origin, ...extraStops, destination])) return null;
                const target = targetSoc.trim() === "" ? undefined : Number(targetSoc);
                const vid = vehicle?.rivian_vehicle_id;
                const soc = startSoc;
                try {
                  const hypo = await backend.planTrip({
                    vehicle_id: vid,
                    starting_soc: soc,
                    origin_bearing: 0,
                    ...(leaves ? { depart_at: leaves.at, ...(leaves.local ? { depart_local: leaves.local } : {}) } : {}),
                    target_arrival_soc_percent: target,
                    drive_mode: driveMode || undefined,
                    has_adapter: hasAdapter,
                    pack_kwh:
                      typeof vehicle?.pack_kwh === "number" && vehicle.pack_kwh > 0
                        ? vehicle.pack_kwh
                        : undefined,
                    waypoints: [
                      { latitude: origin.lat, longitude: origin.lon, waypoint_type: "OTHER" },
                      ...extraStops.map((s) => ({
                        latitude: s.lat,
                        longitude: s.lon,
                        waypoint_type: "OTHER",
                      })),
                      { latitude: stop.lat, longitude: stop.lon, waypoint_type: "OTHER" },
                      { latitude: destination.lat, longitude: destination.lon, waypoint_type: "OTHER" },
                    ],
                  });
                  const r0 = displayPlan.Routes?.[0];
                  const r1 = hypo.Routes?.[0];
                  if (!r0 || !r1) return null;
                  const isCharger = (w: { WaypointType: string }) => {
                    const t = w.WaypointType.toLowerCase();
                    return t !== "origin" && t !== "destination" && t !== "waypoint" && t !== "other";
                  };
                  const origStops = r0.Waypoints.filter(isCharger);
                  const newStops = r1.Waypoints.filter(isCharger);
                  // Proximity threshold for "kept" vs "dropped/added".
                  // 25 mi covers reasonable lat/lon jitter Rivian
                  // sometimes shows for the same charging site
                  // across replans (entity IDs aren't always stable).
                  const PROX_MI = 25;
                  const distMi = (
                    a: { Latitude: number; Longitude: number },
                    b: { Latitude: number; Longitude: number },
                  ) => {
                    // Equirectangular approximation; fine at the
                    // 25-mi scale where lat/lon distortion is < 1%.
                    const toRad = (d: number) => (d * Math.PI) / 180;
                    const lat = ((a.Latitude + b.Latitude) / 2) * (Math.PI / 180);
                    const dx = (toRad(a.Longitude) - toRad(b.Longitude)) * Math.cos(lat);
                    const dy = toRad(a.Latitude) - toRad(b.Latitude);
                    return Math.sqrt(dx * dx + dy * dy) * 3958.8;
                  };
                  // Hungarian-flavoured matching but greedy is plenty
                  // for ~5-stop trips: pair each new stop with its
                  // nearest unused original if within threshold.
                  const usedOrig = new Set<number>();
                  let kept = 0;
                  const droppedNames: string[] = [];
                  for (const ns of newStops) {
                    let bestIdx = -1;
                    let bestD = Infinity;
                    for (let i = 0; i < origStops.length; i++) {
                      if (usedOrig.has(i)) continue;
                      const d = distMi(ns, origStops[i]);
                      if (d < bestD) {
                        bestD = d;
                        bestIdx = i;
                      }
                    }
                    if (bestIdx >= 0 && bestD <= PROX_MI) {
                      usedOrig.add(bestIdx);
                      kept++;
                    }
                  }
                  // Original stops with no match in the new plan = dropped.
                  for (let i = 0; i < origStops.length; i++) {
                    if (!usedOrig.has(i)) droppedNames.push(origStops[i].Name || "Stop");
                  }
                  const added = Math.max(0, newStops.length - kept);
                  // Substitution detection: a stop dropped AND the
                  // candidate appears as a charging stop in the new
                  // plan within proximity of the dropped one.
                  let substitutedFor = "";
                  if (droppedNames.length > 0) {
                    const droppedOriginals = origStops.filter((_, i) => !usedOrig.has(i));
                    const candidateNearby = newStops.find(
                      (ns) =>
                        distMi(ns, { Latitude: stop.lat, Longitude: stop.lon }) <= PROX_MI,
                    );
                    if (candidateNearby) {
                      const closestDropped = droppedOriginals
                        .map((d) => ({ d, dist: distMi(candidateNearby, d) }))
                        .sort((a, b) => a.dist - b.dist)[0];
                      if (closestDropped && closestDropped.dist <= 60) {
                        substitutedFor = closestDropped.d.Name || "a planned stop";
                      }
                    }
                  }
                  const c0 = displayPlan.costs?.[0];
                  const c1 = hypo.costs?.[0];
                  // A plan that doesn't get there has no time, arrival or cost to compare.
                  const lost0 = notReached(r0) || !r0.DestinationReached;
                  const lost1 = notReached(r1) || !r1.DestinationReached;
                  const short = lost0 || lost1;
                  // An unpriced side is not zero dollars: no cost delta then.
                  const spend0 = comparableSpend(c0);
                  const spend1 = comparableSpend(c1);
                  return {
                    delta_total_time_sec: short ? 0 : r1.TotalTripDurationSec - r0.TotalTripDurationSec,
                    delta_arrival_soc_pct: short ? 0 : r1.ArrivalSoC - r0.ArrivalSoC,
                    delta_stop_count: newStops.length - origStops.length,
                    delta_cost: short || spend0 == null || spend1 == null ? 0 : spend1 - spend0,
                    currency: c1?.currency || c0?.currency || "USD",
                    stops_kept: kept,
                    stops_dropped: droppedNames.length,
                    stops_added: added,
                    substituted_for: substitutedFor || undefined,
                    reach: !short ? undefined : !lost0 ? "breaks" : !lost1 ? "fixes" : "neither",
                  };
                } catch {
                  return null;
                }
              }}
              // The signed-out demo can't re-plan (that is a Rivian call), so it offers no way to add a stop.
              onAddStop={inDemo() ? undefined : (stop) => {
                const labeled = relabelIfHome(stop, home);
                setExtraStops((prev) => {
                  const dup = prev.some(
                    (s) =>
                      Math.abs(s.lat - labeled.lat) < 0.0005 &&
                      Math.abs(s.lon - labeled.lon) < 0.0005,
                  );
                  if (dup) return prev;
                  // Mark the next render's effect to fire a replan.
                  // queueMicrotask would race the React render cycle
                  // (mutationFn would still see the old extraStops);
                  // the autoReplanAfterAddRef flag below threads the
                  // intent through a useEffect so the mutation reads
                  // the post-render closure.
                  autoReplanAfterAddRef.current = true;
                  return [...prev, labeled];
                });
                setOvernightFlags((prev) => [...prev, false]);
              }}
              onAddOvernight={pickOvernightNow}
              needsAdapter={needsAdapter}
              hasAdapter={hasAdapter}
              departureAt={leavesPlanned.at}
              departZone={leavesPlanned.clock === "start" ? leavesPlanned.zone : undefined}
              adviceLast={v2}
              afterItinerary={saveInCard ? <>{saveBarEl}{sendTripEl}</> : undefined}
            />
          </ErrorBoundary>
        );
      })()}
      {/* plan_v2: Save trip follows the summary and itinerary instead of leading them. */}
      {v2 && !saveInCard && saveBarEl}
      {/* A trip stored without a plan has no Save here; what it held before is still one press away. */}
      {!hasResult && !planning && (versionsEl || restoreEl) && (
        <div data-plan-wide className="rounded-lg border border-neutral-800 bg-neutral-950/40 px-3 py-2">{restoreEl}{versionsEl}</div>
      )}
    </>
  );

  const tabs: PlanTabSpec[] = [
    { id: "planner", label: "Planner" },
    { id: "saved", label: "Saved", count: savedTripsQuery.data?.length },
    { id: "pva", label: "Plan vs actual" },
  ];
  return (
    <div data-plan-next>
      <ConnectRivianPrompt compact context="for routes that use your truck's real charge." />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-50">Trip planner</h1>
        <PlanTabs tabs={tabs} value={planTab} onChange={setPlanTab} />
      </div>
      <ProNote className="-mt-2 mb-4">Trip planning is part of Pro</ProNote>
      <PlanTabPanel tab="planner" active={planTab === "planner"}>
        {/* One selected stop for the whole result: the itinerary, the map and
            anything that follows the selection. A new plan clears it. */}
        <PlanSelectionProvider routeKey={resultKey}>
        <ReserveProvider value={v2 ? plannedReserve : null}>
        {plannerGated && !hasResult ? (
          <div data-planner-gated className="mx-auto max-w-xl py-6">
            <ProLimitNotice limit={{ code: "pro_required" }} feature="planner" hasSavedTrips={(savedTripsQuery.data?.length ?? 0) > 0} />
          </div>
        ) : (
        <div data-plan-split data-has-result={hasResult ? "true" : undefined} data-plan-v2={v2 ? "" : undefined}>
          {formEl}
          {resultEl}
          {!hasResult && (
            <EmptyMap text={planning ? (usingNight ? `Re-planning with ${usingNight} as the night…` : "Planning your route…") : "Your route and charging stops appear here."} />
          )}
          {planning && usingNight && <p role="status" className="sr-only">Re-planning with {usingNight} as the night</p>}
        </div>
        )}
        </ReserveProvider>
        </PlanSelectionProvider>
      </PlanTabPanel>
      <PlanTabPanel tab="saved" active={planTab === "saved"} className="space-y-6">
        {savedEl}
      </PlanTabPanel>
      <PlanTabPanel tab="pva" active={planTab === "pva"} className="space-y-6">
        {pvaEl}
      </PlanTabPanel>
    </div>
  );
}

// SAVED_SNAPSHOT_STALE_HOURS is when the "Replan against current
// conditions?" banner switches from informational to amber. Below
// this the snapshot is fresh enough that station availability,
// weather, and ETA haven't meaningfully drifted.
const SAVED_SNAPSHOT_STALE_HOURS = 6;

function SnapshotBanner({
  name,
  updatedAt,
  onReplan,
  replanPending,
}: {
  name: string;
  updatedAt: string;
  onReplan: () => void;
  replanPending: boolean;
}) {
  const ageMs = Date.now() - new Date(updatedAt).getTime();
  const ageH = ageMs / 3_600_000;
  const stale = !inDemo() && ageH > SAVED_SNAPSHOT_STALE_HOURS;
  const human =
    ageH < 1
      ? `${Math.max(1, Math.round(ageMs / 60_000))} min ago`
      : ageH < 24
        ? `${Math.round(ageH)}h ago`
        : `${Math.round(ageH / 24)}d ago`;
  return (
    <div
      className={`flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm ${
        stale
          ? "border-amber-900/60 bg-amber-950/30 text-amber-200/90"
          : "border-neutral-800 bg-neutral-900/60 text-neutral-300"
      }`}
    >
      <span>
        {inDemo() ? (
          <>
            Sample plan <span className="font-medium text-neutral-100">"{name}"</span>
          </>
        ) : (
          <>
            Showing saved snapshot <span className="font-medium text-neutral-100">"{name}"</span>{" "}
            from {human}
            {stale && " — charging stations, weather, and ETA may have drifted."}
          </>
        )}
      </span>
      {!inDemo() && (
        <button
          type="button"
          onClick={onReplan}
          disabled={replanPending}
          className="shrink-0 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-xs text-neutral-100 hover:border-neutral-500 disabled:opacity-50"
        >
          {replanPending ? "Re-planning…" : "Re-plan now"}
        </button>
      )}
    </div>
  );
}

// DemoPresetPicker: the public demo's planner. A handful of stored trips
// rendered by the real planner UI (route, stops, cost, arrival SoC); any
// other trip needs the visitor's own Rivian.
// EmptyMap: the map's place before there is a route. With plan_v2 it is left out on a phone (CSS), where a tall empty box only pushed the form down;
// the planning message is the spinner by the Plan button.
function EmptyMap({ text }: { text: string }) {
  const v2 = useDesignPreview("plan_v2");
  return (
    <div data-plan-area="map" data-empty="true" data-plan-empty-v2={v2 ? "" : undefined} aria-hidden>
      <div className="flex h-full items-center justify-center px-6 text-center text-sm text-neutral-500">{text}</div>
    </div>
  );
}

// FormShell: the classic card, or otherwise the compact route bar. On a
// phone the bar collapses to a one-line summary once there is a plan.
function FormShell({ hasResult, resultKey, planning, summary, v2Summary, v2, socLoading, children }: { hasResult: boolean; resultKey: unknown; planning: boolean; socLoading?: boolean; summary: string; v2Summary?: { route: string; facts: string; full: string }; v2?: boolean; children: React.ReactNode }) {
  const { collapsed, toggle, bodyId } = useRouteBarCollapse(hasResult, resultKey, planning);
  return (
    <div data-plan-bar data-collapsed={collapsed ? "true" : undefined} data-plan-bar-v2={v2 ? "" : undefined}>
      {hasResult && (
        <button
          type="button"
          data-plan-edit
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={toggle}
          className={`flex w-full items-center justify-between gap-3 text-left text-sm ${v2 ? "" : "lg:hidden"}`}
        >
          {v2 && v2Summary ? (
            // The places are the city only and may wrap; the departure and the charge stay whole, on the line or under it, never cut.
            // The dot before the facts sits in their left padding, which a line's first piece has outside the clipped box: a wrapped line starts without it.
            <span className="min-w-0 overflow-hidden text-neutral-100" title={v2Summary.full}>
              <span className="-ml-3 flex flex-wrap">
                <span className="pl-3 [overflow-wrap:anywhere]">{v2Summary.route}</span>
                <span className="relative whitespace-nowrap pl-3">
                  <span data-summary-dot className="absolute left-0 w-3 text-center">{"· "}</span>
                  <span>{v2Summary.facts}</span>
                  {/* Room for the charge while it loads: a second line that comes later would push every button below it down. */}
                  {socLoading && <span aria-hidden className="invisible"> · 88% charge now</span>}
                </span>
              </span>
            </span>
          ) : (
            <span className={`min-w-0 text-neutral-100 ${v2 ? "line-clamp-2 [overflow-wrap:anywhere]" : "truncate"}`}>{summary}</span>
          )}
          <span className={v2 ? "shrink-0 rounded-md border border-neutral-700 px-2.5 py-1 text-xs text-neutral-200" : "shrink-0 text-xs text-emerald-300"}>{collapsed ? "Edit" : "Done"}</span>
        </button>
      )}
      <div id={bodyId} data-plan-bar-body>{children}</div>
    </div>
  );
}

function DemoPresetPicker({ activeId, onOpen }: { activeId: string | null; onOpen: (t: SavedTrip) => void }) {
  const list = useQuery({ queryKey: ["demo", "trips"], queryFn: () => backend.demoTrips(), retry: 0, staleTime: 60 * 60_000 });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const open = async (p: DemoTripPreset) => {
    setBusy(p.id);
    setErr(null);
    try {
      const fetched = await backend.demoTripPlan(p.id);
      // The preset's geometry rides on the route unless the plan carries its own. A multi-day preset is
      // the planner's multi-day answer ({days, total}), which opens like a saved multi-day plan.
      const geometry = p.route_polyline;
      const days = (fetched as Partial<SavedMultidayPlan>).days;
      const plan: TripPlan | SavedMultidayPlan = Array.isArray(days)
        ? { kind: "multiday", days, total: (fetched as SavedMultidayPlan).total, ...((fetched as SavedMultidayPlan).simulated ? { simulated: true } : {}) }
        : geometry
          ? { ...(fetched as TripPlan), Routes: (fetched as TripPlan).Routes.map((r, i) => (i === 0 && !r.route_polyline ? { ...r, route_polyline: geometry } : r)) }
          : (fetched as TripPlan);
      const now = new Date().toISOString();
      onOpen({ id: p.saved_trip_id ?? p.id, name: p.name, inputs: p.inputs, plan, created_at: now, updated_at: now });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't load that trip.");
    } finally {
      setBusy(null);
    }
  };
  const trips = multiDayFirst(list.data?.trips ?? []);
  // /demo/trips/plan?preset=<id> (the sample-trip pages link here) opens that trip once the list is there.
  const presetParam = new URLSearchParams(useLocation().search).get("preset");
  const autoOpened = useRef(false);
  useEffect(() => {
    if (!presetParam || autoOpened.current || !list.data) return;
    const p = list.data.trips.find((x) => x.id === presetParam || x.saved_trip_id === presetParam);
    autoOpened.current = true;
    if (p) void open(p);
  }, [presetParam, list.data]);
  return (
    <div data-plan-bar>
      <p className="ui-label mb-1">Sample trips</p>
      <p className="mb-2 text-xs text-neutral-500">Sample trips planned for the demo truck.</p>
      {list.isLoading ? (
        <Spinner />
      ) : trips.length === 0 ? (
        <p className="text-xs text-neutral-500">No sample trips available right now.</p>
      ) : (
        <ul className="flex flex-wrap gap-2" data-testid="demo-presets">
          {trips.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => open(p)}
                disabled={busy != null}
                aria-pressed={p.id === activeId}
                className={`rounded-lg border px-3 py-2 text-left text-sm disabled:opacity-60 ${
                  p.id === activeId ? "border-emerald-600/60 bg-emerald-600/10" : "border-neutral-800 hover:border-neutral-600"
                }`}
              >
                <span className="flex flex-wrap items-center gap-x-2 text-neutral-100">
                  {p.name}
                  {tripTag(p.inputs) && (
                    <span className="rounded-sm bg-emerald-900/40 px-1.5 py-0.5 text-[11px] font-medium text-emerald-200">{tripTag(p.inputs)}</span>
                  )}
                  {tripTag(p.inputs) && <ProTag />}
                </span>
                <span className="block text-xs text-neutral-500">
                  {tripSubtitle(p.inputs)} · {Math.round(p.summary.distance_mi)} mi
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {err && <p className="mt-2 text-xs text-rose-400">{err}</p>}
      <div className="mt-2">
        <ConnectHint what="plan any trip, with your truck's pack and charge level" />
      </div>
    </div>
  );
}

// The Saved tab's name field. It is kept by the page: a tab's content is gone while another tab is open.
// A typed name is the person's: nothing is filled over it until they open a trip (`opening`) or clear the field. `tab` fills a cleared one again.
function useTripName(tab: string, id: string | undefined, saved: string | undefined, suggested: string | undefined) {
  const [name, setName] = useState("");
  const typed = useRef(false);
  useEffect(() => {
    if (!typed.current) setName(saved ?? suggested ?? "");
  }, [tab, id, saved, suggested]);
  const type = (to: string) => {
    typed.current = to !== "";
    setName(to);
  };
  const opening = (to: string) => {
    typed.current = false;
    setName(to);
  };
  return [name, type, opening] as const;
}

function SavedTripsCard({
  trips,
  loading,
  activeId,
  name,
  onName,
  canSave,
  saveDisabled,
  onLoad,
  onDelete,
  onSave,
  saveError,
  saveLimit,
  saveLimitTrip,
  readOnly = false,
  vehicleModel = "",
  changedNote,
  savedName,
  onUndo,
}: {
  readOnly?: boolean;
  vehicleModel?: string;
  changedNote?: React.ReactNode;
  // The trip was just saved, and what it held before can be brought back.
  savedName?: string;
  onUndo?: () => void;
  trips: SavedTrip[];
  loading: boolean;
  activeId: string | null;
  name: string;
  onName: (name: string) => void;
  canSave: boolean;
  saveDisabled: boolean;
  onLoad: (t: SavedTrip) => void;
  onDelete: (id: string) => void;
  onSave: (name: string, id: string | null) => void;
  saveError?: string;
  // The free plan's cap on saved trips was hit by a save (HTTP 402 with the limit).
  saveLimit?: ProLimit | null;
  saveLimitTrip?: string;
}) {
  const tripShare = useTripShare();
  // The receipt (an image made on the device) replaces the link: with the key on, Share opens it and the link sheet is not reachable from here.
  const receipt = useDesignPreview("trip_receipt");
  const [sharing, setSharing] = useState<SavedTrip | null>(null);
  const active = trips.find((t) => t.id === activeId) ?? null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    // If the typed name matches the active trip, treat as update;
    // otherwise as create-with-this-name (which can 409 — surface as
    // saveError).
    const matched = active && active.name === n ? active.id : null;
    onSave(n, matched);
  };
  return (
    <Card title="Saved trips" area="p-saved">
      {sharing && !receipt && <TripShareSheet trip={sharing} onClose={() => setSharing(null)} />}
      {sharing && receipt && <TripReceiptSheet trip={sharing} vehicleModel={vehicleModel} onClose={() => setSharing(null)} />}
      {loading ? (
        <Spinner />
      ) : trips.length === 0 ? (
        <p className="text-xs text-neutral-500">
          {readOnly
            ? "No sample trips here."
            : "No saved trips yet. Plan a route, then save it below so you can re-open or re-plan it later."}
        </p>
      ) : (
        <ul className="mb-4 space-y-1.5">
          {trips.map((t) => {
            const isActive = t.id === activeId;
            return (
              <li
                key={t.id}
                className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${
                  isActive
                    ? "border-emerald-700/60 bg-emerald-950/30"
                    : "border-neutral-800 bg-neutral-950/40"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onLoad(t)}
                  className="flex-1 text-left"
                >
                  <span className="text-neutral-100">{t.name}</span>
                  <span className="ml-2 text-xs text-neutral-500">
                    {tripSubtitle(t.inputs)}
                  </span>
                </button>
                {t.read_only && (
                  <span
                    data-trip-locked
                    title="Past the free plan's saved trips: you can open and delete it, and Pro lets you edit it"
                    className="shrink-0 rounded-full border border-neutral-700 px-2 py-0.5 text-[10px] uppercase tracking-wide text-neutral-400"
                  >
                    Pro to edit
                  </span>
                )}
                {!readOnly && (receipt ? receiptPossible(t.plan) : tripShare) && t.plan && (
                  <button
                    type="button"
                    onClick={() => setSharing(t)}
                    data-testid="trip-share-open"
                    aria-label={`Share "${t.name}"`}
                    className={receipt ? "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md px-2 text-sm text-neutral-300 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" : "shrink-0 text-xs text-neutral-400 hover:text-neutral-200"}
                  >
                    {receipt ? "Share" : "share"}
                  </button>
                )}
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => {
                      if (confirm(`Delete saved trip "${t.name}"?`)) onDelete(t.id);
                    }}
                    className="shrink-0 text-xs text-neutral-500 hover:text-neutral-300"
                  >
                    delete
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {readOnly ? (
        <ConnectHint what="save your own trips" />
      ) : (
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder={active ? `Update "${active.name}"` : "Save current trip as…"}
          className="flex-1 min-w-48 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 placeholder-neutral-600 focus:border-neutral-500 focus:outline-hidden"
        />
        <button
          type="submit"
          disabled={!canSave || saveDisabled || !name.trim() || (!!active?.read_only && active.name === name.trim())}
          className="rounded-md bg-neutral-800 px-3 py-1.5 text-sm text-neutral-100 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {active && active.name === name.trim() ? "Update" : "Save"}
        </button>
        {active?.read_only && active.name === name.trim() && (
          <span className="basis-full text-xs text-neutral-500">This trip is past the free plan's saved trips, so it is read-only: open it or delete it, or save it under a new name once you have room.</span>
        )}
      </form>
      )}
      {!readOnly && !canSave && (
        <p className="mt-2 text-xs text-neutral-600">
          Pick a From + To above (and optionally hit Plan trip) before saving.
        </p>
      )}
      {saveError && (
        <p className="mt-2 text-xs text-red-400">{saveError}</p>
      )}
      {changedNote}
      {savedName && onUndo && (
        <p role="status" className="mt-2 text-xs text-emerald-300">
          Saved as &ldquo;{savedName}&rdquo;.{" "}
          <button type="button" onClick={onUndo} disabled={saveDisabled} className="ml-1 underline hover:text-emerald-200 disabled:opacity-50">
            Undo
          </button>
        </p>
      )}
      {saveLimit && (
        <div className="mt-3">
          {saveLimitTrip && <p className="mb-1 text-xs text-neutral-300">{`“${saveLimitTrip}” wasn't saved.`}</p>}
          <ProLimitNotice limit={saveLimit} feature="saved-trips" />
        </div>
      )}
    </Card>
  );
}

// DeparturePicker splits the departure datetime into native date + time
// pickers and exposes "Now" / "+1h" / "Tomorrow 8am" presets. Stores the
// combined value as a datetime-local string ("" = depart now), read on the
// clock at the start (`zone`). `named` is that clock's short name when the
// viewer's reads differently, and then the row says whose time it is.
// `planned` says whether a plan was asked for with this start and this value:
// that date is planned, so it stays as shown when its zone is known later.
function DeparturePicker({
  value,
  onChange,
  zone,
  named,
  clock,
  planned,
}: {
  value: string;
  onChange: (v: string, clock?: DepartureClock) => void;
  zone?: string;
  named: string;
  clock: DepartureClock;
  planned: () => boolean;
}) {
  const v2 = useDesignPreview("plan_v2");
  const [date, time] = value.split("T");
  // A time picked with no date is for the next time the clock shows it. That guessed date follows the time (the hour, then the
  // minute) until the person picks a date or a preset, or the picker is opened anew (a saved trip, another tab).
  const guessed = useRef("");
  // What a preset or a guessed date was worked out from: another start, on another clock, works it out again.
  // `moment`: "+1h" is a moment, not a time read off a clock, so while the start's zone is not known it is kept on the viewer's.
  const worked = useRef<{ value: string; from: (zone?: string) => string; moment: boolean } | null>(null);
  const work = (from: (zone?: string) => string, moment = false) => {
    worked.current = { value: from(zone), from, moment };
    return worked.current.value;
  };
  const clockFor = (moment: boolean): DepartureClock => (moment && !zone ? "yours" : "start");
  // The value "+1h" set, so that its chip reads as chosen until another time is picked.
  const [plusHour, setPlusHour] = useState("");
  const tomorrow = () => `${nextDay(wallOf(Date.now(), zone).slice(0, 10))}T08:00`;
  useEffect(() => {
    const w = worked.current;
    if (!w || w.value !== value || (!w.moment && planned())) return;
    const wasGuess = guessed.current === value;
    const now = work(w.from, w.moment);
    if (wasGuess) guessed.current = now;
    if (value === plusHour) setPlusHour(now);
    if (now !== value || clockFor(w.moment) !== clock) onChange(now, clockFor(w.moment));
    // Only the start's clock changing asks for this, not a value the person picks.
  }, [zone]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (v: string, clock?: DepartureClock) => {
    guessed.current = "";
    onChange(v, clock);
  };
  const setDate = (d: string) => {
    worked.current = null;
    choose(d ? `${d}T${time || "08:00"}` : "");
  };
  const setTime = (t: string) => {
    if (date && value !== guessed.current) {
      worked.current = null;
      return onChange(`${date}T${t}`);
    }
    guessed.current = work((z) => nextLocalOccurrence(t, new Date(), z));
    onChange(guessed.current);
  };
  const presets: { label: string; build: () => string; on: boolean; moment?: boolean }[] = [
    {
      label: "+1h",
      build: () => {
        const at = Date.now() + 60 * 60 * 1000;
        const v = work((z) => wallOf(at, z), true);
        setPlusHour(v);
        return v;
      },
      on: !!value && value === plusHour,
      moment: true,
    },
    {
      label: "Tomorrow 8am",
      build: () => work((z) => `${nextDay(wallOf(Date.now(), z).slice(0, 10))}T08:00`),
      on: value === tomorrow(),
    },
  ];
  const whose = named && <span data-plan-when-clock className="text-xs text-neutral-400">{clock === "start" ? "start's time" : "your time"} ({named})</span>;
  // One compact chip row: Now, quick picks, then the exact date and time.
  return (
    <div data-plan-when-inner role="group" aria-label="Departure">
      <span className="ui-label">Departure</span>
      {/* plan_v2: the quick picks on one row and the exact date and time on the next, so a phone never leaves one chip alone on a line. */}
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-plan-when-picks={v2 ? "" : undefined}>
        <button type="button" aria-pressed={!value} data-plan-chip onClick={() => choose("")}>Now</button>
        {presets.map((p) => (
          <button key={p.label} type="button" data-plan-chip aria-pressed={p.on} onClick={() => choose(p.build(), clockFor(!!p.moment))}>
            {p.label}
          </button>
        ))}
        {!v2 && <DatePopover value={date || ""} onChange={setDate} />}
        {!v2 && <TimePopover value={time || ""} onChange={setTime} />}
        {!v2 && whose}
      </div>
      {v2 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-plan-when-exact>
          <DatePopover value={date || ""} onChange={setDate} />
          <TimePopover value={time || ""} onChange={setTime} />
          {whose}
        </div>
      )}
    </div>
  );
}

// useOutsideClick closes the popup when the user clicks anywhere
// outside the referenced element. Shared by DatePopover and TimePopover.
function useOutsideClick(
  ref: React.RefObject<HTMLElement | null>,
  onOutside: () => void,
  active: boolean,
) {
  useEffect(() => {
    if (!active) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [active, ref, onOutside]);
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DOW_LABELS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

// DatePopover renders a button showing the formatted date; clicking it
// opens a calendar grid styled to match the rest of the dark UI.
function DatePopover({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  useOutsideClick(containerRef, () => setOpen(false), open);

  const today = new Date();
  const selected = value ? parseLocalDate(value) : null;
  const initial = selected ?? today;
  const [viewYear, setViewYear] = useState(initial.getFullYear());
  const [viewMonth, setViewMonth] = useState(initial.getMonth());

  // Build a 6-week grid starting on Sunday. Days outside the view
  // month render dimmed so the grid stays a fixed 6×7 — no jitter
  // as the user pages between months.
  const firstOfMonth = new Date(viewYear, viewMonth, 1);
  const gridStart = new Date(firstOfMonth);
  gridStart.setDate(1 - firstOfMonth.getDay());
  const cells: Date[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    cells.push(d);
  }

  const isSameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  const label = selected
    ? selected.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" })
    : "Select date";
  // Opens on the chosen day's month: a preset or a saved trip can set a day in another month than the one last viewed.
  const toggle = () => {
    if (!open && selected) {
      setViewYear(selected.getFullYear());
      setViewMonth(selected.getMonth());
    }
    setOpen(!open);
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={toggle}
        className="flex items-center gap-2 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-neutral-100 hover:border-neutral-500 focus:outline-hidden"
      >
        <span className="text-neutral-500"><Icon svg={dateIcon} size={14} /></span>
        <span className={selected ? "" : "text-neutral-500"}>{label}</span>
      </button>
      {open && (
        <div className="absolute z-20 mt-1 w-72 rounded-md border border-neutral-700 bg-neutral-900 p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                const m = viewMonth - 1;
                if (m < 0) { setViewYear(viewYear - 1); setViewMonth(11); }
                else setViewMonth(m);
              }}
              className="rounded-sm px-2 py-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
              aria-label="Previous month"
            ><Icon svg={previousIcon} /></button>
            <span className="text-sm text-neutral-200">
              {MONTH_NAMES[viewMonth]} {viewYear}
            </span>
            <button
              type="button"
              onClick={() => {
                const m = viewMonth + 1;
                if (m > 11) { setViewYear(viewYear + 1); setViewMonth(0); }
                else setViewMonth(m);
              }}
              className="rounded-sm px-2 py-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
              aria-label="Next month"
            ><Icon svg={nextIcon} /></button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center text-xs" data-keep-grid>
            {DOW_LABELS.map((d) => (
              <div key={d} className="py-1 text-neutral-500">{d}</div>
            ))}
            {cells.map((d) => {
              const inMonth = d.getMonth() === viewMonth;
              const isToday = isSameDay(d, today);
              const isSelected = selected && isSameDay(d, selected);
              return (
                <button
                  key={formatLocalDate(d)}
                  type="button"
                  aria-pressed={!!isSelected}
                  onClick={() => {
                    onChange(formatLocalDate(d));
                    setOpen(false);
                  }}
                  className={`rounded py-1.5 text-sm transition-colors ${
                    isSelected
                      ? "bg-emerald-700 text-emerald-50"
                      : inMonth
                        ? "text-neutral-200 hover:bg-neutral-800"
                        : "text-neutral-600 hover:bg-neutral-800"
                  } ${isToday && !isSelected ? "ring-1 ring-neutral-600" : ""}`}
                >
                  {d.getDate()}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex justify-between border-t border-neutral-800 pt-2">
            <button
              type="button"
              onClick={() => { onChange(formatLocalDate(new Date())); setOpen(false); }}
              className="text-xs text-neutral-400 hover:text-neutral-100"
            >Today</button>
            {value && (
              <button
                type="button"
                onClick={() => { onChange(""); setOpen(false); }}
                className="text-xs text-neutral-500 hover:text-neutral-300"
              >Clear</button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// TimePopover renders a button with the formatted time; clicking it
// opens hour/minute scrollers in a popup styled like the rest of the UI.
function TimePopover({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  useOutsideClick(containerRef, () => setOpen(false), open);

  const [hh, mm] = value ? value.split(":") : ["", ""];
  const pad = (n: number) => String(n).padStart(2, "0");
  // Every 5 minutes, plus the chosen minute when it is between two of those ("+1h" keeps the clock's own minute).
  const minutes = Array.from({ length: 12 }, (_, i) => pad(i * 5));
  if (mm && !minutes.includes(mm)) minutes.push(mm);
  minutes.sort();
  const label = value
    ? new Date(`2000-01-01T${value}`).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "Time";

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-neutral-100 hover:border-neutral-500 focus:outline-hidden"
      >
        <span className="text-neutral-500"><Icon svg={timeIcon} size={14} /></span>
        <span className={value ? "" : "text-neutral-500"}>{label}</span>
      </button>
      {open && (
        <div className="absolute z-20 mt-1 flex gap-2 rounded-md border border-neutral-700 bg-neutral-900 p-2 shadow-lg">
          <ScrollColumn
            options={Array.from({ length: 24 }, (_, i) => pad(i))}
            selected={hh}
            onSelect={(h) => onChange(`${h}:${mm || "00"}`)}
            label="Hour"
          />
          <ScrollColumn
            options={minutes}
            selected={mm}
            onSelect={(m) => onChange(`${hh || pad(new Date().getHours())}:${m}`)}
            label="Min"
          />
        </div>
      )}
    </div>
  );
}

function ScrollColumn({
  options,
  selected,
  onSelect,
  label,
}: {
  options: string[];
  selected: string;
  onSelect: (v: string) => void;
  label: string;
}) {
  // Opens with the chosen value in the middle of the list. Moves the list only, never the page.
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    const chosen = list?.querySelector<HTMLElement>("[aria-pressed='true']");
    if (list && chosen) list.scrollTop = chosen.offsetTop - list.offsetTop - (list.clientHeight - chosen.offsetHeight) / 2;
  }, []);
  return (
    <div className="flex flex-col items-center">
      <div className="mb-1 text-xs text-neutral-500">{label}</div>
      <div ref={listRef} role="group" aria-label={label} className="h-40 w-12 overflow-y-auto rounded-sm border border-neutral-800">
        {options.map((opt) => (
          <button
            key={opt}
            type="button"
            aria-pressed={opt === selected}
            onClick={() => onSelect(opt)}
            className={`block w-full px-2 py-1 text-sm tabular-nums transition-colors ${
              opt === selected
                ? "bg-emerald-700 text-emerald-50"
                : "text-neutral-300 hover:bg-neutral-800"
            }`}
          >
            {opt}
          </button>
        ))}
      </div>
    </div>
  );
}

// formatLocalDate / parseLocalDate avoid the UTC interpretation that
// `new Date("YYYY-MM-DD")` triggers (which can shift the day on the
// user's tz). Always work in local time for the date portion.
function formatLocalDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function parseLocalDate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// LocationField is a single Origin or Destination row: shows the
// current selection's label, a typeahead search, and preset
// buttons. No raw lat/lon visible.
function LocationField({
  heading,
  value,
  onChange,
  presets,
  onSaveAsFavorite,
  home,
  offerSetHome,
}: {
  heading: string;
  value: Selection;
  onChange: (s: Selection) => void;
  presets: PlaceChip[];
  home?: HomePoint | null;
  offerSetHome?: boolean;
  onSaveAsFavorite?: (s: { lat: number; lon: number; label: string }) => void;
}) {
  const v2 = useDesignPreview("plan_v2");
  // One compact row: a coloured node, the place (or the search), presets below.
  return (
    <div data-plan-field data-heading={heading} role="group" aria-label={heading}>
      <span data-plan-dot aria-hidden style={v2 ? { background: endpointColor(heading === "To" ? "end" : "start"), boxShadow: endpointGlow(endpointColor(heading === "To" ? "end" : "start")) } : undefined} />
      <div data-plan-field-main>
        {value ? (
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
            <span className="pt-value min-w-0 max-w-full truncate text-neutral-100">{value.label === "Home" ? <><span className="mr-1 inline-flex align-text-bottom"><Icon svg={homeIcon} size={14} /></span>Home</> : value.label}</span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
              {onSaveAsFavorite && value.label !== "Home" && (
                <button type="button" onClick={() => onSaveAsFavorite(value)} className={v2 ? "text-neutral-500 hover:text-amber-300 focus-visible:text-amber-300 active:text-amber-300" : "text-amber-400 hover:text-amber-200"} title="Save this place as a one-tap preset" aria-label={`Save place: ${value.label}, as a favorite`}>
                  <Icon svg={savedIcon} /> save place
                </button>
              )}
              <button type="button" onClick={() => onChange(null)} aria-label={`Clear ${heading}`} className="text-neutral-400 hover:text-neutral-200">
                clear
              </button>
            </span>
          </div>
        ) : (
          <LocationSearch
            placeholder={`${heading} — city or address`}
            onSelect={(r) => onChange({ lat: r.latitude, lon: r.longitude, label: formatGeocode(r), place: geocodePlace(r) })}
            home={home}
            onHome={(p) => onChange({ lat: p.lat, lon: p.lon, label: p.label, place: p.label })}
          />
        )}
        {!value && (presets.length > 0 || offerSetHome) && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {offerSetHome && (
              <Link to={appPath("/settings#home")} className="self-center text-xs text-neutral-400 underline hover:text-neutral-200">Set home</Link>
            )}
            {presets.map((p) => (
              // Keyed by the place, never by its name: two places of one name under one key left copies behind.
              <button key={p.key} type="button" data-plan-chip data-home={p.home ? "true" : undefined} onClick={() => onChange({ lat: p.lat, lon: p.lon, label: p.label, place: p.label })}>
                {p.home ? <Icon svg={homeIcon} size={14} /> : null}{p.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// The search box waits for a pause in typing and for three characters before it asks the server (20 searches a minute per person).
const GEOCODE_DEBOUNCE_MS = 300;
const GEOCODE_MIN_CHARS = 3;

export function geocodeErrorText(error: unknown): string {
  return error instanceof ApiError && error.status === 429 ? "Too many searches, wait a moment" : "Place search is unavailable right now";
}

// LocationSearch is a debounced typeahead over /api/geocode. Emits
// the selected GeocodeResult upward; the parent decides what to do
// with it. Internal text state is kept here so the parent doesn't
// have to wire it; clearing happens on selection.
function LocationSearch({
  placeholder,
  onSelect,
  home,
  onHome,
}: {
  placeholder: string;
  onSelect: (r: GeocodeResult) => void;
  home?: HomePoint | null;
  onHome?: (p: PlaceChip) => void;
}) {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), GEOCODE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  const near = useContext(SearchNearContext);
  // Rounded to ~1 km so the cache key doesn't change with every GPS fix.
  const nearKey = near ? `${near.lat.toFixed(2)},${near.lon.toFixed(2)}` : "";
  const results = useQuery({
    queryKey: ["geocode", debounced, nearKey],
    queryFn: ({ signal }) => backend.geocode(debounced, 8, near ?? undefined, signal),
    enabled: debounced.trim().length >= GEOCODE_MIN_CHARS,
    staleTime: 5 * 60 * 1000,
    // A 429 is the server's answer, not a blip: asking again only spends more of the limit. Other failures get one retry.
    retry: (failureCount, error) => !(error instanceof ApiError && error.status === 429) && failureCount < 1,
  });

  // Pending: either debounce hasn't fired yet or query is in flight.
  const pending = query !== debounced || results.isFetching;

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const items = results.data ?? [];
  const showDropdown = open && query.trim().length >= GEOCODE_MIN_CHARS;
  // Typing "home" finds the set home first, before anything the search says.
  const homeHit = onHome && "home".startsWith(query.trim().toLowerCase()) ? homeChip(home)[0] : undefined;

  return (
    <div className="relative" ref={containerRef}>
      <div className="relative">
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          placeholder={placeholder}
          className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 pr-8 text-neutral-100 focus:border-neutral-500 focus:outline-hidden"
        />
        {pending && query.trim().length >= GEOCODE_MIN_CHARS && (
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2">
            <Spinner />
          </span>
        )}
      </div>
      {showDropdown && (items.length > 0 || homeHit ? (
        <ul className="absolute left-0 right-0 top-[calc(100%+2px)] z-10 max-h-64 overflow-y-auto rounded-md border border-neutral-700 bg-neutral-900 shadow-lg">
          {homeHit && (
            <li key="home">
              <button
                type="button"
                data-search-home
                onClick={() => {
                  onHome!(homeHit);
                  setQuery("");
                  setOpen(false);
                }}
                className="block w-full px-3 py-2 text-left hover:bg-neutral-800"
              >
                <div className="text-neutral-100">{homeHit.label}</div>
                <div className="text-xs text-neutral-500">Your saved home</div>
              </button>
            </li>
          )}
          {items.map((r) => (
            <li key={`${r.latitude},${r.longitude}`}>
              <button
                type="button"
                onClick={() => {
                  onSelect(r);
                  setQuery("");
                  setOpen(false);
                }}
                className="block w-full px-3 py-2 text-left hover:bg-neutral-800"
              >
                <div className="text-neutral-100">{r.name}</div>
                <div className="text-xs text-neutral-500">
                  {[r.admin1, r.country].filter(Boolean).join(", ")}
                  {r.ev_charging && <> · EV charging</>}
                  {typeof r.population === "number" && r.population > 0 && (
                    <> · pop. {r.population.toLocaleString()}</>
                  )}
                </div>
              </button>
            </li>
          ))}
        </ul>
      ) : !pending && results.isFetched ? (
        <div className="absolute left-0 right-0 top-[calc(100%+2px)] z-10 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs text-neutral-500 shadow-lg">
          {results.isError ? geocodeErrorText(results.error) : "No results"}
        </div>
      ) : null)}
    </div>
  );
}

function formatGeocode(r: GeocodeResult): string {
  return [r.name, r.admin1, r.country].filter(Boolean).join(", ");
}

// The form is taller than a phone: a note under the Plan button has to be brought to the eye. One function, so it runs when the note appears.
const bringIntoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "center" });

// The scroll below stops with the message above the phone's tab bar, not behind it.
const PLAN_ERROR_CLEAR = "scroll-mb-[calc(4.5rem+env(safe-area-inset-bottom))] md:scroll-mb-4";

// PlanError is the inline failure under the form, scrolled into view because on
// a phone the result area starts below the fold.
// `overnight` is true when the refused plan had an overnight: only then does the pro_entry note tell the person to remove it.
export function PlanError({ error, overnight = false }: { error: unknown; overnight?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [error]);
  const limit = proLimitOf(error);
  // A free account's multi-day plan, overnight or re-plan (HTTP 402): why, what stays free, and the way to Pro.
  if (limit) {
    return (
      <div ref={ref} className={PLAN_ERROR_CLEAR}>
        <ProLimitNotice limit={limit} feature="planner" overnight={overnight} />
      </div>
    );
  }
  if (error instanceof NoTruckError) {
    return (
      <div ref={ref} className={PLAN_ERROR_CLEAR}>
        <NoTruckNotice error={error} />
      </div>
    );
  }
  const { title, detail } = planErrorCopy(error);
  return (
    <div ref={ref} className={PLAN_ERROR_CLEAR}>
      <ErrorBox title={title} detail={detail} />
    </div>
  );
}

// OvernightList is the nights of the trip, in the route bar so adding one needs no
// digging: each has its own stop, leave time, charger and charge cap.
function OvernightList({
  stops,
  overnightFlags,
  optsFor,
  onChange,
  onRemove,
  onAdd,
  zoneOf,
  at,
}: {
  stops: NonNullable<Selection>[];
  overnightFlags: boolean[];
  optsFor: (s: { lat: number; lon: number }) => OvernightOptions;
  onChange: (s: { lat: number; lon: number }, patch: Partial<OvernightOptions>) => void;
  onRemove: (i: number) => void;
  onAdd: StopAdder;
  zoneOf: (s: { lat: number; lon: number }) => string | undefined;
  // About when the trip is, to compare the clocks of a night and the viewer.
  at: number;
}) {
  const v2 = useDesignPreview("plan_v2");
  const [adding, setAdding] = useState(false);
  const nights = stops.map((stop, i) => ({ stop, i })).filter((x) => overnightFlags[x.i]);
  const fieldCls = "rounded-sm border border-neutral-700 bg-neutral-900 px-2 py-0.5 text-neutral-200 tabular-nums";
  return (
    <div data-plan-overnights className="space-y-2">
      {nights.length === 0 && !adding && (
        <p className="text-xs text-neutral-400">
          {v2 ? "More than a day? Add a night and each day is planned." : "Going further than a day? Add an overnight and Rivolt plans each day, including charging while you sleep."}
        </p>
      )}
      {nights.map(({ stop, i }, n) => {
        const o = optsFor(stop);
        return (
          <div key={i} data-overnight-stop className="space-y-2 rounded-lg border border-neutral-800 bg-neutral-950/40 px-3 py-2 text-sm">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-neutral-500">Night {n + 1}:</span>
              <span className="flex-1 text-neutral-100">{stop.label}</span>
              <button
                type="button"
                onClick={() => onRemove(i)}
                aria-label={`Remove night ${n + 1}`}
                className="shrink-0 text-xs text-neutral-500 hover:text-neutral-300"
              >
                remove
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-neutral-300">
              <label className="flex items-center gap-1.5">
                <span className="text-neutral-400">Leave next morning at</span>
                <input
                  type="time"
                  value={o.until}
                  onChange={(e) => onChange(stop, { until: e.target.value || "08:00" })}
                  className={fieldCls}
                />
                {!sameClock(at, zoneOf(stop), undefined) && <span className="text-neutral-400">{o.campground ? "campground time" : "hotel time"} ({zoneShort(at, zoneOf(stop))})</span>}
              </label>
              <label className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
                <span className="text-neutral-400">Hookup at the stop</span>
                <select
                  value={o.hookup ?? hookupForKw(o.l2Kw)}
                  onChange={(e) => {
                    const h = hookupById(e.target.value);
                    if (h) onChange(stop, { hookup: h.id, l2Kw: h.kw });
                  }}
                  className={`${fieldCls} w-full min-w-0 sm:w-auto sm:max-w-xs`}
                >
                  {HOOKUPS.map((h) => (
                    <option key={h.id} value={h.id}>{h.label}</option>
                  ))}
                </select>
              </label>
              {o.l2Kw > 0 && (
                <label className="flex items-center gap-1.5">
                  <span className="text-neutral-400">Planned power</span>
                  <input
                    type="number"
                    min={hookupById(o.hookup)?.min ?? KW_MIN}
                    max={hookupById(o.hookup)?.max ?? KW_MAX}
                    step={0.1}
                    value={o.l2Kw}
                    onChange={(e) => onChange(stop, { l2Kw: clampKw(Number(e.target.value), o.hookup) })}
                    aria-label="Planned power in kW"
                    className={`w-16 ${fieldCls}`}
                  />
                  <span className="text-neutral-400">kW</span>
                </label>
              )}
              <label className="flex items-center gap-1.5">
                <span className="text-neutral-400">Charge up to</span>
                <input
                  type="number"
                  min={50}
                  max={100}
                  step={5}
                  value={o.maxSocPct}
                  onChange={(e) => onChange(stop, { maxSocPct: Number(e.target.value) || 80 })}
                  className={`w-16 ${fieldCls}`}
                />
                <span className="text-neutral-400">%</span>
              </label>
            </div>
            <p data-hookup-note className="text-xs text-neutral-500">
              {hookupNote(o.hookup ?? hookupForKw(o.l2Kw), o.l2Kw)}{" "}
              {o.l2Kw > 0 ? `Charging is capped at ${o.maxSocPct}% for the hours you're parked.` : ""} Pick from the map to use a stay's listed charger.
            </p>
          </div>
        );
      })}
      {adding ? (
        <div className="rounded-lg border border-neutral-800 bg-neutral-950/40 px-3 py-2">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs text-neutral-400">Where will you stop for the night?</span>
            <button type="button" onClick={() => setAdding(false)} className="text-xs text-neutral-500 hover:text-neutral-300">
              cancel
            </button>
          </div>
          <LocationSearch
            placeholder="Search city or place…"
            onSelect={(r) => {
              onAdd({ lat: r.latitude, lon: r.longitude, label: formatGeocode(r) });
              setAdding(false);
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="rounded-md border border-neutral-700 px-3 py-1.5 text-xs text-neutral-200 hover:border-neutral-500"
        >
          <Icon svg={addIcon} /> Add an overnight
        </button>
      )}
    </div>
  );
}

function ViaStopList({
  stops,
  overnightFlags,
  onRemove,
  onMove,
  onAdd,
  home,
}: {
  home: HomePoint | null;
  stops: NonNullable<Selection>[];
  overnightFlags: boolean[];
  onRemove: (i: number) => void;
  onMove: (i: number, dir: -1 | 1) => void;
  onAdd: StopAdder;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-2">
      {stops.map((stop, i) => overnightFlags[i] ? null : (() => {
        const { n, total } = viaPosition(overnightFlags, i);
        return (
        <div
          key={i}
          className="flex flex-wrap items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-950/40 px-3 py-2 text-sm"
        >
          <span className="shrink-0 text-neutral-500">Via:</span>
          <span className="flex-1 text-neutral-100">{stop.label}</span>
          {([-1, 1] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              disabled={movableVia(overnightFlags, i, dir) < 0}
              onClick={() => onMove(i, dir)}
              aria-label={viaMoveLabel(stop.label, n, total, dir)}
              className="shrink-0 rounded px-1.5 py-0.5 text-xs text-neutral-400 hover:text-neutral-200 disabled:opacity-30"
            >
              <Icon svg={dir < 0 ? moveUpIcon : moveDownIcon} />
            </button>
          ))}
          <button
            type="button"
            onClick={() => onRemove(i)}
            aria-label={viaRemoveLabel(stop.label, n)}
            className="shrink-0 text-xs text-neutral-500 hover:text-neutral-300"
          >
            remove
          </button>
        </div>
        );
      })())}
      {adding ? (
        <div className="rounded-lg border border-neutral-800 bg-neutral-950/40 px-3 py-2">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs text-neutral-400">Add a stop</span>
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="text-xs text-neutral-500 hover:text-neutral-300"
            >
              cancel
            </button>
          </div>
          <LocationSearch
            placeholder="Search city or place…"
            onSelect={(r) => {
              onAdd({ lat: r.latitude, lon: r.longitude, label: formatGeocode(r) });
              setAdding(false);
            }}
            home={home}
            onHome={(p) => {
              onAdd({ lat: p.lat, lon: p.lon, label: p.label });
              setAdding(false);
            }}
          />
          {home && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button type="button" data-plan-chip data-home="true" onClick={() => { onAdd({ lat: home.latitude, lon: home.longitude, label: home.label || "Home" }); setAdding(false); }}>
                <Icon svg={homeIcon} size={14} />{home.label || "Home"}
              </button>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="text-xs text-neutral-500 hover:text-neutral-300"
        >
          <Icon svg={addIcon} /> add via stop
        </button>
      )}
    </div>
  );
}
