import { mergeReplan, requestAfter } from "./replan";
import { DEFAULT_OVERNIGHT_KW, hookupById } from "./hookups";
import { noRoutePrefs, routePrefsFromInputs, routePrefsWire, type RoutePrefs } from "./routePrefs";
import { buildDays, stopKey, type OvernightOptions } from "./days";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatRouteSummary, useRouteBarState } from "./routeBar";
import { departureMoment, departureWire, departureZoneName, type DepartureClock } from "./zones";
import type { StayChoice } from "./MultidayResult";
import { useZones, zoneKey } from "./useZones";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, backend, isSavedMultiday, vehicleNeedsTeslaAdapter, type Charge, type FromPosition, type PlannerFavorite, type SavedMultidayPlan, type SavedTrip, type SavedTripChanged, type SavedTripInputs, type SavedTripVersion, type TripAdvice, type TripPlan, type TripPlanMultidayRequest, type TripPlanMultidayResponse } from "../lib/api";
import { useAIEnabled } from "../lib/config";
import { track } from "../lib/track";
import { inDemo } from "../lib/demo";
import { preloadTripMap } from "./loadTripMap";
import { usePlannerPrefs } from "../lib/plannerPrefs";
import { useProPrompt } from "../lib/proPrompts";
import { chosenOwned, readStoredID } from "../lib/selectedVehicle";
import { plannedEnds, plannedTripOf, rememberPlanned, routesOfDays, type PlannedTrip } from "./sendTrip";
import type { ReplanAnswer } from "./ReplanFromHere";
import { chargingStopCount, stopsBucket } from "./waypoints";
import { ASK_LIMIT_MS, orNoTruck } from "./noTruck";
import { DRAFT_EVENT, keepPlannerDraft, savePlannerDraft, takeKeptDraft, takePlannerDraft, type PlannerDraft } from "./plannerDraft";
import { askPlaceName, atHome } from "./places";
import { assumedStart, usualHomeKw, type StartCharge } from "./startCharge";
import { DriveMode, changedTrip, failedOver, incompletePlan, inputsToStore, type FormFields, NotPlannedError, Selection, collectInputs, retryAfterReconnect, totalsOf, haversineMeters, HOME_LABEL_RADIUS_M, normalizeDriveMode, readLastTrip, relabelIfHome, truckStartLabel, isTruckStart, OtherTruckStartError, writeLastTrip } from "./plannerHelpers";

// Not a form's trip: see madeForRef.
const PART = "part";
const NEW_TRIP_TARGET = "20";
// How long a pressed Plan waits for the truck list.
const LIST_LIMIT_MS = 10_000;

// What else a plan was made with: when it was to leave (as in the form, on that clock) and the power at its nights.
type MadeWith = { at: string; clock: DepartureClock; stays: Record<string, StayChoice> };

// The trip that is open: everything a save takes besides the form itself. Opening a trip replaces it whole, so nothing of the one before is left.
type OpenTrip = {
  // Goes up with every saved trip opened. A plan, a re-plan or a save that was started for another one changes nothing here.
  seq: number;
  id: string | null;
  // As they are stored, and what the form showed for them. Null for a trip that was not opened from a saved one.
  opened: { inputs: SavedTripInputs; fields: FormFields } | null;
  // The plan as it is stored, and the object that stands for it on screen.
  plan: { shown: object; stored: TripPlan | SavedMultidayPlan; advice?: TripAdvice } | null;
  // It has, or had, a plan: it is not saved without one.
  hadPlan: boolean;
  // SavedTrip.version of what this page has: from when the trip was opened or last saved here, never from the list, which is read again
  // and would then name a change this page has not seen.
  version?: string;
};
const NO_TRIP: OpenTrip = { seq: 0, id: null, opened: null, plan: null, hadPlan: false };

// The mutation library takes a render's new functions only in an effect, after the screen already shows that render: a press in between
// planned the form as it was one render earlier. This one is always the newest.
function useNewest<F extends (...args: never[]) => unknown>(fn: F): F {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: never[]) => ref.current(...args), []) as F;
}

