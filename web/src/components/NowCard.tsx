import { useChargingSettings, useHomeLocation, useVehicleNow } from "../lib/useNowInputs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { displayTimeZone } from "../lib/format";
import { formatScheduleStart, nextScheduledStartMin } from "../lib/chargingSchedule";
import { useIsFetching, useQuery } from "@tanstack/react-query";
import { unanswered } from "../lib/useSettled";
import { Link } from "react-router-dom";
import { useImpersonationTarget } from "../lib/impersonation";
import { backend, type VehicleImage, type VehicleState } from "../lib/api";
import {
  advanceTripDistance,
  chargerLabel,
  computeNow,
  formatEta,
  isChargingActive,
  isDrivingGear,
  freshnessLine,
  nowAlerts,
  statusPill,
  SLEEP_HYSTERESIS_SEC,
  type NowView,
  type OdoTrack, isOld, shapeView
} from "../lib/nowState";
import { formatMoney } from "../lib/ledger";
import AccessRefusedNotice, { accessRefused } from "./AccessRefusedNotice";
import NowHeroV2, { nowChip } from "./NowHeroV2";
import { ChargePowerRow, ChargeSeriesProvider, NowChargeGraph } from "./NowChargeGraph";
import { DriveGraph, DriveGraphPlaceholder, DriveWayLine, legendNote, useDriveDestination, useDriveSeriesState } from "./DriveGraph";
import { driveProgress, toGo } from "../lib/nowAnswer";
import { useKeptRoom } from "../lib/useSettled";
import { ParkedGraph, ParkedGraphPlaceholder, ParkedRows, useParkedSeries } from "./ParkedGraph";
import { openSleepSince, parkedSummary } from "../lib/parkedSeries";
import NowSlot, { shownCharge, pickFix, slotShown, slotView, type SlotDrive } from "./NowSlot";
import { useDesignPreview } from "../lib/config";
import { inDemo } from "../lib/demo";
import { cabinValue, comfortParts } from "../lib/comfort";
import { ChargerWarning, ClosureNote, EnergySplit, cellsText, chargerWarning } from "./NowFacts";
import { otaNowLine, otaStepFromState } from "../lib/truckHealth";
import { cardHeight, cardKind, placeholderHeight, rememberCardHeight, hadDestination } from "../lib/nowCardSize";
import { formatDistance, usePreferences, type DistanceUnit } from "../lib/preferences";

// The Now card (ux-slice-spec §3): one state-driven hero for the
// selected vehicle. Composed from /api/state plus a few cached
// endpoints, never from Rivian's live-session feed, so it renders in
// replay mode. Fields the source never provides are hidden, not shown
// as "—" (NQ15).

type Tracker = {
  asleepSinceMs: number | null;
  peakKw: number;
  odo: OdoTrack | null;
  lastAt: string;
};

const EMPTY: Tracker = {
  asleepSinceMs: null,
  peakKw: 0,
  odo: null,
  lastAt: "",
};

// Folds each new frame into the client-side observations the state
// machine needs: how long it's been asleep, where this charge began,
// the peak kW, and a monotonic odometer.
function advance(t: Tracker, s: VehicleState, nowMs: number): Tracker {
  if (s.at === t.lastAt) return t;
  const next: Tracker = { ...t, lastAt: s.at };
  const asleep = (s.power_state || "").toLowerCase() === "sleep" && !isDrivingGear(s) && !isChargingActive(s);
  // The frame itself says the truck was asleep at s.at, so a client
  // joining an asleep truck doesn't restart the 2-minute debounce.
  const frameMs = new Date(s.at).getTime();
  // First sight of an already-asleep truck shows Asleep at once; the
  // 2-minute debounce only guards transitions watched happening.
  const seed = (Number.isFinite(frameMs) ? frameMs : nowMs) - SLEEP_HYSTERESIS_SEC * 1000;
  next.asleepSinceMs = asleep ? (t.asleepSinceMs ?? (t.lastAt === "" ? seed : (Number.isFinite(frameMs) ? frameMs : nowMs))) : null;
  if (isChargingActive(s)) {
    next.peakKw = Math.max(t.peakKw, s.charger_power_kw || 0);
  } else if (!s.charger_status?.toLowerCase().startsWith("chrgr_sts_connected")) {
    next.peakKw = 0;
  }
  const odoMi = s.odometer_km / 1.609344;
  if (isDrivingGear(s) && odoMi > 0) {
    const atMs = new Date(s.at).getTime() || nowMs;
    next.odo = advanceTripDistance(t.odo, odoMi, atMs);
  } else {
    next.odo = null;
  }
  return next;
}

