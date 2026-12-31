import { useMemo, useRef, useState, type ReactNode } from "react";
import { decodePolyline } from "../lib/polyline";
import { WAY_LIGHT } from "../map/ways";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { PlanCompare } from "../components/PlanVsActual";
import { TripCardSheet } from "../components/TripCardSheet";
import { TripNameForm } from "../components/TripNameForm";
import { ProLimitNotice } from "../components/ProLimitNotice";
import { Card, ErrorBox, PageHeader, Spinner } from "../components/ui";
import { ENERGY_ESTIMATED_NOTE, energyKWhText, ESTIMATED_FIGURE, isEnergyEstimated } from "../lib/energyEstimated";
import { attachRoutes, chargesAllQuery, drivesAllQuery, drivesRoutesQuery } from "../lib/activityLists";
import { ApiError, backend, type Charge, type Drive } from "../lib/api";
import { chargePlaceLabel } from "../lib/chargePlace";
import { useDesignPreview } from "../lib/config";
import { appPath, detailPath, inDemo } from "../lib/demo";
import { displayTimeZone, durationSeconds } from "../lib/format";
import { batterySpan } from "../lib/historyImport";
import { usePreferences, type DistanceUnit } from "../lib/preferences";
import { proLimitOf, retryUnlessLimit } from "../lib/proLimit";
import {
  addedCharge, costView, deleteOwnTrip, DIRECTION_COLOR, editTripPath, fetchWholeTrip, hasMeteredEnergy, insightText, minutesText, plural, refName, ROAD_TRIPS_PATH, tripDates, tripDayLabel, tripDistance, troubleTitle, unknownCosts, wayLabel, wholeTripPath,
  type ChargingTrouble, type CostView, type WholeTrip, type WholeTripDay,
} from "../lib/wholeTrip";
import { DrivesOverviewMap } from "../map/DrivesOverviewMap";

// One road trip, there and back: the map, the totals, what stood out, each day with the saved plan that covers it, and the charging trouble
// (design key whole_trip).
export default function WholeTripPage() {
  const { id = "" } = useParams();
  const { distanceUnit } = usePreferences();
  const q = useQuery({ queryKey: ["ledger", "trip", id], queryFn: () => fetchWholeTrip(id), staleTime: 60_000, retry: retryUnlessLimit(1) });
  const fromList = (useLocation().state as { roadTrips?: boolean } | null)?.roadTrips;
  const back = <Link to={appPath(fromList ? ROAD_TRIPS_PATH : "/activity")} className="text-sm text-neutral-400 hover:text-neutral-200">Back to Activity</Link>;
  if (q.isPending) return <Spinner />;
  if (q.isError) {
    const limit = proLimitOf(q.error);
    const missing = q.error instanceof ApiError && q.error.status === 404;
    return (
      <div className="space-y-4">
        <PageHeader title="Trip" actions={back} />
        {limit ? <ProLimitNotice limit={limit} /> : <ErrorBox title={missing ? "This trip can't be found" : "Couldn't load this trip"} detail={missing ? "Its drives may have been merged, edited or deleted." : "Try again in a moment."} />}
      </div>
    );
  }
  return <Loaded t={q.data} unit={distanceUnit} back={back} />;
}

const ACTION = "min-h-11 rounded-md px-2 text-sm text-neutral-300 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300";