// usePlanner: the planner's state, queries, mutations and handlers, so TripPlanPage is layout.
export function usePlanner() {
  // Asked for on opening the planner, though only the map reads them: a map that frames the route before they are in frames it again, as they add a
  // line to its Chargers panel.
  usePlannerPrefs();
  // From, to, departure and starting SoC: one hook shared by the classic form
  // and the map-first route bar.
  const routeBar = useRouteBarState();
  const { origin, destination, setOrigin, setDestination } = routeBar;
  const [extraStops, setExtraStops] = useState<NonNullable<Selection>[]>([]);
  // Parallel array to extraStops: true marks that stop as an overnight
  // (ends one day, starts the next). Any true value flips planning to
  // the multi-day endpoint. Defaults baked: 10h parked, 7kW L2.
  const [overnightFlags, setOvernightFlags] = useState<boolean[]>([]);
  // Overnight settings: leave time next morning (HH:MM, local), charger kW at
  // the stop, and the charge cap. These three are the starting values for a new
  // overnight (the last one edited); each overnight then keeps its own in
  // overnightOpts, keyed by its stop.
  const [maxOvernightSoCPct, setMaxOvernightSoCPct] = useState<number>(80);
  const [overnightDepartureLocal, setOvernightDepartureLocal] = useState<string>("08:00");
  const [overnightL2Kw, setOvernightL2Kw] = useState<number>(DEFAULT_OVERNIGHT_KW);
  const [overnightOpts, setOvernightOpts] = useState<Record<string, OvernightOptions>>({});
  const optsFor = (s: { lat: number; lon: number }): OvernightOptions =>
    overnightOpts[stopKey(s)] ?? { l2Kw: overnightL2Kw, until: overnightDepartureLocal, maxSocPct: maxOvernightSoCPct };
  // remember: the edit also becomes the starting value for the next overnight. A hotel's listed
  // charger belongs to that hotel only, so picking one does not.
  const updateOvernight = (s: { lat: number; lon: number }, patch: Partial<OvernightOptions>, remember = true) => {
    const next = { ...optsFor(s), ...patch };
    // Freeze the other nights at what they show now: the starting values below
    // follow the last edit, and an untouched night must not follow them.
    setOvernightOpts((prev) => {
      const out = { ...prev };
      extraStops.forEach((st, i) => {
        if (overnightFlags[i] && !out[stopKey(st)]) out[stopKey(st)] = optsFor(st);
      });
      out[stopKey(s)] = next;
      return out;
    });
    if (!remember) return;
    setOvernightL2Kw(next.l2Kw);
    setOvernightDepartureLocal(next.until);
    setMaxOvernightSoCPct(next.maxSocPct);
  };
  const [targetSoc, setTargetSoc] = useState<string>(NEW_TRIP_TARGET);
  // Empty = auto from live vehicle state; user can override.
  const { startingSoc, setStartingSoc } = routeBar;
  const [driveMode, setDriveMode] = useState<DriveMode>("EVERYDAY");
  const [hasAdapter, setHasAdapter] = useState<boolean>(false);
  const [routePrefs, setRoutePrefs] = useState<RoutePrefs>(noRoutePrefs);
  // departureAt is a datetime-local string, on the clock at the start (departureClock "start") or, for a trip saved without that, on the
  // viewer's. Empty = depart now; Rivian's planner always plans from "now", so we store this and shift displayed waypoint times client-side.
  const { departureAt, departureClock, setDepartureAt } = routeBar;
  const zoneOf = useZones([...(origin ? [origin] : []), ...extraStops.filter((_, i) => overnightFlags[i])]);
  const startZone = zoneOf(origin);
  // A plan names its start's zone: the form knows it from then on, also when its own lookup failed.
  const learnZone = (p: { lat: number; lon: number }, zone: string | undefined) => {
    if (zone) qc.setQueryData(zoneKey(p), zone);
  };
  // The start and the departure a plan was last asked for: for that start its date is what was planned, so it stays as shown.
  const plannedDepartureRef = useRef<{ lat: number; lon: number; at: string } | null>(null);
  const departurePlanned = () => {
    const p = plannedDepartureRef.current;
    return !!p && p.at === departureAt && p.lat === origin?.lat && p.lon === origin?.lon;
  };
  const leaves = departureWire(departureAt, departureClock, startZone);
  const aiEnabled = useAIEnabled();

  const ownedQuery = useQuery({
    queryKey: ["vehicles", "owned"],
    queryFn: backend.listOwnedVehicles,
    staleTime: 5 * 60 * 1000,
  });
  // The truck picked on Now, read once: a plan on screen and the truck it is for never part while the page is open.
  const [storedVehicle] = useState(readStoredID);
  const vehicle = chosenOwned(ownedQuery.data?.vehicles, storedVehicle);
  const stateQuery = useQuery({
    queryKey: ["vehicleState", vehicle?.rivian_vehicle_id],
    queryFn: () => backend.vehicleState(vehicle!.rivian_vehicle_id),
    enabled: !!vehicle?.rivian_vehicle_id,
    staleTime: 30 * 1000,
  });
  // Per-vehicle profile carries the user-configured door-jamb
  // placard PSI; surfaced into the trip-advice prompt so the
  // "vehicle" section uses real numbers (not a hardcoded 35 PSI).
  const profileQuery = useQuery({
    queryKey: ["vehicleProfile", vehicle?.rivian_vehicle_id],
    queryFn: () => backend.vehicleProfileGet(vehicle!.rivian_vehicle_id),
    enabled: !!vehicle?.rivian_vehicle_id,
    staleTime: 5 * 60_000,
  });
  // Where a plan from the truck starts: the server decides (a recent fix, or an old one the truck has not driven away from since,
  // marked last_known), so the web and the iPhone agree. null: no start, the person picks a place. The demo plans only its sample
  // trips and is not served that route: its sample truck's state position is the start, as before.
  const demo = inDemo();
  const startQuery = useQuery({
    queryKey: ["planStart", vehicle?.rivian_vehicle_id],
    queryFn: () => backend.planStart(vehicle!.rivian_vehicle_id),
    enabled: !!vehicle?.rivian_vehicle_id && !demo,
    staleTime: 30 * 1000,
  });
  const demoLat = stateQuery.data?.latitude;
  const demoLon = stateQuery.data?.longitude;
  const start = demo
    ? typeof demoLat === "number" && typeof demoLon === "number" && (demoLat !== 0 || demoLon !== 0)
      ? { lat: demoLat, lon: demoLon, at: stateQuery.data?.at ?? "" }
      : null
    : (startQuery.data?.position ?? null);
  const currentPosition: { lat: number; lon: number; label: string } | null = start
    ? { lat: start.lat, lon: start.lon, label: truckStartLabel(start) }
    : null;

  // Pulled up earlier than the savedTrips block below so the
  // favorites mutation can reference it for cache updates.
  const qcEarly = useQueryClient();
  const homeQuery = useQuery({
    queryKey: ["settings", "homeLocation"],
    queryFn: backend.homeLocationGet,
    staleTime: 60 * 1000,
  });
  const home = homeQuery.data?.set ? homeQuery.data : null;
  const favoritesQuery = useQuery({
    queryKey: ["settings", "plannerFavorites"],
    queryFn: backend.plannerFavoritesGet,
    staleTime: 60 * 1000,
  });
  const favorites = favoritesQuery.data ?? [];
  // The charge a plan starts with when the person hasn't chosen one (startCharge.ts).
  const liveSoc = typeof stateQuery.data?.battery_level_pct === "number" && stateQuery.data.battery_level_pct > 0 ? stateQuery.data.battery_level_pct : null;
  const limitPct = stateQuery.data?.charge_target_pct;
  const chargeLimit = typeof limitPct === "number" && limitPct > 0 && limitPct <= 100 ? Math.round(limitPct) : null;
  const hoursUntil = leaves ? (Date.parse(leaves.at) - Date.now()) / 3_600_000 : 0;
  const fromHome = !!currentPosition && !!origin && atHome(currentPosition, home) && atHome(origin, home);
  // Asked for as soon as the trip starts at home with the truck there, so that they are in by the time a later departure is picked.
  const vehicleId = vehicle?.rivian_vehicle_id;
  const homeCharges = { queryKey: ["charges", "planStart", vehicleId], queryFn: () => backend.charges(100, vehicleId), staleTime: 5 * 60_000 };
  const homeChargesQuery = useQuery({ ...homeCharges, enabled: fromHome && !demo });
  const startWith = (charges: Charge[] | undefined) =>
    assumedStart({ live: liveSoc, limit: chargeLimit, atHome: fromHome, hoursUntil, homeKw: usualHomeKw(charges ?? [], vehicleId), packKwh: vehicle?.pack_kwh ?? null });
  const autoStart = startWith(homeChargesQuery.data);
  const startSoc = startingSoc.trim() !== "" ? Number(startingSoc) : autoStart?.soc;
  // The start charge as a save keeps it: typed, or assumed. "" when it is the truck's charge now, which is read again each time.
  const keptSoc = (auto: StartCharge | null) => (startingSoc.trim() === "" && auto && auto.is !== "now" ? String(auto.soc) : startingSoc);
  const formSoc = keptSoc(autoStart);
  // What a plan is made with: a Plan pressed before the home charges are in waits for them, only where they can raise the start charge, and
  // no longer than the planner waits elsewhere (noTruck.ts). Without them it starts at the charge now.
  const startForPlan = async () => {
    let auto = autoStart;
    if (startingSoc.trim() === "" && fromHome && hoursUntil > 0 && !demo && liveSoc != null && chargeLimit != null && chargeLimit > liveSoc && vehicle?.pack_kwh) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<undefined>((done) => { timer = setTimeout(done, ASK_LIMIT_MS); });
      auto = startWith(await Promise.race([qcEarly.ensureQueryData(homeCharges).catch(() => undefined), late]).finally(() => clearTimeout(timer)));
    }
    return { soc: startingSoc.trim() !== "" ? Number(startingSoc) : auto?.soc, kept: keptSoc(auto) };
  };
  // What each plan was made with, for saving it: the assumption can move on while the plan stays on screen.
  const madeSocRef = useRef(new WeakMap<object, string>());
  const favoritesMutation = useMutation({
    mutationFn: (list: PlannerFavorite[]) => backend.plannerFavoritesPut(list),
    onSuccess: (data) => {
      qcEarly.setQueryData(["settings", "plannerFavorites"], data);
    },
  });
  // Add the current selection to favorites with a user-supplied
  // name. We prompt rather than auto-name because the geocoded
  // label is often a full address — see the same compactness
  // tradeoff that drove the Home rename. Idempotent: if a
  // coordinate within 100m is already saved, skip the add.
  const saveAsFavorite = (sel: { lat: number; lon: number; label: string }) => {
    const dupe = favorites.find(
      (f) =>
        haversineMeters(
          { lat: f.latitude, lon: f.longitude },
          { lat: sel.lat, lon: sel.lon },
        ) < 100,
    );
    if (dupe) return;
    const defaultName = sel.label.length > 30 ? "" : sel.label;
    const name = askPlaceName(favorites, defaultName, (m, v) => window.prompt(m, v));
    if (!name) return;
    const next: PlannerFavorite[] = [
      ...favorites,
      {
        id: crypto.randomUUID(),
        label: name,
        latitude: sel.lat,
        longitude: sel.lon,
        ...(sel.label.includes(",") ? { address: sel.label.slice(0, 200) } : {}),
      },
    ];
    favoritesMutation.mutate(next);
  };

  // asset-guard is about to reload this tab (a JS chunk went missing in a deploy): keep the form across it (plannerDraft.ts). The latest
  // values are read through a ref so the listener is added once.
  const draftRef = useRef<PlannerDraft | null>(null);
  draftRef.current = { vehicle: vehicle?.rivian_vehicle_id, origin, destination, extraStops, overnightFlags, overnightOpts, maxOvernightSoCPct, overnightDepartureLocal, overnightL2Kw, targetSoc, startingSoc, driveMode, hasAdapter, departureAt, departureClock, routePrefs };
  useEffect(() => {
    const save = () => {
      if (draftRef.current) savePlannerDraft({ ...draftRef.current, ...(planUpRef.current ? { planAfter: plannedByItselfRef.current ? "tell" : "again" } : {}) });
    };
    // The page stays usable until the server answers the reload. A plan still being made then, or asked in that wait, is cut off
    // with the page and can fail before it goes, so the form is saved again as the page goes, still saying a plan is wanted.
    const beforeReload = () => {
      reloadingRef.current = true;
      planWantedRef.current = planUpRef.current;
      save();
    };
    const gone = () => {
      if (!reloadingRef.current) return;
      if (planWantedRef.current) planUpRef.current = true;
      save();
    };
    window.addEventListener(DRAFT_EVENT, beforeReload);
    window.addEventListener("pagehide", gone);
    return () => {
      window.removeEventListener(DRAFT_EVENT, beforeReload);
      window.removeEventListener("pagehide", gone);
      // Left for Settings, by whichever link: connecting a truck is there. The address is already the new one when the planner goes.
      const who = qcEarly.getQueryData<{ user_id?: string }>(["auth", "me"])?.user_id;
      if (!demo && who && draftRef.current && window.location.pathname === "/settings") keepPlannerDraft(draftRef.current, who);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once; both are fixed for the life of the planner
  }, []);
  const planUpRef = useRef(false);
  const reloadingRef = useRef(false);
  const planWantedRef = useRef(false);
  // The plan was made again after a reload and the person has not asked for one since: the next reload says so instead of asking once more.
  // The planner keeps this itself; asset-guard's count of reloads starts over after two minutes.
  const plannedByItselfRef = useRef(false);
  const [noPlanAfterReload, setNoPlanAfterReload] = useState(false);
  // A draft taken back on this load: its drive mode and adapter are the person's choices, so the saved prefs below must not overwrite them.
  const draftRestoredRef = useRef(false);

  // Hydrate from the last successful plan on mount. Runs before the
  // current-position prefill below so a saved trip wins; the user
  // can clear / change any field from there. Skipped silently when
  // there's no entry or the JSON is malformed. Saved selections are
  // re-passed through relabelIfHome so a trip persisted before the
  // user set their home location upgrades to the "Home" label on
  // re-open without forcing a re-plan.
  const [lastTripApplied, setLastTripApplied] = useState(false);
  // A ref, because answers that come in late read it; every change also renders. The last trip and the saved defaults, when they only come in
  // after a saved trip was opened, leave it alone too.
  const tripRef = useRef<OpenTrip>(NO_TRIP);
  const [, renderTrip] = useState(0);
  const setTrip = (t: Partial<OpenTrip>) => {
    tripRef.current = { ...tripRef.current, ...t };
    renderTrip((n) => n + 1);
  };
  // A start that is where another truck was is not brought back: the picked truck's own fills the row below. One kept without its truck is
  // taken for another's when there are more. A place the person picked stays; one at home may be either, so it goes too.
  const otherTrucksStart = (p: NonNullable<Selection>, from: string | undefined, list = ownedQuery.data?.vehicles) => {
    const picked = chosenOwned(list, storedVehicle);
    return !!picked && (from ? from !== picked.rivian_vehicle_id : (list?.length ?? 0) > 1) && (isTruckStart(p.label) || !!relabelIfHome({ ...p, label: "" }, home).label);
  };
  const restoredStartRef = useRef<{ place: NonNullable<Selection>; from: string | undefined } | null>(null);
  const restoreStart = (p: NonNullable<Selection>, from: string | undefined) => {
    if (otherTrucksStart(p, from)) return;
    const place = relabelIfHome(p, home);
    restoredStartRef.current = { place, from };
    setOrigin(place);
  };
  useEffect(() => {
    if (lastTripApplied) return;
    if (homeQuery.isLoading) return;
    const draft = takePlannerDraft() ?? (demo ? null : takeKeptDraft(qcEarly.getQueryData<{ user_id?: string }>(["auth", "me"])?.user_id));
    setLastTripApplied(true);
    if (tripRef.current.seq > 0) return;
    if (draft) {
      draftRestoredRef.current = true;
      if (draft.origin) restoreStart(draft.origin, draft.vehicle);
      setDestination(draft.destination ? relabelIfHome(draft.destination, home) : null);
      setExtraStops(draft.extraStops.map((s) => relabelIfHome(s, home)));
      setOvernightFlags(draft.overnightFlags);
      setOvernightOpts(draft.overnightOpts ?? {});
      setMaxOvernightSoCPct(draft.maxOvernightSoCPct);
      setOvernightDepartureLocal(draft.overnightDepartureLocal);
      setOvernightL2Kw(draft.overnightL2Kw);
      setTargetSoc(draft.targetSoc);
      setStartingSoc(draft.startingSoc ?? "");
      setDriveMode(normalizeDriveMode(draft.driveMode));
      setHasAdapter(!!draft.hasAdapter);
      setDepartureAt(draft.departureAt ?? "", draft.departureClock ?? "yours");
      setRoutePrefs({ ...noRoutePrefs, ...draft.routePrefs });
      // Once per reload, and only with both ends back (a start that was another truck's is not).
      const whole = !!draft.origin && !!draft.destination && !otherTrucksStart(draft.origin, draft.vehicle);
      plannedByItselfRef.current = !!draft.planAfter;
      if (draft.planAfter === "again" && whole) replanAfterEdit();
      if (draft.planAfter === "tell") setNoPlanAfterReload(true);
      return;
    }
    const last = readLastTrip();
    if (!last) return;
    restoreStart(last.origin, last.vehicle);
    setDestination(relabelIfHome(last.destination, home));
    {
      const restored = (last.extraStops ?? []).map((s) => relabelIfHome(s, home));
      setExtraStops(restored);
      setOvernightFlags(restored.map(() => false));
    }
    if (last.targetSoc) setTargetSoc(last.targetSoc);
    if (last.driveMode) setDriveMode(normalizeDriveMode(last.driveMode));
    if (typeof last.hasAdapter === "boolean") setHasAdapter(last.hasAdapter);
    if (last.routePrefs) setRoutePrefs({ ...noRoutePrefs, ...last.routePrefs });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, with what is known then; the trucks may come in later, see below
  }, [lastTripApplied, homeQuery.isLoading, home]);
  // The trucks came in after the start was brought back, and it is not the picked one's.
  useEffect(() => {
    const r = restoredStartRef.current;
    if (r && origin === r.place && otherTrucksStart(r.place, r.from)) setOrigin(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vehicle?.rivian_vehicle_id]);

  // Pre-fill origin to current vehicle position once on mount when
  // the user hasn't already picked something. Skipped when the
  // last-trip hydrator above already supplied an origin. If the
  // vehicle is parked at home, label the prefill as "Home" instead
  // of the generic "Current vehicle position".
  useEffect(() => {
    if (origin) return;
    if (!currentPosition) return;
    setOrigin(
      relabelIfHome(
        {
          lat: currentPosition.lat,
          lon: currentPosition.lon,
          label: currentPosition.label,
        },
        home,
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPosition?.lat, currentPosition?.lon, currentPosition?.label, home]);

  // Pre-fill drive mode + adapter from saved planner prefs. The
  // user can still override per-trip; we don't write back unless
  // they hit "Save as default".
  const prefsQuery = useQuery({
    queryKey: ["settings", "plannerPrefs"],
    queryFn: backend.plannerPrefsGet,
    staleTime: 60 * 1000,
  });
  const [prefsApplied, setPrefsApplied] = useState(false);
  useEffect(() => {
    if (prefsApplied) return;
    if (!prefsQuery.data) return;
    if (prefsQuery.data.drive_mode && !draftRestoredRef.current && tripRef.current.seq === 0) {
      setDriveMode(normalizeDriveMode(prefsQuery.data.drive_mode));
    }
    if (typeof prefsQuery.data.has_adapter === "boolean" && !draftRestoredRef.current && tripRef.current.seq === 0) {
      setHasAdapter(prefsQuery.data.has_adapter);
    }
    setPrefsApplied(true);
  }, [prefsQuery.data, prefsApplied]);

  // autoReplanAfterAddRef: ref-flag set by the map's onAddStop /
  // preview-confirm path so the next render auto-fires the planner.
  // Ref (not state) because we only care about latch-and-fire on the
  // immediately-following render, not as a render input itself.
  const autoReplanAfterAddRef = useRef(false);
  // The Target arrival SoC the result on screen was planned with (sent with the request, or saved with the trip): the result is judged against it,
  // not against the field, which the person may edit before planning again.
  const plannedTargetRef = useRef("");
  // A first plan ends Now's "Plan a trip" offer, on every device.
  const account = useQuery({ queryKey: ["auth", "me"], queryFn: () => backend.whoami(), staleTime: 5 * 60_000 }).data;
  const planOffer = useProPrompt("plan_offer", account);
  const endPlanOffer = () => {
    if (!inDemo() && account && !planOffer.hidden) void planOffer.dismiss();
  };
  // The trip the form describes: places, nights, departure and settings.
  const formTrip = JSON.stringify([
    [origin, ...extraStops, destination].map((p, i) => [p?.lat, p?.lon, ...(p && i > 0 && overnightFlags[i - 1] && i <= extraStops.length ? [optsFor(p)] : [])]),
    departureAt,
    departureClock,
    targetSoc,
    startingSoc,
    driveMode,
    hasAdapter,
    routePrefs,
  ]);
  // What each plan was made for, by the plan itself, so a late answer never speaks for another one. A save compares it with the form: a plan is
  // only ever stored with its own inputs. PART: it was not a plan of the whole trip, so a save plans again.
  const madeForRef = useRef(new WeakMap<object, string>());
  const tripDays = extraStops.filter((_, i) => overnightFlags[i]).length + 1;
  // The departure and the nights each plan was made with, by the plan itself: the form moves on while an older plan stays on screen, and that one
  // keeps its own times and stays.
  const madeWithRef = useRef(new WeakMap<object, MadeWith>());
  const formWith: MadeWith = {
    at: departureAt,
    clock: departureClock,
    stays: Object.fromEntries(extraStops.filter((_, i) => overnightFlags[i]).map((st) => [st.label, { hookup: optsFor(st).hookup, kw: optsFor(st).l2Kw, campground: optsFor(st).campground }])),
  };
  const madeWith = (plan: object): MadeWith => madeWithRef.current.get(plan) ?? formWith;
  // The last answer, on screen until the next one is there: planning again, or failing to, leaves it whole. One of the two at most, and none while
  // a saved trip is shown.
  const [livePlan, setLivePlan] = useState<TripPlan | null>(null);
  const [liveDays, setLiveDays] = useState<TripPlanMultidayResponse | null>(null);
  // Counts what was asked for or opened last: an answer to anything before that is not shown.
  const askedRef = useRef(0);
  // What is on screen now, for an answer that comes in later.
  const onScreenRef = useRef<TripPlan | TripPlanMultidayResponse | null>(null);
  const showAnswer = (asked: number, target: string, answer: { plan: TripPlan } | { days: TripPlanMultidayResponse }) => {
    if (asked !== askedRef.current) return;
    plannedTargetRef.current = target;
    adviceMutation.reset();
    setLoadedSnapshot(null);
    setMultidaySnapshot(null);
    setLivePlan("plan" in answer ? answer.plan : null);
    setLiveDays("days" in answer ? answer.days : null);
  };
  const savingRef = useRef(false);
  // The form as it was last saved: Undo is offered until it is changed again.
  const savedFormRef = useRef("");
  // The opened trip (OpenTrip.seq) the last save was for. What that save says and offers is not about another one opened since.
  const saveSeqRef = useRef(0);
  const fields: FormFields = {
    origin,
    destination,
    stops: extraStops,
    truck: [targetSoc, startingSoc, driveMode, hasAdapter],
    roads: routePrefs,
    // On the clock at the start it is another moment at another start.
    departure: [departureAt, departureClock, ...(departureAt && departureClock === "start" ? [origin?.lat, origin?.lon] : [])],
    nights: extraStops.map((st, i) => (overnightFlags[i] ? [st.lat, st.lon, optsFor(st)] : null)),
  };
  // That a save could not be planned is over with the next plan, unless the save itself is what plans.
  const forgetNotPlanned = () => {
    if (!savingRef.current && saveTripMutation.error instanceof NotPlannedError) saveTripMutation.reset();
  };
  // A saved trip was opened: once the form holds it, the form is what its plan was made for.
  const justOpenedRef = useRef<SavedTripInputs | null>(null);
  useEffect(() => {
    if (!justOpenedRef.current) return;
    const { plan } = tripRef.current;
    if (plan) {
      madeForRef.current.set(plan.shown, formTrip);
      madeSocRef.current.set(plan.shown, startingSoc);
      madeWithRef.current.set(plan.shown, formWith);
    }
    tripRef.current = { ...tripRef.current, opened: { inputs: justOpenedRef.current, fields } };
    justOpenedRef.current = null;
  });
  // The truck a plan is for. Pressed before the list is here, the plan waits for it: the server would take any truck of the person's. When the
  // list can't be loaded, or takes too long, it plans all the same, without one (PlannedTrip.anyTruck).
  const truckToPlan = async () => {
    if (vehicle) return vehicle;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), LIST_LIMIT_MS); });
    // Asked directly: joining the page's own query would wait for all its tries when the first one fails.
    const owned = await Promise.race([backend.listOwnedVehicles().catch(() => undefined), late]).finally(() => clearTimeout(timer));
    if (owned) qc.setQueryData(["vehicles", "owned"], owned);
    // The page's own may have come in where this one failed or was late.
    const list = (owned ?? qc.getQueryData<Awaited<ReturnType<typeof backend.listOwnedVehicles>>>(["vehicles", "owned"]))?.vehicles;
    const r = restoredStartRef.current;
    if (r && origin === r.place && otherTrucksStart(r.place, r.from, list)) throw new OtherTruckStartError();
    return chosenOwned(list, storedVehicle);
  };
  const planMutation = useMutation({
    // Only the multi-day try before this one, and its error, are over: what is on screen stays until the answer is here.
    onMutate: useNewest(() => {
      preloadTripMap();
      if (reloadingRef.current) planWantedRef.current = true;
      multidayMutation.reset();
      forgetNotPlanned();
      return { asked: ++askedRef.current, target: targetSoc };
    }),
    mutationFn: useNewest(async () => {
      const opened = tripRef.current.seq;
      if (!origin || !destination) throw new Error("origin + destination required");
      plannedDepartureRef.current = { lat: origin.lat, lon: origin.lon, at: departureAt };
      const from: PlannedTrip = { places: [origin, ...extraStops, destination], target: targetSoc, avoidAdapter: !hasAdapter, prefs: routePrefsWire(routePrefs) };
      const truck = await truckToPlan();
      if (!truck) from.anyTruck = true;
      const target = targetSoc.trim() === "" ? undefined : Number(targetSoc);
      const start = await startForPlan();
      const soc = start.soc;
      return retryAfterReconnect(() => orNoTruck(qc, () => backend.planTrip({
        vehicle_id: truck?.rivian_vehicle_id,
        starting_soc: soc,
        origin_bearing: 0,
        // The date and time picked in the bar: without it the plan was always for now.
        ...(leaves ? { depart_at: leaves.at, ...(leaves.local ? { depart_local: leaves.local } : {}) } : {}),
        target_arrival_soc_percent: target,
        drive_mode: driveMode || undefined,
        has_adapter: hasAdapter,
        route_preferences: routePrefsWire(routePrefs),
        pack_kwh:
          typeof truck?.pack_kwh === "number" && truck.pack_kwh > 0
            ? truck.pack_kwh
            : undefined,
        waypoints: [
          { latitude: origin.lat, longitude: origin.lon, waypoint_type: "OTHER" },
          ...extraStops.map((s) => ({
            latitude: s.lat,
            longitude: s.lon,
            waypoint_type: "OTHER",
          })),
          { latitude: destination.lat, longitude: destination.lon, waypoint_type: "OTHER" },
        ],
      }))).then((r) => {
        const failed = failedOver(r, 1, onScreenRef.current);
        if (failed) throw failed;
        rememberPlanned([r.Routes?.[0]], from);
        // One day's plan is no plan of a trip with nights.
        madeForRef.current.set(r, hasOvernightStops || incompletePlan(r, 1) ? PART : formTrip);
        madeSocRef.current.set(r, start.kept);
        madeWithRef.current.set(r, formWith);
        if (opened === tripRef.current.seq) setTrip({ hadPlan: true });
        learnZone(origin, r.start_tz);
        return r;
      });
    }),
    onSuccess: (plan, _, { asked, target }) => {
      // One count per plan run, with the number of charging stops in the first route in three buckets: no places, no amounts.
      if (!inDemo()) track("plan_run", { stops_bucket: stopsBucket(plan.Routes?.[0] ? chargingStopCount(plan.Routes[0]) : 0) });
      endPlanOffer();
      showAnswer(asked, target, { plan });
      // Persist the inputs that produced this plan so reopening the
      // page restores the same starting state.
      if (origin && destination) {
        writeLastTrip({
          vehicle: vehicle?.rivian_vehicle_id,
          origin,
          destination,
          extraStops,
          targetSoc,
          driveMode,
          hasAdapter,
          routePrefs,
        });
      }
      // No AI request here: advice is only ever sent after the user taps Get AI advice, and the card says what it
      // sends first. (It used to fire by itself on trips over 200 mi or with a charging stop.)
    },
  });

  const adviceMutation = useMutation({
    mutationFn: backend.planTripAdvice,
  });

  // Multi-day mutation. Fires instead of planMutation when any
  // via-stop is marked Overnight. Server orchestrates N+1 planTrip2
  // calls and returns one Day per leg.
  const hasOvernightStops = overnightFlags.some(Boolean);
  // The request behind each multi-day answer, so a save stores it with its own days.
  const requestsRef = useRef(new WeakMap<TripPlanMultidayResponse, TripPlanMultidayRequest>());
  // A saved multi-day trip opened from the list: shown as it was saved, until a new plan replaces it.
  const [multidaySnapshot, setMultidaySnapshot] = useState<{ response: TripPlanMultidayResponse; name: string; updatedAt: string; replan?: { fromDay: number; position?: FromPosition; mid: boolean; from?: string } } | null>(null);
  // The multi-day request the form describes now (null until it has a start and an end). It names its start as a moment only: saves and
  // re-plans are built on it, and the clock time of this start must not overrule their own.
  const buildMultidayRequest = (truck = vehicle, soc = startSoc): TripPlanMultidayRequest | null => {
    if (!origin || !destination) return null;
    const target = targetSoc.trim() === "" ? undefined : Number(targetSoc);
    const vid = truck?.rivian_vehicle_id;
    return {
      ...(vid ? { vehicle_id: vid } : {}),
      ...(soc ? { starting_soc: soc } : {}),
      ...(truck?.pack_kwh ? { pack_kwh: truck.pack_kwh } : {}),
      start_at: leaves?.at ?? new Date().toISOString(),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      drive_mode: driveMode || undefined,
      has_adapter: hasAdapter,
      tesla_ok: hasAdapter || !vehicleNeedsTeslaAdapter(profileQuery.data, truck?.model_year),
      route_preferences: routePrefsWire(routePrefs),
      target_arrival_soc_percent: target,
      origin: { lat: origin.lat, lon: origin.lon, label: origin.label },
      days: buildDays(extraStops, overnightFlags, destination, optsFor),
      max_overnight_soc_pct: maxOvernightSoCPct,
    };
  };
  const multidayMutation = useMutation({
    onMutate: useNewest(() => {
      preloadTripMap();
      if (reloadingRef.current) planWantedRef.current = true;
      forgetNotPlanned();
      return { asked: ++askedRef.current, target: targetSoc };
    }),
    onSuccess: (days, _, { asked, target }) => {
      endPlanOffer();
      showAnswer(asked, target, { days });
    },
    mutationFn: useNewest(async () => {
      const opened = tripRef.current.seq;
      if (!origin || !destination) throw new Error("origin + destination required");
      plannedDepartureRef.current = { lat: origin.lat, lon: origin.lon, at: departureAt };
      const from: PlannedTrip = { places: [origin, ...extraStops, destination], target: targetSoc, avoidAdapter: !hasAdapter, prefs: routePrefsWire(routePrefs) };
      const truck = await truckToPlan();
      if (!truck) from.anyTruck = true;
      const start = await startForPlan();
      const req = buildMultidayRequest(truck, start.soc)!; // it has a start and an end
      return retryAfterReconnect(() => orNoTruck(qc, () => backend.planTripMultiday({ ...req, ...(leaves?.local ? { start_local: leaves.local } : {}) }))).then((r) => {
        const failed = failedOver(r, tripDays, onScreenRef.current);
        if (failed) throw failed;
        // What a save or a re-plan starts from is the moment the server read.
        const asked = { ...req, start_at: r.days[0]?.depart_at || req.start_at };
        requestsRef.current.set(r, asked);
        rememberPlanned(routesOfDays(r.days), from);
        madeForRef.current.set(r, incompletePlan(r, tripDays) ? PART : formTrip);
        madeSocRef.current.set(r, start.kept);
        madeWithRef.current.set(r, formWith);
        if (opened === tripRef.current.seq) setTrip({ hadPlan: true });
        learnZone(origin, r.days[0]?.start_tz);
        return r;
      });
    }),
  });

  // Auto-replan trigger: when extraStops grows from the map (preview
  // confirm or legacy add-as-waypoint), planMutation re-fires once
  // React has flushed the new extraStops into the mutationFn closure.
  // Latch-and-clear via ref so the effect doesn't fire on unrelated
  // extraStops changes (saved-trip load, ViaStopList edits, etc.).
  // A night picked from the result (Use under "Where to sleep", or the map
  // popup) re-plans the same way, as multi-day once any stop is a night;
  // the nonce makes the effect run even when the place was already a night.
  const [replanNonce, setReplanNonce] = useState(0);
  const replanAfterEdit = () => {
    autoReplanAfterAddRef.current = true;
    setReplanNonce((n) => n + 1);
  };
  useEffect(() => {
    if (!autoReplanAfterAddRef.current) return;
    autoReplanAfterAddRef.current = false;
    if (hasOvernightStops) {
      planMutation.reset();
      multidayMutation.mutate();
    } else {
      planMutation.mutate();
    }
    // planMutation.mutate is stable; intentionally excluding it to
    // avoid re-firing when the mutation completes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extraStops, overnightFlags, replanNonce]);

  // The same place at both ends is a round trip only with a stop between; planning without one says so.
  const needsStopNow = !!origin && !!destination && extraStops.length === 0 && haversineMeters(origin, destination) <= HOME_LABEL_RADIUS_M;
  const [askedForStop, setAskedForStop] = useState(false);
  if (askedForStop && !needsStopNow) setAskedForStop(false);
  // Plans what the form says now: by days when it has nights.
  const planForm = (): Promise<TripPlan | TripPlanMultidayResponse> => {
    plannedByItselfRef.current = false;
    if (needsStopNow) {
      setAskedForStop(true);
      return Promise.reject(new Error("From and To are the same place. Add a stop to plan a round trip."));
    }
    if (hasOvernightStops) {
      planMutation.reset();
      return multidayMutation.mutateAsync();
    }
    multidayMutation.reset();
    return planMutation.mutateAsync();
  };

  // Saved trips. loadedSnapshot, when non-null, is what the result
  // card renders instead of livePlan — that's how clicking a saved
  // trip can show the historical map + waypoint table instantly
  // without a fresh Rivian round-trip. The next answer replaces it.
  const qc = useQueryClient();
  const savedTripsQuery = useQuery({
    queryKey: ["savedTrips"],
    queryFn: backend.savedTripsList,
    staleTime: 30 * 1000,
  });
  const [loadedSnapshot, setLoadedSnapshot] = useState<
    { plan: TripPlan; advice?: TripAdvice; name: string; updatedAt: string } | null
  >(null);
  const saveTripMutation = useMutation({
    onMutate: () => {
      savingRef.current = true;
      saveSeqRef.current = tripRef.current.seq;
      restoreMutation.reset();
    },
    onSettled: () => {
      savingRef.current = false;
    },
    mutationFn: async (vars: { name: string; id: string | null }) => {
      if (!origin || !destination) {
        throw new Error("plan a trip before saving");
      }
      if (needsStopNow) {
        setAskedForStop(true);
        throw new Error("From and To are the same place. Add a stop to plan a round trip.");
      }
      const trip = tripRef.current;
      let plan = loadedSnapshot?.plan ?? livePlan ?? undefined;
      let advice = loadedSnapshot?.advice ?? adviceMutation.data ?? undefined;
      let md = liveDays ?? multidaySnapshot?.response;
      // Only a plan made for the form as it is now: by days when it has nights.
      const fits = (p: object | undefined) => !!p && madeForRef.current.get(p) === formTrip;
      if (!fits(md)) md = undefined;
      if (md || hasOvernightStops || !fits(plan)) plan = undefined;
      // The trip was changed since it was planned (or planning the change failed): plan it as it is now, then save that. Never the new places
      // with the old plan. When it cannot be planned nothing is saved. A trip that never had a plan is saved without one.
      if (trip.hadPlan && !md && !plan) {
        try {
          const made = await planForm();
          plan = "days" in made ? undefined : made;
          md = "days" in made ? made : undefined;
          advice = undefined;
        } catch (e) {
          throw new NotPlannedError(e, vars.name);
        }
        const part = incompletePlan(md ?? plan!, tripDays);
        if (part) throw new NotPlannedError(part, vars.name);
      }
      // Re-planned from the truck, and only some of the days came back.
      const part = md?.failed_day ? incompletePlan(md, tripDays) : null;
      if (part) throw new NotPlannedError(part, vars.name);
      const asked = md && requestsRef.current.get(md);
      const form = collectInputs({
        origin,
        destination,
        extraStops,
        overnightFlags,
        maxOvernightSoCPct,
        overnightL2Kw,
        overnightDepartureLocal,
        overnightSettings: extraStops
          .filter((_, i) => overnightFlags[i])
          .map((st) => {
            const o = optsFor(st);
            return { lat: st.lat, lon: st.lon, until: o.until, l2_kw: o.l2Kw, max_soc_pct: o.maxSocPct, ...(o.hookup ? { hookup: o.hookup } : {}), ...(o.campground ? { campground: true } : {}) };
          }),
        targetSoc,
        // A saved trip keeps the charge it was planned with, also an assumed one.
        startingSoc: madeSocRef.current.get((md ?? plan) as object) ?? formSoc,
        driveMode,
        hasAdapter,
        departureAt,
        departureClock,
        startZone: startZone ?? (md ? md.days[0]?.start_tz : plan?.start_tz),
        routePrefs,
      });
      // The plan it was opened with goes back as it was stored.
      const shown = md ?? plan;
      const own = trip.plan && trip.plan.shown === shown ? trip.plan : null;
      const inputs = inputsToStore(trip.opened, fields, form);
      // A new plan's start charge is stored also where nothing in the form changed: an opened trip that named none, planned again.
      if (!own && shown && form.starting_soc) inputs.starting_soc = form.starting_soc;
      // A multi-day trip is saved as the planner answered: its days and totals, and the
      // request that produced them, so reopening shows it with no planner call.
      // The stored request leaves out the truck and its charge: a re-plan reads both live, and a
      // saved SoC would be stale by then.
      const { vehicle_id: _vehicle, starting_soc: _soc, ...request } = asked ?? ({} as Partial<TripPlanMultidayRequest>);
      const multiday: SavedMultidayPlan | undefined = md
        ? {
            kind: "multiday",
            request: asked ? (request as TripPlanMultidayRequest) : undefined,
            days: md.days,
            total: md.total,
            ...(md.simulated ? { simulated: true } : {}),
            ...(md.far_future ? { far_future: true } : {}),
          }
        : undefined;
      const body = {
        name: vars.name,
        inputs,
        plan: own?.stored ?? multiday ?? plan,
        advice: own?.advice ?? (multiday ? undefined : advice),
      };
      const saved: SavedTripChanged = await (vars.id ? backend.savedTripUpdate(vars.id, vars.id === trip.id && trip.version ? { ...body, version: trip.version } : body) : backend.savedTripCreate(body));
      savedFormRef.current = formTrip;
      // From here on this is the open trip, with what was stored for it, unless another one was opened meanwhile.
      if (trip.seq === tripRef.current.seq) {
        setTrip({ id: saved.id, opened: { inputs, fields }, plan: shown && body.plan ? { shown, stored: body.plan, advice: body.advice } : null, version: saved.version });
      }
      return saved;
    },
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ["savedTrips"] });
      qc.invalidateQueries({ queryKey: ["savedTripVersions", saved.id] });
      // The saved plan's charge stops may have changed.
      qc.invalidateQueries({ queryKey: ["trips", "next-stop", saved.id] });
    },
    onError: (e) => {
      // Changed elsewhere: the list still has it as it was, name and all.
      if (changedTrip(e)) qc.invalidateQueries({ queryKey: ["savedTrips"] });
    },
  });
  const openId = tripRef.current.id;
  const versionsQuery = useQuery({
    queryKey: ["savedTripVersions", openId],
    queryFn: () => backend.savedTripVersions(openId!),
    enabled: !!openId && !demo,
    staleTime: 30 * 1000,
  });
  // The version asked for when no answer came: it may be back, and then it is not in the list any more.
  const unansweredRef = useRef<SavedTripVersion | null>(null);
  // Undo and "Bring back": an earlier version of the open trip is stored again, and shown.
  const restoreMutation = useMutation({
    mutationFn: async (versionId: string) => {
      const { id, version, seq } = tripRef.current;
      if (!id || !version) throw new Error("open the trip again first");
      const before = unansweredRef.current?.id === versionId ? unansweredRef.current : null;
      const wanted = before ?? versionsQuery.data?.find((v) => v.id === versionId) ?? null;
      unansweredRef.current = null;
      try {
        return { seq, trip: await backend.savedTripRestore(id, { id: versionId, version }) };
      } catch (e) {
        // Asked a second time because the first answer got lost: it is done.
        const now = changedTrip(e);
        if (now && before && now.name === before.name && JSON.stringify(now.inputs) === JSON.stringify(before.inputs)) return { seq, trip: now };
        if (!(e instanceof ApiError) || e.status >= 500) unansweredRef.current = wanted;
        throw e;
      }
    },
    onSuccess: ({ seq, trip }) => {
      if (seq === tripRef.current.seq && trip.id === tripRef.current.id) openTrip(trip);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["savedTrips"] });
      qc.invalidateQueries({ queryKey: ["savedTripVersions"] });
    },
  });
  const deleteTripMutation = useMutation({
    mutationFn: (id: string) => backend.savedTripDelete(id),
    onSuccess: (_, id) => {
      qc.invalidateQueries({ queryKey: ["savedTrips"] });
      if (tripRef.current.id === id) {
        // What was said about saving it, and its Undo, go with it.
        if (!savingRef.current) saveTripMutation.reset();
        restoreMutation.reset();
        setLoadedSnapshot(null);
        // With no plan left the places are like a trip that never had one.
        setTrip({ id: null, ...(!livePlan && !liveDays && !multidaySnapshot ? { plan: null, hadPlan: false } : {}) });
      }
    },
  });

  const loadSavedTrip = (t: SavedTrip) => {
    restoreMutation.reset();
    openTrip(t);
  };
  const openTrip = (t: SavedTrip) => {
    // The one place where a saved trip becomes the open one: the record is replaced whole, and every field of the form is set.
    // How the save of the trip before went is not about this one. One still on its way goes on, and says its trip's name when it is done.
    if (!savingRef.current) saveTripMutation.reset();
    const i = t.inputs;
    setOrigin(i.origin);
    setDestination(i.destination);
    const stops = i.extra_stops ?? [];
    setExtraStops(stops);
    // Restore overnight flags if saved (multi-day trip); else zero them
    // to the new stop count. Snap saved length to current stops length
    // in case the saved payload is out of sync.
    if (Array.isArray(i.overnight_flags)) {
      const flags = stops.map((_, idx) => !!i.overnight_flags?.[idx]);
      setOvernightFlags(flags);
    } else {
      setOvernightFlags(stops.map(() => false));
    }
    // What an older trip, or one saved in the app, does not name shows as what a new trip starts with: never what the trip before it had. It is
    // not stored either, until the person changes it.
    setMaxOvernightSoCPct(typeof i.max_overnight_soc_pct === "number" ? i.max_overnight_soc_pct : 80);
    setOvernightL2Kw(typeof i.overnight_l2_kw === "number" ? i.overnight_l2_kw : DEFAULT_OVERNIGHT_KW);
    setOvernightOpts(
      Object.fromEntries(
        (i.overnight_settings ?? []).map((o) => [stopKey(o), { l2Kw: o.l2_kw, hookup: hookupById(o.hookup)?.id, ...(o.campground ? { campground: true } : {}), until: o.until, maxSocPct: o.max_soc_pct }]),
      ),
    );
    setOvernightDepartureLocal(typeof i.overnight_departure_local === "string" ? i.overnight_departure_local : "08:00");
    plannedTargetRef.current = typeof i.target_soc === "string" ? i.target_soc : "";
    if (t.plan) {
      rememberPlanned(isSavedMultiday(t.plan) ? routesOfDays(t.plan.days) : [t.plan.Routes?.[0]], {
        places: [i.origin, ...stops, i.destination],
        target: plannedTargetRef.current,
        avoidAdapter: i.has_adapter === false,
        prefs: routePrefsWire(routePrefsFromInputs(i)),
      });
    }
    setTargetSoc(typeof i.target_soc === "string" ? i.target_soc : NEW_TRIP_TARGET);
    setStartingSoc(typeof i.starting_soc === "string" ? i.starting_soc : "");
    setDriveMode(normalizeDriveMode(typeof i.drive_mode === "string" ? i.drive_mode : prefsQuery.data?.drive_mode));
    setHasAdapter(typeof i.has_adapter === "boolean" ? i.has_adapter : !!prefsQuery.data?.has_adapter);
    setRoutePrefs(routePrefsFromInputs(i));
    if (i.departure_local) {
      if (i.departure_tz) qc.setQueryData(zoneKey(i.origin), i.departure_tz);
      setDepartureAt(i.departure_local);
    } else setDepartureAt(i.departure_at ?? "", "yours"); // an old trip names none: not the one of the trip before it
    let shown: object | undefined = t.plan;
    askedRef.current++;
    setLivePlan(null);
    setLiveDays(null);
    planMutation.reset();
    adviceMutation.reset();
    multidayMutation.reset();
    setMultidaySnapshot(null);
    if (isSavedMultiday(t.plan)) {
      const p = t.plan;
      const response: TripPlanMultidayResponse = { days: p.days, total: p.total ?? totalsOf(p.days), ...(p.simulated ? { simulated: true } : {}), ...(p.far_future ? { far_future: true } : {}) };
      if (p.request) requestsRef.current.set(response, p.request);
      shown = response;
      setMultidaySnapshot({
        response,
        name: t.name,
        updatedAt: t.updated_at,
      });
      setLoadedSnapshot(null);
    } else if (t.plan) {
      setLoadedSnapshot({
        plan: t.plan,
        advice: t.advice,
        name: t.name,
        updatedAt: t.updated_at,
      });
    } else {
      setLoadedSnapshot(null);
    }
    justOpenedRef.current = i;
    setTrip({ seq: tripRef.current.seq + 1, id: t.id, opened: null, plan: t.plan && shown ? { shown, stored: t.plan, advice: t.advice } : null, hadPlan: !!t.plan, version: t.version });
  };

  // When the plan on screen leaves, and the clock at its start: as it was planned, whatever the form says by now.
  const departureOf = (plan: TripPlan): { at: string | undefined; zone: string | undefined; clock: DepartureClock } => {
    const zone = plan.start_tz ?? zoneOf(plannedEnds(plan.Routes?.[0], { origin, destination }).origin);
    const { at, clock } = madeWith(plan);
    return { zone, clock, at: departureMoment(at, clock, zone) };
  };
  // fireAdvice packages everything the advice handler needs to build
  // the LLM prompt. Reused by the auto-fire path on plan success AND
  // the explicit Analyze button on the result card.
  const fireAdvice = (plan: TripPlan) => {
    const ends = plannedEnds(plan.Routes?.[0], { origin, destination });
    if (!ends.origin || !ends.destination) return;
    const sd = stateQuery.data;
    adviceMutation.mutate({
      plan,
      origin: ends.origin.label,
      destination: ends.destination.label,
      drive_mode: driveMode || undefined,
      starting_soc: startSoc ?? sd?.battery_level_pct,
      has_adapter: hasAdapter,
      tire_fl_bar: typeof sd?.tire_pressure_fl_bar === "number" && sd.tire_pressure_fl_bar > 0 ? sd.tire_pressure_fl_bar : undefined,
      tire_fr_bar: typeof sd?.tire_pressure_fr_bar === "number" && sd.tire_pressure_fr_bar > 0 ? sd.tire_pressure_fr_bar : undefined,
      tire_rl_bar: typeof sd?.tire_pressure_rl_bar === "number" && sd.tire_pressure_rl_bar > 0 ? sd.tire_pressure_rl_bar : undefined,
      tire_rr_bar: typeof sd?.tire_pressure_rr_bar === "number" && sd.tire_pressure_rr_bar > 0 ? sd.tire_pressure_rr_bar : undefined,
      pack_kwh: typeof vehicle?.pack_kwh === "number" && vehicle.pack_kwh > 0 ? vehicle.pack_kwh : undefined,
      tire_placard_psi:
        typeof profileQuery.data?.tire_placard_psi === "number" &&
        profileQuery.data.tire_placard_psi > 0
          ? profileQuery.data.tire_placard_psi
          : undefined,
      departure_datetime: departureOf(plan).at,
    });
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    planForm().catch(() => undefined); // the failure shows from the mutation
  };

  // The plan screen in pieces: today's order (form, Plan vs actual, saved trips, result)
  // for everyone; in the look the result follows the form in the DOM
  // (so Tab and screen readers reach it first), then Plan vs actual and saved trips.
  const multiday = liveDays ?? multidaySnapshot?.response;
  const shownPlan = loadedSnapshot?.plan ?? livePlan;
  onScreenRef.current = shownPlan ?? multiday ?? null;
  // Not one that was answered with an error: that is not asked again without the person.
  planUpRef.current = !planMutation.error && !multidayMutation.error && (planMutation.isPending || multidayMutation.isPending || !!onScreenRef.current);
  // When the days on screen leave, and how their nights charge: their own, too.
  const daysWith = multiday && {
    at: departureMoment(madeWith(multiday).at, madeWith(multiday).clock, multiday.days[0]?.start_tz ?? zoneOf(plannedEnds(multiday.days[0]?.plan.Routes?.[0], { origin, destination }).origin)),
    stays: madeWith(multiday).stays,
  };
  // The saved trip by days on screen, for an answer that comes in after it left.
  const snapshotRef = useRef(multidaySnapshot);
  snapshotRef.current = multidaySnapshot;
  // The trip's request, for the truck picked now: a saved one can be from another truck, with its pack and plug.
  const replanBase = (): TripPlanMultidayRequest | null => {
    const planned = (multidaySnapshot ? requestsRef.current.get(multidaySnapshot.response) : undefined) ?? buildMultidayRequest();
    if (!planned) return null;
    const { vehicle_id: from, pack_kwh: _pack, ...rest } = planned;
    if (!vehicle) return rest;
    if (from === vehicle.rivian_vehicle_id) return planned;
    return {
      ...rest,
      vehicle_id: vehicle.rivian_vehicle_id,
      ...(vehicle.pack_kwh ? { pack_kwh: vehicle.pack_kwh } : {}),
      tesla_ok: !!rest.has_adapter || !vehicleNeedsTeslaAdapter(profileQuery.data, vehicle.model_year),
    };
  };
  const hasResult = !!(shownPlan ?? multiday);
  const departureZone = departureZoneName(departureAt, departureClock, startZone);
  // The line over a result names the charge that plan was made with, not what the form would assume now. An opened trip's plan says its own.
  const shown = shownPlan ?? multiday;
  const openedPlan = !!shown && (shown === loadedSnapshot?.plan || shown === multidaySnapshot?.response);
  const departsAt = !shown ? undefined : "days" in shown ? shown.days[0]?.departure_soc : shown.Routes?.[0]?.Waypoints?.[0]?.DepartureSoC;
  const lineSoc = !shown ? formSoc : openedPlan && departsAt ? String(Math.round(departsAt)) : (madeSocRef.current.get(shown) ?? formSoc);
  const routeSummary = formatRouteSummary({ ...routeBar, startingSoc: lineSoc, departureZone });
  const resultKey = shown ?? null;
  return {
    routeBar,
    departurePlanned,
    origin,
    destination,
    setOrigin,
    setDestination,
    extraStops,
    setExtraStops,
    overnightFlags,
    setOvernightFlags,
    maxOvernightSoCPct,
    setMaxOvernightSoCPct,
    overnightL2Kw,
    setOvernightL2Kw,
    optsFor,
    updateOvernight,
    overnightDepartureLocal,
    setOvernightDepartureLocal,
    targetSoc,
    setTargetSoc,
    plannedTargetRef,
    startingSoc,
    setStartingSoc,
    startSoc,
    lineSoc,
    autoStart,
    chargeLimit,
    driveMode,
    setDriveMode,
    hasAdapter,
    setHasAdapter,
    routePrefs,
    setRoutePrefs,
    departureAt,
    setDepartureAt,
    aiEnabled,
    ownedQuery,
    vehicle,
    stateQuery,
    socLoading: ownedQuery.isLoading || stateQuery.isLoading,
    profileQuery,
    startQuery,
    currentPosition,
    qcEarly,
    homeQuery,
    home,
    favoritesQuery,
    favorites,
    favoritesMutation,
    saveAsFavorite,
    homeUnset: homeQuery.data?.set === false,
    lastTripApplied,
    setLastTripApplied,
    prefsQuery,
    prefsApplied,
    setPrefsApplied,
    autoReplanAfterAddRef,
    replanAfterEdit,
    planMutation,
    adviceMutation,
    hasOvernightStops,
    multidayMutation,
    qc,
    savedTripsQuery,
    loadedSnapshot,
    multiday,
    multidaySnapshot,
    // "Re-plan from here" answered: the new days take the place of the ones they were asked for. When another trip was opened since, or this one
    // planned again, those are no longer here and the answer is dropped. The request to save, and to re-plan from next time, has the stops that
    // were sent.
    applyReplan: (a: ReplanAnswer) => {
      const shown = snapshotRef.current;
      if (a.opened !== tripRef.current.seq || !shown || shown.response.days !== a.days) return;
      forgetNotPlanned();
      const merged = mergeReplan(a.days, a.fromDay, a.resp);
      requestsRef.current.set(merged, requestAfter(a.base, a.fromDay, a.sent));
      madeForRef.current.set(merged, madeForRef.current.get(shown.response) ?? PART);
      madeSocRef.current.set(merged, madeSocRef.current.get(shown.response) ?? formSoc);
      madeWithRef.current.set(merged, madeWith(shown.response));
      const was = plannedTripOf(a.days[0]?.plan.Routes?.[0]);
      if (was) rememberPlanned(routesOfDays(merged.days), { ...was, anyTruck: undefined }); // the days before keep theirs
      setMultidaySnapshot({ ...shown, response: merged, replan: { fromDay: a.fromDay, position: a.position, mid: a.mid, from: a.from } });
    },
    replanBase,
    opened: tripRef.current.seq,
    shownPlan,
    daysWith,
    setLoadedSnapshot,
    activeTripId: tripRef.current.id,
    saveTripMutation,
    // The version the last save replaced, while the form is still what was saved.
    undoId: saveTripMutation.data && saveTripMutation.data.id === tripRef.current.id && saveSeqRef.current === tripRef.current.seq && savedFormRef.current === formTrip ? saveTripMutation.data.previous_id : undefined,
    saveIsOfOpenTrip: saveSeqRef.current === tripRef.current.seq,
    earlierVersions: versionsQuery.data ?? [],
    // The open saved trip has changes that are not stored: bringing a version back would drop them.
    unsavedChanges: !!tripRef.current.opened && JSON.stringify(tripRef.current.opened.fields) !== JSON.stringify(fields),
    restoreMutation,
    deleteTripMutation,
    loadSavedTrip,
    fireAdvice,
    departureOf,
    planForm,
    onSubmit,
    hasResult,
    routeSummary,
    departureZone,
    departureClock,
    leaves,
    startZone,
    zoneOf,
    resultKey,
    needsStop: askedForStop,
    // Until a plan is asked for again.
    noPlanAfterReload: noPlanAfterReload && planMutation.isIdle && multidayMutation.isIdle && !onScreenRef.current,
  };
}