// The card while its data is on the way, as tall as the card was last time (a charging or driving card with its graph is taller than a parked one),
// else as tall as a parked card, so what is under it does not jump down when it arrives. Before
// the vehicle list has answered it is the truck the user last picked.
export function NowCardSkeleton({ vehicleID }: { vehicleID?: string }) {
  const last = placeholderHeight(vehicleID);
  return (
    <section aria-label="Now" data-testid="now-skeleton" className="rounded-xl border border-neutral-800 bg-neutral-900/60 p-5">
      <div
        style={last ? { height: last - 42 } : undefined}
        className={`${last ? "" : "h-[36.6875rem] min-[900px]:h-[24.75rem]"} animate-pulse rounded bg-neutral-800/60`}
      />
    </section>
  );
}

export default function NowCard({
  vehicleID,
  vehicleName,
  packKwh,
  images,
  model,
  showTelemetryLink = true,
}: {
  vehicleID: string;
  vehicleName: string;
  packKwh: number | null;
  images?: VehicleImage[];
  model?: string | null;
  // /live needs a signed-in session, so the public demo turns it off.
  showTelemetryLink?: boolean;
}) {
  // Live is hidden while impersonating (matches AppLayout).
  const impersonating = useImpersonationTarget() != null;
  const { distanceUnit, temperatureUnit } = usePreferences();
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const stopMeasuring = useRef<(() => void) | null>(null);
  const reading = useIsFetching(unanswered) > 0;
  const stateQ = useQuery({
    queryKey: ["rivian", "state", vehicleID],
    queryFn: () => backend.vehicleState(vehicleID),
    refetchInterval: (q) => stateRefetchMs(q.state.data),
    retry: 1,
  });
  const homeQ = useHomeLocation();
  const chargingQ = useChargingSettings();
  const sleepSince = useMemo(() => new Date(Date.now() - 2 * 86_400_000).toISOString(), []);
  const sleepQ = useQuery({
    queryKey: ["sleepActivity", "now", vehicleID],
    queryFn: () => backend.sleepActivity(sleepSince, vehicleID),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const [tracker, setTracker] = useState<Tracker>(EMPTY);
  const state = stateQ.data;
  useEffect(() => {
    if (state) setTracker((t) => advance(t, state, Date.now()));
  }, [state]);
  // GET /now: the server's state, freshness inputs and charge baseline.
  // Null when absent (an older server): fall back to the
  // client-derived path below.
  const nowQ = useVehicleNow(vehicleID);
  const server = nowQ.data ?? null;

  // Server-side baselines: the open charge row carries the session's
  // true start SoC and peak kW (the client only sees frames since the
  // page opened). Newest row counts only if it's contiguous with now.
  const chargesQ = useQuery({
    queryKey: ["charges", "recent", vehicleID],
    queryFn: () => backend.recentCharges(3),
    // Only needed when /now isn't available.
    enabled: !!state && isChargingActive(state) && nowQ.isFetched && !server,
    refetchInterval: 60_000,
    retry: 0,
  });
  const openCharge = useMemo(() => {
    if (!state) return null;
    const at = new Date(state.at).getTime();
    const row = (chargesQ.data ?? []).find((c) => c.VehicleID === vehicleID);
    if (!row) return null;
    const end = new Date(row.EndedAt).getTime();
    // Always contiguous with now: prod has closed rows still marked
    // charging_active (MQ5), so FinalState alone isn't enough.
    const start = new Date(row.StartedAt).getTime();
    const contiguous = Number.isFinite(end) && end > 0 && at - end < 10 * 60_000 && at >= end - 60_000;
    const stillOpen =
      row.FinalState === "charging_active" &&
      (!Number.isFinite(end) || end <= 0 || row.EndedAt.startsWith("0001")) &&
      Number.isFinite(start) && at - start >= 0 && at - start < 72 * 3_600_000;
    const open = contiguous || stillOpen;
    return open ? row : null;
  }, [chargesQ.data, state, vehicleID]);

  // The tracker catches up in an effect, a render after the frame arrives: without it an asleep truck's first draw reads as a parked one
  // with a stale reading, and its graph's room is drawn short. advance() leaves a frame it has folded in as it is.
  const seen = state ? advance(tracker, state, nowMs) : tracker;
  const view = useMemo<NowView | null>(() => {
    if (!state) return null;
    const home = homeQ.data?.set ? homeQ.data : null;
    return computeNow({
      state,
      nowMs,
      asleepSinceMs: seen.asleepSinceMs,
      socAtChargeStart: server?.charge ? server.charge.soc_start : openCharge ? openCharge.StartSoCPct : null,
      peakKw: server?.charge
        ? Math.max(server.charge.peak_kw, seen.peakKw)
        : openCharge
          ? Math.max(openCharge.MaxPowerKW, seen.peakKw)
          : null,
      server,
      packKwh,
      homeRate: chargingQ.data?.home_price_per_kwh ?? null,
      home,
    });
  }, [state, nowMs, seen.asleepSinceMs, seen.peakKw, openCharge, server, packKwh, homeQ.data, chargingQ.data]);

  // An old reading keeps the layout of what the truck was doing (lib/nowState shapeView).
  const old = view != null && isOld(view);
  const shape = view != null ? shapeView(view) : null;
  const driveQ = useQuery({
    queryKey: ["rivian", "live-drive", vehicleID],
    queryFn: () => backend.liveDrive(vehicleID),
    enabled: shape?.kind === "driving",
    refetchInterval: 15_000,
    retry: 0,
  });

  // The truck's own session figures while charging (range added, rate, elapsed), the same read the Live page makes.
  const sessionQ = useQuery({
    queryKey: ["rivian", "live-session", vehicleID],
    queryFn: () => backend.liveSession(vehicleID),
    enabled: view?.kind === "charging",
    refetchInterval: 15_000,
    retry: 0,
  });

  // Design "now_parked_graph": the last 24 hours of the battery on a parked, plugged or asleep truck, with the sleeps and
  // wake-ups. Without a line to draw (parked a few minutes, no data, an older server) the card is as it was.
  const parkedKind = shape != null && (shape.kind === "parked" || shape.kind === "plugged" || shape.kind === "asleep");
  const parkedKindOn = useDesignPreview("now_parked_graph") && parkedKind;
  const { series: parkedSeries, pending: parkedPending, waiting: parkedWaiting, fresh: parkedFresh } = useParkedSeries(vehicleID, parkedKindOn, state?.odometer_km, state?.battery_level_pct);
  // The room is held only while the first answer is awaited. With no graph to put in it (nothing yet, or the read failed) it goes and the map
  // is back, however late that was: where the truck is matters more than a still page.
  const parkedRoom = parkedPending;
  // Driving: the speed from the start of the drive to now, the battery as a second line, read from
  // the stored samples at the card's own pace. Too short a drive: no graph, and the card is as it was.
  const driveGraphOn = shape?.kind === "driving";
  const driveDest = useDriveDestination(vehicleID, driveGraphOn && !old);
  const driveStartedMs = driveQ.data ? Date.parse(driveQ.data.started_at) : NaN;
  const { series: driveSeries, pending: drivePending, failed: driveFailed } = useDriveSeriesState(vehicleID, driveGraphOn, driveStartedMs);
  // The frame is there from the first moment the drive is known, with "Drive just started" until the line has enough to draw, so the card does not change height a minute in.
  const driveFrame = driveGraphOn && Number.isFinite(driveStartedMs);
  const driveErrored = driveQ.errorUpdatedAt > driveQ.dataUpdatedAt;
  // A read that has given up is not waited for again when the next refresh asks, or its room would open and close at every one.
  const driveOut = driveQ.isPending && !driveErrored;
  const driveKept = useKeptRoom(driveFrame || (driveGraphOn && driveOut), driveGraphOn ? vehicleID : null) && !driveFrame && !driveOut;
  // The figures under a drive's graph have a room of their own, filled from /now's drive or the drive's read, and kept the same way.
  const driveFigures = !!nowQ.data?.drive || !!driveQ.data;
  const figuresOut = driveGraphOn && ((nowQ.isPending && nowQ.failureCount === 0) || (!nowQ.data?.drive && driveOut));
  const figuresKept = useKeptRoom(figuresOut || (driveGraphOn && driveFigures), driveGraphOn ? vehicleID : null) && !figuresOut && !driveFigures;
  // The chip, the graph's pill and its header say one parked time. The state run restarts at every wake-up, so a parked truck's chip
  // takes the server's own parked-since from the series when it has one, and shows no time until the series has answered (or failed, or taken
  // about 3 s), so the time never changes by hours a moment after the card draws.
  const chipView =
    view != null && view.kind === "parked" && parkedWaiting
      ? { ...view, stateSinceMs: null }
      : view != null && parkedSeries?.parked_since && view.kind === "parked"
        ? { ...view, stateSinceMs: Date.parse(parkedSeries.parked_since) }
        : view;
  // An asleep truck's chip says the same: its time is the start of the sleep the series shows (the card's own run restarts when the page opens
  // on an asleep truck), none while the series is out or when that sleep began before the window.
  const asleepOn = view?.kind === "asleep" && parkedKindOn;
  const fromSeries = asleepOn && parkedSeries && parkedFresh ? openSleepSince(parkedSeries) : undefined;
  const chipAsleepSince = asleepOn && parkedWaiting ? null : fromSeries === undefined ? tracker.asleepSinceMs : fromSeries;

  const kind = cardKind(shape?.kind ?? "parked");
  // The card's height as drawn (it grows when the graph arrives): remembered for the next load's placeholder. On a wide screen the card is
  // `display: contents` (its parts sit in the page grid): then it is the parts' span, and the parts are what is watched.
  const measureRef = useCallback(
    (el: HTMLElement | null) => {
      stopMeasuring.current?.();
      stopMeasuring.current = null;
      if (!el || typeof ResizeObserver === "undefined") return;
      const height = () => {
        if (getComputedStyle(el).display !== "contents") return el.getBoundingClientRect().height;
        const r = [...el.children].map((c) => c.getBoundingClientRect());
        return r.length ? Math.max(...r.map((x) => x.bottom)) - Math.min(...r.map((x) => x.top)) : 0;
      };
      const hero = () => el.querySelector(":scope > [data-now-v2]")?.getBoundingClientRect().height;
      // While the hold applies the box is at least the remembered height: that is the memory read back, not a measurement, so it is not saved.
      // A card taller than the hold (its graph has arrived beside a shorter left side) is a measurement, and is saved.
      const held = () => {
        const box = el.querySelector(":scope > [data-now-v2]") as HTMLElement | null;
        const min = parseFloat(box?.style.minHeight ?? "");
        return Number.isFinite(min) && box!.getBoundingClientRect().height <= min + 1;
      };
      // Nor while the page's first reads are out (lib/useSettled): a height from before the card has its content would be held over it.
      const settling = () => document.documentElement.hasAttribute("data-settling");
      // The page can stop waiting with reads still out: a card measured then is short, and leaving now would keep that height.
      const save = () => { if (!settling() && !reading && !held()) rememberCardHeight(vehicleID, true, kind, height(), hero()); };
      // Nothing is read for boxes reported as 0 (see ArcGauge).
      const ro = new ResizeObserver((entries) => { if (entries.some((e) => e.contentRect.height > 0)) save(); });
      const watch = () => {
        ro.disconnect();
        ro.observe(el);
        for (const c of el.children) ro.observe(c);
        save();
      };
      const mo = new MutationObserver(watch);
      mo.observe(el, { childList: true });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-settling"] });
      watch();
      stopMeasuring.current = () => {
        ro.disconnect();
        mo.disconnect();
      };
    },
    [vehicleID, kind, reading],
  );
  if (stateQ.isLoading) return <NowCardSkeleton vehicleID={vehicleID} />;
  if (!state || !view || !shape) {
    return (
      <section aria-label="Now" className="space-y-2">
        {accessRefused(server) && <AccessRefusedNotice />}
        <div className="rounded-xl border border-neutral-800 bg-neutral-900/60 p-5">
          <p className="text-sm text-neutral-300">Rivolt can't reach {vehicleName} right now.</p>
          <p className="mt-1 text-xs text-neutral-500">Reconnecting. The last known values appear here when available.</p>
        </div>
      </section>
    );
  }

  const failed = (sleepQ.data ?? []).slice(-1)[0]?.failed_sleeps ?? 0;
  const alerts = nowAlerts({
    view,
    state,
    vehicleName,
    // The record's own count is only for a server with no /now (/now answers null there). While /now is out, or after a read of it that
    // failed, the count would add a line that the next answer takes back.
    failedSleepsToday: nowQ.data === null ? failed : 0,
    failedSleeps6h: server ? server.failed_sleeps_6h : null,
    tireMinBar: server?.tire_pressure_min_bar ?? null,
  });
  const currency = chargingQ.data?.home_currency || "USD";
  const offline = view.kind === "offline";
  // Plugged in but not charging, and a schedule for today that applies here is still to
  // start: say when ("charging starts 11:00 PM (schedule)"). Not when it is holding at its limit.
  const schedStart =
    view.kind === "plugged" && !view.atLimit ? nextScheduledStartMin(state?.charging_schedules, new Date(), displayTimeZone()) : null;
  const scheduleText = schedStart != null ? `charging starts ${formatScheduleStart(schedStart)} (schedule)` : null;
  const pill = statusPill(view);
  // Only while the frame is live: a stale or offline truck shows none, so an old "Pet mode on" never reads as current.
  const comfort = offline || view.stale ? [] : comfortParts(state);
  // Only from a live reading; a parked truck's doors sit beside where it is, a charging one's trouble under its power.
  const fresh = !offline && !view.stale;
  const warning = fresh ? chargerWarning(view.kind, state) : null;
  const closures = fresh && view.kind !== "driving" && view.kind !== "charging" ? <ClosureNote state={state} /> : null;
  const cabin = offline || view.stale ? null : cabinValue(state, temperatureUnit);
  // While the truck says it is installing a software update and the frame is live: it explains why the truck may stop answering.
  // The truck's own update step from the live state (`ota_step`): the one source Now and the Truck page share.
  const update = offline || view.stale ? null : otaStepFromState(state);
  const installing = update?.key === "installing" ? update : null;
  const critical = view.critical && !offline;
  const tone = offline ? "text-neutral-500" : critical ? "text-rose-300" : "text-neutral-100";
  // The state's figures replace the picture and the rows (shown once, not twice).
  // Parked, the map sits on the state's fix (the demo has none of its own, so the server sends its public sample point).
  // The server's sample point (the demo), then the live state's fix; a sleeping truck may have none (a restart while asleep), so the server's last recorded position comes last.
  const fix = pickFix(server?.location, state.latitude, state.longitude, server?.last_fix);
  const showSlot = slotShown(shape, fix);
  // With the parked graph (or while its first answer is awaited) the graph is the card's content: the map gives way to one line.
  const holdHeight = cardHeight(vehicleID, true, kind, true);
  const parkedMapGone = parkedKindOn && (parkedSeries != null || parkedRoom);
  // Charging: the figures as rows beside the graph, the truck picture and the chip that says power and finish time, as on the iPhone.
  const soft = showSlot && shape.kind === "charging";
  const dq = driveQ.data ?? null;
  // The drive so far comes from /now (the recorder's open drive row, the same for a real and a simulated drive); the Live read stands in for
  // a server that does not send it yet. Efficiency is the distance shown over the energy shown.
  const sd = server?.drive ?? null;
  // The same figure as the "Trip so far" row: the client's clamped odometer track over the server's number.
  const liveTripMi = dq ? Math.max(0, (tracker.odo ? tracker.odo.max : 0) - dq.start_odometer_mi, dq.distance_mi) : 0;
  const slotDrive: SlotDrive | null = sd
    ? { tripMi: sd.distance_mi, elapsed_sec: sd.duration_s, energy_used_kwh: sd.energy_kwh, effMiPerKwh: sd.efficiency_mi_per_kwh }
    : dq
      ? {
          tripMi: liveTripMi,
          elapsed_sec: dq.elapsed_sec,
          energy_used_kwh: dq.energy_used_kwh,
          effMiPerKwh: dq.soc_used_pct >= 1 && dq.energy_used_kwh > 0 && liveTripMi >= 1 ? liveTripMi / dq.energy_used_kwh : null,
        }
      : null;
  // The drive's way line: only on a live drive with the truck's own destination, from the drive's start to its arrival time.
  const etaMs = driveDest.destination && !offline && !view.stale ? Date.parse(driveDest.destination.eta) : NaN;
  const progress = driveFrame ? driveProgress(driveStartedMs, etaMs, nowMs) : null;
  const way = progress != null ? <DriveWayLine progress={progress} startedMs={driveStartedMs} toGo={toGo(etaMs, nowMs)} /> : null;
  const parkedPlace = parkedPlaceText(view, homeQ.data?.label, distanceUnit);
  const answerFirst = soft || shape.kind === "driving" ? showSlot : parkedSeries != null || parkedRoom || (parkedKind && showSlot);
  // The figures' room while the reads that fill them are out (charging: /now; driving: /now, or the Live drive read for an older server).
  // What has already answered is shown in that room; a read that failed, or is silent past the card's hold, is not waited for.
  const nowOut = nowQ.isPending && nowQ.failureCount === 0;
  const figuresPending = (shape.kind === "charging" && nowOut) || (driveGraphOn && (nowOut || (!sd && driveOut)));
  const figures = (
    <NowSlot
      view={slotView(shape)}
      old={old}
      nowMs={nowMs}
      unit={distanceUnit}
      currency={currency}
      gear={state.gear}
      mode={state.drive_mode}
      fix={fix}
      soft={soft}
      placeLabel={view.place === "home" ? homeQ.data?.label || "Home" : null}
      noMap={parkedMapGone}
      placeText={parkedPlace}
      session={sessionQ.data?.active ? sessionQ.data : null}
      charge={shownCharge(server?.charge ?? null, sessionQ.data ?? null, view.chargeFlavor)}
      drive={slotDrive}
    />
  );
  const slotNode = figuresPending || figuresKept ? (
    <div data-testid={figuresKept ? "now-slot-kept" : "now-slot-pending"} className={shape.kind === "charging" ? "min-h-[118px]" : "min-h-[83px]"}>{figures}</div>
  ) : (
    figures
  );

  const chipText = nowChip(chipView ?? view, chipAsleepSince, pill.text, { charger: chargerLabel(view.chargeFlavor, !!sessionQ.data?.is_rivian_charger), unit: distanceUnit });
  // The chip says the age of an old reading ("Last seen 14 min ago"); when it does not ("Offline", asleep), the last line does.
  const oldLine = old ? freshnessLine(view, !/ ago|just now/.test(chipText)) : "";

  const alertList = alerts.map((a) => {
        const cls =
          a.tone === "rose"
            ? "border-rose-500/40 bg-rose-950/30 text-rose-200"
            : "border-amber-500/30 bg-amber-950/20 text-amber-200";
        const body = <span>{a.text}</span>;
        return a.to ? (
          <Link key={a.id} data-settle-gone to={a.to} className={`block rounded-lg border px-3 py-2 text-sm ${cls}`}>
            {body}
          </Link>
        ) : (
          <div key={a.id} data-settle-gone role="status" className={`rounded-lg border px-3 py-2 text-sm ${cls}`}>
            {body}
          </div>
        );
      });

  return (
    <section ref={measureRef} aria-label="Now" data-ui-area="hero" className="flex flex-col gap-2">
      <ChargeSeriesProvider vehicleId={vehicleID} enabled={soft} asOfMs={old ? view.lastContactMs : undefined}>
      <NowHeroV2
        view={shape}
        idle={offline}
        vehicleID={vehicleID}
        images={images}
        model={model}
        stateSlot={showSlot ? slotNode : null}
        chip={chipText}
        holdHeight={holdHeight}
        holdPending={parkedPending || (driveGraphOn && (drivePending || driveOut))}
        soft={answerFirst}
        placeNote={closures}
        between={soft ? (shape.powerKw != null || (warning && view.kind === "charging") ? <>{shape.powerKw != null && <ChargePowerRow powerKw={shape.powerKw} />}{warning && view.kind === "charging" && <ChargerWarning warning={warning} className="mt-1" />}</> : null) : way ?? (driveGraphOn && (old ? hadDestination(vehicleID) : driveDest.expected) ? <div aria-hidden className="h-[34px]" /> : null)}
        destination={driveDest}
        parkedChange={parkedSeries ? parkedSummary(parkedSeries, view.soc > 0 ? view.soc : null) : null}
        placeRow={parkedMapGone && !!parkedPlace && !!fix}
        tempsPending={old && nowQ.isPending}
        graph={soft ? <><NowChargeGraph nowMs={nowMs} nowPct={view.soc} targetPct={view.limitPct} etaHours={shape.etaHours} tempUnit={temperatureUnit} old={old} offline={offline || shape.starting} cells={fresh ? cellsText(state, temperatureUnit) : null} />{!offline && !view.stale && sessionQ.data?.active && <EnergySplit session={sessionQ.data} />}</> : parkedSeries ? <ParkedGraph series={parkedSeries} unit={distanceUnit} nowPct={view.soc > 0 ? view.soc : null} oldAt={old ? view.lastContactMs : null} /> : parkedRoom ? <ParkedGraphPlaceholder old={old} /> : driveFrame ? <DriveGraph failed={driveFailed} series={driveSeries} startedMs={driveStartedMs} nowMs={nowMs} unit={distanceUnit} nowPct={view.soc > 0 ? view.soc : null} note={legendNote(old ? undefined : state.gear, state.drive_mode)} startNamed={way != null} old={old} /> : driveKept || (driveGraphOn && driveOut) ? <DriveGraphPlaceholder unit={distanceUnit} note={legendNote(old ? undefined : state.gear, state.drive_mode)} text={driveKept ? (driveErrored ? "Couldn't load this graph." : "Nothing to graph yet.") : undefined} /> : null}
        parkedRows={parkedSeries ? <ParkedRows series={parkedSeries} unit={distanceUnit} /> : parkedRoom ? <div aria-hidden className="hidden h-[110px] min-[900px]:block" /> : null}
        nowMs={nowMs}
        // The graph's figures say the time asleep today.
        asleepTodayS={parkedSeries || parkedRoom ? null : (server?.asleep_today_s ?? null)}
        pillTone={pill.tone}
        ambient={server?.ambient}
        cabin={cabin}
        tone={tone}
        critical={critical}
        // Without a slot (an old charging reading) the rows say what there is, the power and time left included.
        rows={showSlot ? [] : details(view, tracker, driveQ.data ?? null, nowMs, currency)}
        extra={
          <>
            {/* The gear and the drive mode sit under the drive graph; with none drawn they are said here. */}
            {driveGraphOn && !driveFrame && !driveKept && !driveOut && legendNote(old ? undefined : state.gear, state.drive_mode) && (
              <p data-testid="now-drive-note" className="mt-2 text-xs text-neutral-300">
                {legendNote(old ? undefined : state.gear, state.drive_mode)}
              </p>
            )}
            {scheduleText && (
              <p data-testid="now-schedule" className="mt-2 text-xs text-neutral-400">
                {scheduleText}
              </p>
            )}
            {installing && (
              <p data-testid="now-installing" className="mt-2 text-xs text-neutral-300">
                {otaNowLine(installing)}
              </p>
            )}
            {warning && !(soft && view.kind === "charging") && <ChargerWarning warning={warning} className="mt-2" />}
            {comfort.length > 0 && (
              <p data-testid="now-comfort" className="mt-2 text-xs text-neutral-300">
                {comfort.join(" · ")}
              </p>
            )}
          </>
        }
        // Only when the picture is old; a live truck's chip already says the state and since when.
        footer={
          oldLine ? (
            <p data-testid="now-freshness" className="pointer-events-none relative mt-3 text-xs text-neutral-500">
              {oldLine}
            </p>
          ) : null
        }
        telemetryLink={!impersonating && showTelemetryLink}
      />
      </ChargeSeriesProvider>
      {accessRefused(server) && (
        <div data-settle-gone>
          <AccessRefusedNotice />
        </div>
      )}
      {alertList}
    </section>
  );
}

// How often /state is read: every 2 s while driving (the speed moves, as in the Live panel), 15 s otherwise.
// The query stops with the tab (React Query does not refetch a hidden tab by default).
export function stateRefetchMs(s: VehicleState | undefined, demo: boolean = inDemo()): number {
  // The public demo replays drives in gear D and shares one request budget, so it keeps the slow rate.
  return !demo && s && isDrivingGear(s) ? 2_000 : 15_000;
}

// The parked graph's place line: the saved place the truck is at, else how far from home (the distance says it is away); nothing when
// there is no home or no fix.
export function parkedPlaceText(v: NowView, homeLabel: string | undefined, unit: DistanceUnit): string | null {
  if (v.place === "home") return `At ${homeLabel || "Home"}`;
  if (v.place === "away") return v.kmFromHome != null ? `${formatDistance(v.kmFromHome, unit, { fine: true })} from home` : "Away";
  return null;
}

function details(
  v: NowView,
  t: Tracker,
  drive: { distance_mi: number; start_odometer_mi: number; soc_used_pct: number; energy_used_kwh: number } | null,
  nowMs: number,
  currency: string,
): { k: string; v: string }[] {
  const rows: { k: string; v: string }[] = [];
  if (v.kind === "driving") {
    // Monotonic distance from the client's clamped odometer track; the
    // server's LiveDrive number is the fallback.
    // Server-owned start odometer; the client's monotonic max only
    // clamps on top. Hidden until the server has the drive.
    if (!drive) return rows;
    const tripMi = Math.max(0, (t.odo ? t.odo.max : 0) - drive.start_odometer_mi, drive.distance_mi);
    if (tripMi > 0) rows.push({ k: "Trip so far", v: `${tripMi.toFixed(1)} mi` });
    // Suppressed until it can't be absurd (spec §3.2b). Miles and kWh
    // are both the server's whole-drive figures.
    if (drive.distance_mi >= 1 && drive.soc_used_pct >= 1 && drive.energy_used_kwh > 0) {
      rows.push({ k: "Efficiency", v: `${(drive.distance_mi / drive.energy_used_kwh).toFixed(1)} mi/kWh` });
    }
    return rows;
  }
  if (v.kind === "charging") {
    if (v.powerKw != null) rows.push({ k: "Power", v: `${v.powerKw.toFixed(v.powerKw < 10 ? 1 : 0)} kW` });
    // The truck's own figure plainly (it is Rivian's, as its app shows it); ours is an estimate and says so.
    if (v.etaHours != null) rows.push({ k: "Time left", v: v.etaSource === "truck" ? formatEta(v.etaHours, nowMs, false) : `${formatEta(v.etaHours, nowMs)} · est.` });
    if (v.energyKwh != null && v.energyKwh > 0) rows.push({ k: "Added", v: `${v.energyKwh.toFixed(1)} kWh est.` });
    if (v.costSoFar) rows.push({ k: "Cost so far", v: `${formatMoney(v.costSoFar.amount, currency)} · home rate` });
    else if (v.priceUnknown) rows.push({ k: "Price", v: "Unknown, add it after" });
    else if (v.chargeFlavor === "dcfc") rows.push({ k: "Price", v: "Estimated when it ends" });
  }
  return rows;
}