function Loaded({ t, unit, back }: { t: WholeTrip; unit: DistanceUnit; back: ReactNode }) {
  const drivesQ = useQuery(drivesAllQuery());
  const chargesQ = useQuery(chargesAllQuery());
  const drives = useMemo(() => new Map((drivesQ.data ?? []).map((d) => [d.ID, d])), [drivesQ.data]);
  const charges = useMemo(() => new Map((chargesQ.data ?? []).map((c) => [c.ID, c])), [chargesQ.data]);
  const unpriced = new Set(t.insights.filter((i) => i.code === "unpriced").flatMap((i) => i.charge_ids ?? []));
  const foreign = foreignCharges(t);
  const cost = costView(t.trip.cost, t.days.reduce((s, d) => s + d.estimated_cost, 0), t.trip.unpriced_sessions, t.currency, foreign.size, unknownCosts(t.trip.charge_ids, chargesQ.data ? charges : null));
  const vehicles = useQuery({ queryKey: ["vehicles", "owned"], queryFn: () => backend.listOwnedVehicles(), staleTime: 5 * 60_000, enabled: !inDemo() });
  const model = vehicles.data?.vehicles?.find((v) => v.rivian_vehicle_id === t.trip.vehicle_id)?.model ?? "";
  const [sharing, setSharing] = useState(false);
  const [naming, setNaming] = useState(false);
  const rename = useRef<HTMLButtonElement>(null);
  const n = t.days.length;
  const dates = tripDates(t.trip.started_at, t.trip.ended_at);
  const length = `${n} ${n === 1 ? "day" : "days"}${t.in_progress ? " so far" : ""}`;
  return (
    <div className="space-y-4" data-testid="whole-trip">
      <PageHeader
        title={t.trip.name || dates}
        wrap
        subtitle={t.trip.name ? undefined : `Trip, ${length}`}
        actions={inDemo() ? back : <span className="flex items-center gap-4"><button ref={rename} type="button" onClick={() => setNaming(true)} aria-expanded={naming} data-testid="trip-rename" className={ACTION}>Rename</button><button type="button" onClick={() => setSharing(true)} data-testid="trip-card-open" className={ACTION}>Share</button>{back}</span>}
      />
      {naming && <TripNameForm id={t.trip.trip_id} name={t.trip.name ?? ""} dates={dates} onDone={() => { setNaming(false); rename.current?.focus(); }} />}
      {t.trip.name && <p className="text-sm text-neutral-400" data-testid="trip-dates">{dates}, {length}</p>}
      <OwnTrip t={t} />
      {sharing && <TripCardSheet trip={t} vehicleModel={model} cost={cost} onClose={() => setSharing(false)} />}
      {t.in_progress && <p role="status" className="text-sm text-neutral-400">Still on the way. The figures are so far.</p>}
      {(drivesQ.isError || chargesQ.isError) && <p role="status" className="text-xs text-amber-300">Some drives or charges couldn't be loaded, so the map and the lists are incomplete. {chargesQ.isError ? "The cost may leave out a charge with no price." : "The totals are not affected."}</p>}
      {drivesQ.data || drivesQ.isPending ? <TripMap t={t} loading={drivesQ.isPending} drives={drives} charges={charges} /> : null}
      <Totals t={t} unit={unit} cost={cost} />
      <Insights t={t} unit={unit} />
      {t.days.some((d) => d.plan_status === "pro") && <ProLimitNotice limit={{ code: "pro_required" }} feature="plan-vs-actual" />}
      {t.days.map((d) => (
        <Day key={d.date} d={d} t={t} unit={unit} drives={drives} charges={charges} listed={!!chargesQ.data} unpriced={unpriced} foreign={foreign} />
      ))}
      <Trouble t={t} />
    </div>
  );
}

// What only own road trips add: changing the choice, removing the grouping, and saying what is missing from it (design key own_trips).
function OwnTrip({ t }: { t: WholeTrip }) {
  const on = useDesignPreview("own_trips") && !inDemo();
  const { state } = useLocation(); // where "Back to Activity" leads, also after the change
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const ask = useRef<HTMLButtonElement>(null);
  const del = useMutation({
    mutationFn: () => deleteOwnTrip(t.trip.trip_id),
    onSuccess: () => {
      navigate(ROAD_TRIPS_PATH, { replace: true });
      void qc.invalidateQueries({ queryKey: ["ledger"], refetchType: "none" }); // read again where they are shown next, not here, where this trip is gone
    },
  });
  if (!on) return null;
  if (t.replaced_by) {
    return <p className="text-sm text-neutral-400" data-testid="trip-replaced">You made your own trip from these drives and charges: <Link to={wholeTripPath(t.replaced_by.trip_id)} className="text-emerald-400 underline underline-offset-2">{refName(t.replaced_by)}</Link>.</p>;
  }
  const drives = t.own?.missing_drives ?? 0, charges = t.own?.missing_charges ?? 0;
  const one = drives + charges === 1;
  const gone = [drives > 0 && plural(drives, "drive"), charges > 0 && plural(charges, "charge")].filter(Boolean).join(" and ");
  const keep = () => { setAsking(false); ask.current?.focus(); };
  return (
    <div className="space-y-3">
      {gone && <p role="status" className="text-sm text-amber-300" data-testid="trip-missing">{gone} of this trip {one ? "is" : "are"} no longer in your history, so the figures leave {one ? "it" : "them"} out.</p>}
      <div className="-ml-2 flex flex-wrap items-center gap-2">
        <Link to={editTripPath(t.trip.trip_id)} state={state} data-testid="trip-edit" className={`${ACTION} inline-flex items-center`}>Edit activities</Link>
        {t.own && <button ref={ask} type="button" aria-expanded={asking} onClick={() => setAsking(true)} data-testid="trip-delete" className={ACTION}>Delete trip</button>}
      </div>
      {asking && (
        <div role="alertdialog" aria-label="Delete this trip?" aria-describedby="trip-delete-what" onKeyDown={(e) => { if (e.key === "Escape" && !del.isPending) keep(); }} className="rounded-md border border-rose-500/40 bg-rose-500/10 p-3 text-sm">
          <p className="font-medium text-neutral-100">Delete this trip?</p>
          <p id="trip-delete-what" className="mt-1 text-neutral-300">Only the grouping and its name go. Your drives and charges stay. If Rivolt finds a trip in them by itself, that one is listed again.</p>
          {del.isError && <p role="alert" className="mt-2 text-red-400">The trip wasn't deleted. Try again in a moment.</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={del.isPending} onClick={() => del.mutate()} data-testid="trip-delete-yes" className="min-h-11 rounded-md bg-rose-700 px-3 text-sm font-medium text-white hover:bg-rose-600 disabled:opacity-50">{del.isPending ? "Deleting" : "Delete trip"}</button>
            <button type="button" autoFocus disabled={del.isPending} onClick={keep} className="min-h-11 rounded-md border border-neutral-700 px-3 text-sm text-neutral-200 hover:border-neutral-500 disabled:opacity-50">Keep it</button>
          </div>
        </div>
      )}
    </div>
  );
}

const foreignCharges = (t: WholeTrip) => new Set(t.insights.filter((i) => i.code === "other_currency").flatMap((i) => i.charge_ids ?? []));

function localLeaves(lines: { ID: string; RoutePolyline?: string }[], directions: WholeTrip["directions"]): boolean {
  const points = (local: boolean) => lines.filter((d) => ((directions[d.ID] ?? "local") === "local") === local).flatMap((d) => decodePolyline(d.RoutePolyline ?? ""));
  const way = points(false), local = points(true);
  const span = (i: number) => {
    let low = Infinity, high = -Infinity;
    for (const p of [...way, ...local]) [low, high] = [Math.min(low, p[i]), Math.max(high, p[i])];
    return high - low;
  };
  const near = 0.02 * Math.hypot(span(0), span(1));
  return local.some((q) => !way.some((p) => Math.hypot(p[0] - q[0], p[1] - q[1]) < near));
}

function TripMap({ t, loading, drives, charges }: { t: WholeTrip; loading: boolean; drives: Map<string, Drive>; charges: Map<string, Charge> }) {
  const navigate = useNavigate();
  const routesQ = useQuery(drivesRoutesQuery());
  const rows = t.trip.drive_ids.flatMap((id) => drives.get(id) ?? []);
  const twoWay = Object.values(t.directions).includes("out") && Object.values(t.directions).includes("back");
  const lines = attachRoutes(rows, routesQ.data).map((d) => ({ ...d, color: DIRECTION_COLOR[t.directions[d.ID] ?? "local"], way: (twoWay && t.directions[d.ID] !== "local" ? t.directions[d.ID] : "") as "out" | "back" | "" }));
  const stops = t.trip.charge_ids.flatMap((id) => {
    const c = charges.get(id);
    return c ? [{ id, lat: c.Lat, lon: c.Lon, tip: `${chargeName(c)}, ${hasMeteredEnergy(c) ? energyKWhText(c, 0) : addedCharge(c) ? "no energy recorded" : "nothing added"}` }] : [];
  });
  const seen = new Set(Object.values(t.directions));
  // A stretch driven while there is named only when it leaves the two ways by enough to be seen: over 2% of the trip's span.
  const routed = attachRoutes(rows, routesQ.data).map((d) => d.RoutePolyline ?? "").join(" ");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `routed` is what the lines are made of
  const localShows = useMemo(() => localLeaves(lines, t.directions), [routed, t.directions]);
  const legend = [
    ...(seen.has("out") ? [{ color: DIRECTION_COLOR.out, light: twoWay ? WAY_LIGHT.out : undefined, label: twoWay ? wayLabel(t, "out") : "Way there" }] : []),
    ...(seen.has("back") ? [{ color: DIRECTION_COLOR.back, light: twoWay ? WAY_LIGHT.back : undefined, label: twoWay ? wayLabel(t, "back") : "Way back" }] : []),
    ...(seen.has("local") && (!twoWay || localShows) ? [{ color: DIRECTION_COLOR.local, label: "While there" }] : []),
    { color: "#f59e0b", label: "Charging" },
  ];
  // Drawn once, with the routes: the map is rebuilt when its set of drives changes, not when a route arrives later.
  if (!loading && rows.length === 0) return null;
  if (loading || routesQ.isPending) return <div className="h-[380px] animate-pulse rounded-lg border border-neutral-800 bg-neutral-900/50" />;
  return <DrivesOverviewMap drives={lines} stops={stops} legend={legend} height={380} onSelect={(id) => navigate(detailPath("drives", id))} onStop={(id) => navigate(detailPath("charges", id))} />;
}

function Fact({ label, value, note, estimated }: { label: string; value: string; note?: string; estimated?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-neutral-500">{label}</dt>
      <dd className={`text-lg font-medium tabular-nums text-neutral-100 ${estimated ? "underline decoration-dotted underline-offset-4" : ""}`}>{value}</dd>
      {note && <dd className="text-xs text-neutral-500">{note}</dd>}
    </div>
  );
}

function efficiency(miPerKWh: number | null, unit: DistanceUnit): string {
  if (miPerKWh == null) return "—";
  return unit === "mi" ? `${miPerKWh.toFixed(2)} mi/kWh` : `${(miPerKWh / 0.6213711922).toFixed(2)} km/kWh`;
}

function Totals({ t, unit, cost }: { t: WholeTrip; unit: DistanceUnit; cost: CostView }) {
  return (
    <Card title="Totals">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3 lg:grid-cols-5" data-testid="trip-totals">
        <Fact label="Distance" value={tripDistance(t.trip.miles, unit)} />
        <Fact label="Energy used" value={`${Math.round(t.trip.kwh_used)} kWh`} />
        <Fact label="Efficiency" value={efficiency(t.trip.efficiency_mi_per_kwh, unit)} />
        <Fact label="Charging time" value={minutesText(t.charging_min)} note={t.fast_min > 0 ? `${minutesText(t.fast_min)} fast charging` : undefined} />
        <Fact label="Charging cost" value={cost.text ?? (t.trip.unpriced_sessions > 0 ? "No price yet" : "—")} note={cost.notes.join(". ") || undefined} estimated={cost.estimated} />
      </dl>
    </Card>
  );
}

function Insights({ t, unit }: { t: WholeTrip; unit: DistanceUnit }) {
  if (t.insights.length === 0) return null;
  return (
    <Card title="What stood out">
      <ul className="space-y-2 text-sm text-neutral-200" data-testid="trip-insights">
        {t.insights.map((i, k) => (
          <li key={k} data-insight={i.code}>
            {i.date && <span className="text-neutral-500">{tripDayLabel(i.date)}: </span>}
            {insightText(i, unit)}
            {/* One link, to the first of them: each day marks its own charges that have no price. */}
            {i.code === "unpriced" && !inDemo() && i.charge_ids?.[0] && (
              <> <Link to={detailPath("charges", i.charge_ids[0])} className="text-emerald-400 underline underline-offset-2">{i.charge_ids.length === 1 ? "Add its price" : "Add the first price"}</Link></>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() });

function Trouble({ t }: { t: WholeTrip }) {
  if (t.trouble.length === 0) return null;
  return (
    <Card title="Charging trouble">
      <ul className="space-y-4" data-testid="trip-trouble">
        {t.trouble.map((x) => <TroubleStop key={x.charge_ids[0]} x={x} />)}
      </ul>
    </Card>
  );
}

function TroubleStop({ x }: { x: ChargingTrouble }) {
  return (
    <li className="text-sm">
      <div className="text-xs text-neutral-500">{tripDayLabel(x.date)}, {clock(x.started_at)}{x.network && ` · ${x.network}`}</div>
      <div className="mt-0.5 text-neutral-100">{troubleTitle(x)}</div>
      {x.reasons.length > 0 && (
        <ul className="mt-1 list-disc pl-5 text-neutral-400">
          {x.reasons.map((r) => <li key={r.state}>{r.text}{r.count > 1 && ` (${r.count} times)`}</li>)}
        </ul>
      )}
      <p className="mt-1 text-neutral-300">
        {x.worked ? (
          <>What worked: <Link to={detailPath("charges", x.worked.charge_id)} className="underline underline-offset-2">the session at {clock(x.worked.started_at)}</Link>, {x.worked.kwh != null && `${Math.round(x.worked.kwh)} kWh in `}{minutesText(x.worked.minutes)}.</>
        ) : "No session worked here."}
      </p>
    </li>
  );
}

const ROWS = 6;

function Day({ d, t, unit, drives, charges, listed, unpriced, foreign }: { d: WholeTripDay; t: WholeTrip; unit: DistanceUnit; drives: Map<string, Drive>; charges: Map<string, Charge>; listed: boolean; unpriced: Set<string>; foreign: Set<string> }) {
  const [all, setAll] = useState(false);
  const trouble = new Set(t.trouble.flatMap((x) => x.charge_ids));
  const ds = d.drive_ids.flatMap((id) => drives.get(id) ?? []);
  const cs = d.charge_ids.flatMap((id) => charges.get(id) ?? []);
  // Failed plug-ins are one line that points at Charging trouble, not a row each.
  const failed = cs.filter((c) => trouble.has(c.ID) && !addedCharge(c)).length;
  const rows = [
    ...ds.map((x) => ({ at: x.StartedAt, node: <DriveRow key={x.ID} d={x} unit={unit} /> })),
    ...cs.filter((c) => addedCharge(c) || c.Cost > 0).map((x) => ({ at: x.StartedAt, node: <ChargeRow key={x.ID} c={x} unpriced={unpriced.has(x.ID)} /> })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const cost = costView(d.cost, d.estimated_cost, d.unpriced_sessions, t.currency, d.charge_ids.filter((id) => foreign.has(id)).length, unknownCosts(d.charge_ids, listed ? charges : null));
  const quiet = d.drive_ids.length === 0 && d.charge_ids.length === 0;
  const facts = [
    d.miles > 0 && tripDistance(d.miles, unit),
    d.kwh_used > 0 && `${Math.round(d.kwh_used)} kWh used`,
    d.efficiency_mi_per_kwh != null && efficiency(d.efficiency_mi_per_kwh, unit),
    d.charging_min > 0 && `${minutesText(d.charging_min)} charging`,
    d.start_soc != null && d.end_soc != null && `${Math.round(d.start_soc)}% to ${Math.round(d.end_soc)}%`,
  ].filter(Boolean);
  return (
    <Card title={tripDayLabel(d.date)} actions={d.charge_ids.length > 0 && cost.text ? <span className={`text-sm tabular-nums text-neutral-200 ${cost.estimated ? "underline decoration-dotted underline-offset-4" : ""}`}>{cost.text}</span> : undefined}>
      <div data-trip-day={d.date}>
        {quiet ? <p className="text-sm text-neutral-400">No drives or charges started on this day.</p> : (
          <>
            {facts.length > 0 && <p className="text-sm text-neutral-300">{facts.join(" · ")}</p>}
            {cost.notes.length > 0 && <p className="mt-1 text-xs text-neutral-500">{cost.notes.join(". ")}.</p>}
            <div className="mt-3 grid gap-x-8 gap-y-4 lg:grid-cols-2">
              <div>
                <ul className="divide-y divide-neutral-800 text-sm">{(all ? rows : rows.slice(0, ROWS)).map((r) => r.node)}</ul>
                {rows.length > ROWS && (
                  <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} className="mt-2 text-xs text-neutral-400 hover:text-neutral-200">
                    {all ? "Show fewer" : `Show ${rows.length - ROWS} more`}
                  </button>
                )}
                {failed > 0 && <p className="mt-2 text-xs text-neutral-500">Failed plug-ins on this day are under Charging trouble.</p>}
              </div>
              <DayPlan d={d} />
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

function DayPlan({ d }: { d: WholeTripDay }) {
  if (d.plan_status === "pro") return null; // said once, above the days
  if (d.plan_status === "continues") return <p className="text-sm text-neutral-400">Part of the plan shown on an earlier day.</p>;
  if (d.plans.length === 0) return <p className="text-sm text-neutral-400" data-no-plan>No plan was saved for this day.</p>;
  return (
    <div className="space-y-4">
      {d.plans.map((p) => (
        <section key={`${p.saved_trip_id}-${p.day ?? 0}`} aria-label={`Plan: ${p.name}`} data-trip-plan={p.status}>
          <h3 className="text-sm font-medium text-neutral-100">{p.name}{p.day ? `, day ${p.day}` : ""}</h3>
          {p.status === "suggested" && (
            <p className="mt-1 text-xs text-neutral-400">This looks like the plan for this day, but it isn't confirmed.{!inDemo() && <> <Link to="/trips/plan?tab=pva" className="underline underline-offset-2">Confirm it under Plan vs actual</Link>.</>}</p>
          )}
          {p.comparison.status === "in_progress" ? <p className="mt-1 text-sm text-neutral-400">We'll compare when you're home.</p> : <PlanCompare comparison={p.comparison} />}
        </section>
      ))}
    </div>
  );
}

function DriveRow({ d, unit }: { d: Drive; unit: DistanceUnit }) {
  return (
    <li>
      <Link to={detailPath("drives", d.ID)} className="flex items-baseline justify-between gap-3 py-1.5 hover:text-neutral-100">
        <span className="text-neutral-300">{clock(d.StartedAt)} <span className="text-neutral-500">Drive, {minutesText(durationSeconds(d.StartedAt, d.EndedAt) / 60)}</span></span>
        <span className="shrink-0 whitespace-nowrap tabular-nums text-neutral-200">{tripDistance(d.DistanceMi, unit)}</span>
      </Link>
    </li>
  );
}

function chargeName(c: Charge): string {
  const l = chargePlaceLabel(c);
  return l === "Fast" ? "Fast charge" : l === "Home" ? "Home charge" : l === "Away" ? "Away charge" : "Charge";
}

function ChargeRow({ c, unpriced }: { c: Charge; unpriced: boolean }) {
  return (
    <li>
      <Link to={detailPath("charges", c.ID)} className="flex items-baseline justify-between gap-3 py-1.5 hover:text-neutral-100">
        <span className="text-neutral-300">{clock(c.StartedAt)} <span className="text-neutral-500">{[chargeName(c), batterySpan(c.StartSoCPct, c.EndSoCPct)].filter(Boolean).join(", ")}</span></span>
        <span className="shrink-0 whitespace-nowrap tabular-nums text-neutral-200">{unpriced && <span className="mr-2 text-xs text-amber-300">No price</span>}{!hasMeteredEnergy(c) ? <span className="text-neutral-500">No energy recorded</span> : isEnergyEstimated(c) ? <span className={ESTIMATED_FIGURE} title={ENERGY_ESTIMATED_NOTE} data-energy-estimated="true">{energyKWhText(c, 0)}</span> : energyKWhText(c, 0)}</span>
      </Link>
    </li>
  );
}
