import { attachRoutes, drivesAllQuery, drivesRoutesQuery, chargesAllQuery } from "../lib/activityLists";
import { ENERGY_ESTIMATED_NOTE, ESTIMATED_FIGURE, energyKWhText, isEnergyEstimated } from "../lib/energyEstimated";
import { formatMoney } from "../lib/ledger";
import { batterySpan } from "../lib/historyImport";
import { PeriodPicker } from "../components/PeriodPicker";
import { earlyMonthFallback, filterByRange, LAST_30, periodLabel, periodPhrase, periodRange, usePeriod } from "../lib/period";
import { EarlyMonthNote, NEW_ACCOUNT_LINE, emptyMonthLine } from "../components/EarlyMonthNote";
import { displayTimeZone } from "../lib/format";
import { detailPath } from "../lib/demo";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { backend, type Charge, type Drive } from "../lib/api";
import { VehicleScopeNote } from "../components/VehicleScopeNote";
import { Card, ErrorBox, PageHeader, Spinner } from "../components/ui";
import { collapseRoundTrips, driveHasTrailer } from "../lib/drives";
import { EfficiencyView } from "../components/EfficiencyView";
import { useDesignPreview } from "../lib/config";
import { useSelectedVehicle } from "../lib/selectedVehicle";
import { ACTIVITY_VIEWS, parseActivityView, withActivityView, type ActivityView } from "../lib/activityView";
import { ChargeTable, DriveTable, labelMap } from "../components/ActivityTables";
import { chargePlaceLabel } from "../lib/chargePlace";
import { ChargesOverviewMap } from "../map/ChargesOverviewMap";
import { RoadTripLine, RoadTripsTab, useRoadTrips } from "../components/RoadTrips";
import { RouteThumb } from "../components/RouteThumb";
import { DrivesOverviewMap } from "../map/DrivesOverviewMap";
import { usePreferences } from "../lib/preferences";
import { formatDuration, durationSeconds } from "../lib/format";
import {
  buildFeed,
  chargeAddedNothing,
  chargeCostLine,
  NO_ENERGY_TEXT,
  driveMissingEnergy,
  withRoadTrips,
  type ChargeItem,
  type DriveItem,
  type ErrandItem,
  type Filter,
} from "../lib/activityFeed";
import { Icon, chargeSessionSelectedIcon, collapseIcon, driveSessionIcon, expandIcon } from "../icons";

// Activity v1 (ux-report S3): one day-grouped feed of drives and
// charges as cards, with a line for each road trip on the day it ended.

const FILTERS: { key: Filter | "trips"; label: string }[] = [
  { key: "all", label: "All" },
  { key: "drives", label: "Drives" },
  { key: "charges", label: "Charges" },
  { key: "trips", label: "Trips" },
];
const PAGE = 40;

// The router gives the page a new address a moment after it is in the address bar, so a tap right after another one would still build on the old
// one and undo the first. Both switches build on the address bar instead.
const latestParams = () => new URLSearchParams(window.location.search);

// The choice the filter shows for an address. Efficiency counts drives only, so it shows Drives; the choice made before it stays in the address
// and is back in the other views.
function chosenFilter(params: URLSearchParams, tripsOn: boolean): Filter | "trips" {
  const raw = params.get("f");
  if (tripsOn && raw === "trips") return "trips";
  if (parseActivityView(params.get("view")) === "efficiency") return "drives";
  return raw === "drives" || raw === "charges" ? raw : "all";
}

export default function ActivityPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("f");
  const filter: Filter = raw === "drives" || raw === "charges" ? raw : "all";
  // The road trips of the period, a choice of its own (?f=trips). Where they aren't switched on it isn't offered, and its address is All.
  const tripsOn = useDesignPreview("whole_trip");
  const onlyTrips = tripsOn && raw === "trips";
  const [shown, setShown] = useState(PAGE);
  const navigate = useNavigate();
  const { roundTripsEnabled, roundTripRadiusMeters, roundTripMaxGapMinutes } = usePreferences();
  // The shared calendar scope filters the feed.
  // A first visit opens on the last 30 days (the feed wants what is recent); a choice made on this device wins.
  const [period, setPeriod] = usePeriod(LAST_30);
  const baseRange = useMemo(() => periodRange(period), [period]);
  // Road trips are a list only. ?view stays in the address, so leaving them brings the earlier view back.
  const view: ActivityView = onlyTrips ? "feed" : parseActivityView(params.get("view"));
  const chosen = chosenFilter(params, tripsOn);
  // Efficiency view: the selected truck's breakdowns for the period.
  const vehiclesQ = useQuery({ queryKey: ["vehicles"], queryFn: () => backend.vehicles(), enabled: view === "efficiency", staleTime: 5 * 60_000 });
  const { selectedID: effVehicleID } = useSelectedVehicle(vehiclesQ.data);
  // The All map shows one layer at a time (Drives or Charges), not two stacked maps.
  const [mapLayer, setMapLayer] = useState<"drives" | "charges">("drives");

  const drivesQ = useQuery(drivesAllQuery());
  // Routes are fetched only for the map view, which draws them.
  const routesQ = useQuery({ ...drivesRoutesQuery(), enabled: view === "map" });
  const chargesQ = useQuery(chargesAllQuery());
  // Early in the month, with nothing recorded in it yet, follow the last 30 days instead (and say so).
  const early = useMemo(
    () => earlyMonthFallback(period, [...(drivesQ.data ?? []), ...(chargesQ.data ?? [])]),
    [period, drivesQ.data, chargesQ.data],
  );
  const range = early ? early.range : baseRange;
  // Empty-state line: a brand-new account, an explicitly chosen empty month, or another empty period.
  const noHistory = (drivesQ.data?.length ?? 0) + (chargesQ.data?.length ?? 0) === 0;
  const emptyText = noHistory
    ? NEW_ACCOUNT_LINE
    : period.kind === "month"
      ? emptyMonthLine(periodLabel(period))
      : range.start || range.end
        ? "Nothing recorded in this period. Step to another period or pick All."
        : "Nothing recorded yet. Drives and charges appear here as they happen.";
  const homeQ = useQuery({
    queryKey: ["settings", "home-location"],
    queryFn: () => backend.homeLocationGet(),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const settingsQ = useQuery({
    queryKey: ["settings", "charging"],
    queryFn: () => backend.getChargingSettings(),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const homeRate = settingsQ.data?.home_price_per_kwh ?? null;
  // Charge location badges for the table; absence just means no badge.
  const clustersQ = useQuery({
    queryKey: ["charges", "clusters"],
    queryFn: () => backend.chargeClusters(),
    staleTime: 60_000,
    enabled: view === "table",
  });
  const labelByID = useMemo(() => labelMap(chargesQ.data ?? [], clustersQ.data ?? []), [chargesQ.data, clustersQ.data]);

  // The rows behind the Table and Map views: the same period and round-trip
  // collapse as the feed, before the All/Drives/Charges filter.
  const driveRows = useMemo<Drive[]>(() => {
    const ds = filterByRange(drivesQ.data ?? [], range);
    return roundTripsEnabled ? collapseRoundTrips(ds, roundTripRadiusMeters, roundTripMaxGapMinutes) : ds;
  }, [drivesQ.data, range, roundTripsEnabled, roundTripRadiusMeters, roundTripMaxGapMinutes]);
  const chargeRows = useMemo(() => filterByRange(chargesQ.data ?? [], range), [chargesQ.data, range]);
  const recordCount =
    (filter !== "charges" ? driveRows.length : 0) + (filter !== "drives" ? chargeRows.length : 0);
  const layer: "drives" | "charges" =
    filter === "drives" ? "drives" : filter === "charges" ? "charges" : driveRows.length === 0 ? "charges" : chargeRows.length === 0 ? "drives" : mapLayer;

  const days = useMemo(() => {
    const ds = filterByRange(drivesQ.data ?? [], range);
    const merged = roundTripsEnabled
      ? collapseRoundTrips(ds, roundTripRadiusMeters, roundTripMaxGapMinutes)
      : ds;
    return buildFeed(merged, filterByRange(chargesQ.data ?? [], range), {
      home: homeQ.data?.set ? homeQ.data : null,
      filter,
    });
  }, [drivesQ.data, chargesQ.data, homeQ.data, filter, range, roundTripsEnabled, roundTripRadiusMeters, roundTripMaxGapMinutes]);

  const roadTrips = useRoadTrips(range.start ?? null, range.end ?? null, view === "feed" && filter === "all");

  const total = days.reduce((n, d) => n + d.items.length, 0);
  let budget = shown;
  const visibleDays = days
    .map((d) => {
      const items = d.items.slice(0, Math.max(0, budget));
      budget -= items.length;
      return { ...d, items };
    })
    .filter((d) => d.items.length > 0);
  const visible = withRoadTrips(visibleDays, filter === "all" ? roadTrips.trips : [], { end: range.end ?? null, more: shown < total });

  return (
    <div className="space-y-4">
      <PageHeader
        title="Activity"
        subtitle={onlyTrips ? "Trips, newest first" : tripsOn && filter === "all" && view === "feed" ? "Drives, charges and trips, newest first" : "Drives and charges, newest first"}
        // The table pages are signed-in only: no links to them in the demo.
        actions={
<PeriodPicker value={period} onChange={(p) => { setPeriod(p); setShown(PAGE); }} />
        }
      />
      <VehicleScopeNote />
      {early && <EarlyMonthNote />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Filter" className="inline-flex rounded-lg border border-neutral-800 bg-neutral-900/60 p-0.5 text-sm">
          {FILTERS.filter((f) => f.key !== "trips" || tripsOn).map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={chosen === f.key}
              onClick={() => {
                // Keep every other param: in the demo, `tab=activity` is what
                // keeps this view open.
                const next = latestParams();
                if (f.key === chosenFilter(next, tripsOn)) return;
                if (f.key === "all") next.delete("f");
                else next.set("f", f.key);
                // Another choice leaves Efficiency for its list.
                if (parseActivityView(next.get("view")) === "efficiency") next.delete("view");
                setParams(next, { replace: true });
                setShown(PAGE);
              }}
              className={`rounded-md px-3 py-1.5 ${chosen === f.key ? "bg-neutral-800 text-neutral-100" : "text-neutral-400 hover:text-neutral-100"}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        {!onlyTrips && <div role="group" aria-label="View" data-activity-views className="inline-flex rounded-lg border border-neutral-800 bg-neutral-900/60 p-0.5 text-sm">
          {ACTIVITY_VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={view === v.key}
              onClick={() => setParams(withActivityView(latestParams(), v.key), { replace: true })}
              className={`rounded-md px-3 py-1.5 ${view === v.key ? "bg-neutral-800 text-neutral-100" : "text-neutral-400 hover:text-neutral-100"}`}
            >
              {v.label}
            </button>
          ))}
        </div>}
      </div>

      {onlyTrips ? (
        <RoadTripsTab list={roadTrips} when={early ? "in the last 30 days" : periodPhrase(period)} />
      ) : view === "efficiency" ? (
        <EfficiencyView rivianVehicleID={effVehicleID} since={range.start ? range.start.toISOString() : undefined} until={range.end ? range.end.toISOString() : undefined} />
      ) : drivesQ.isLoading || chargesQ.isLoading ? (
        <Spinner />
      ) : drivesQ.isError && chargesQ.isError ? (
        <ErrorBox title="Couldn't load activity" detail={String(drivesQ.error)} />
      ) : view !== "feed" ? (
        recordCount === 0 ? (
          <Card>
            <p className="text-sm text-neutral-400">
              {emptyText}
            </p>
          </Card>
        ) : (
          <div className="space-y-5" data-activity-view={view}>
            {(drivesQ.isError || chargesQ.isError) && (
              <p role="status" className="text-xs text-amber-300">
                {drivesQ.isError ? "Drives" : "Charges"} couldn't be loaded, so this view is incomplete.
              </p>
            )}
            {view === "map" && filter === "all" && driveRows.length > 0 && chargeRows.length > 0 && (
              <div role="group" aria-label="Map layer" data-activity-layers className="inline-flex rounded-lg border border-neutral-800 bg-neutral-900/60 p-0.5 text-sm">
                {([["drives", "Drives", driveRows.length], ["charges", "Charges", chargeRows.length]] as const).map(([k, l, n]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={layer === k}
                    onClick={() => setMapLayer(k)}
                    className={`rounded-md px-3 py-1.5 ${layer === k ? "bg-neutral-800 text-neutral-100" : "text-neutral-400 hover:text-neutral-100"}`}
                  >
                    {l} <span className="text-neutral-500">{n}</span>
                  </button>
                ))}
              </div>
            )}
            {filter !== "charges" && driveRows.length > 0 && (view !== "map" || layer === "drives") && (
              <section aria-label="Drives">
                {filter === "all" && <h2 className="mb-2 text-xs uppercase tracking-wide text-neutral-500">Drives</h2>}
                <Card>
                  {view === "map" ? (
                    <DrivesOverviewMap drives={attachRoutes(driveRows, routesQ.data)} onSelect={(id) => navigate(detailPath("drives", id))} height={380} />
                  ) : (
                    <DriveTable drives={driveRows} compact />
                  )}
                </Card>
              </section>
            )}
            {filter !== "drives" && chargeRows.length > 0 && (view !== "map" || layer === "charges") && (
              <section aria-label="Charges">
                {filter === "all" && <h2 className="mb-2 text-xs uppercase tracking-wide text-neutral-500">Charges</h2>}
                <Card>
                  {view === "map" ? (
                    <ChargesOverviewMap charges={chargeRows} onSelect={(id) => navigate(detailPath("charges", id))} height={380} />
                  ) : (
                    <ChargeTable charges={chargeRows} labelByID={labelByID} compact />
                  )}
                </Card>
              </section>
            )}
          </div>
        )
      ) : visible.length === 0 ? (
        <Card>
          <p className="text-sm text-neutral-400">
            {emptyText}
          </p>
        </Card>
      ) : (
        <div className="space-y-5" data-ui-feed>
          {(drivesQ.isError || chargesQ.isError) && (
            <p role="status" className="text-xs text-amber-300">
              {drivesQ.isError ? "Drives" : "Charges"} couldn't be loaded, so this feed is incomplete.
            </p>
          )}
          {visible.map((d) => (
            <section key={d.day} aria-label={d.day}>
              <h2 className="mb-2 text-xs uppercase tracking-wide text-neutral-500">{dayLabel(d.day)}</h2>
              <ul className="space-y-2">
                {d.trips.map((t) => <li key={t.trip_id} data-kind="trip"><RoadTripLine t={t} currency={roadTrips.currency} /></li>)}
                {d.items.map((it) =>
                  it.kind === "drive" ? (
                    <li key={it.drive.ID} data-kind="drive"><DriveCard item={it} /></li>
                  ) : it.kind === "charge" ? (
                    <li key={it.charge.ID} data-kind={it.fast ? "fast" : "charge"}><ChargeCard item={it} homeRate={homeRate} /></li>
                  ) : (
                    <li key={it.drives[0].drive.ID} data-kind="drive"><ErrandsRow item={it} /></li>
                  ),
                )}
              </ul>
            </section>
          ))}
          {shown < total && (
            <button
              type="button"
              onClick={() => setShown((n) => n + PAGE)}
              className="w-full rounded-lg border border-neutral-800 py-2 text-sm text-neutral-300 hover:bg-neutral-900"
            >
              Show more
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function dayLabel(key: string): string {
  const d = new Date(`${key}T12:00:00`);
  if (Number.isNaN(d.getTime())) return key;
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function timeRange(a: string, b: string): string {
  const f = (s: string) =>
    new Date(s).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() });
  return `${f(a)}–${f(b)}`;
}

const CARD = "block rounded-xl border border-neutral-800 bg-neutral-900/50 p-3 hover:border-neutral-700";

function DriveCard({ item }: { item: DriveItem }) {
  const d = item.drive;
  const title = item.from || item.to ? `${item.from ?? "Away"} → ${item.to ?? "Away"}` : "Drive";
  const missing = driveMissingEnergy(d);
  const dur = d.DrivingSeconds && d.DrivingSeconds > 0 ? d.DrivingSeconds : durationSeconds(d.StartedAt, d.EndedAt);
  return (
    <Link to={detailPath("drives", d.ID)} className={`${CARD} flex items-center gap-3`}>
      <RouteThumb driveId={d.ID} />
      <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-neutral-100"><Icon svg={driveSessionIcon} className="mr-1" />{title}</span>
        <span className="tabular-nums text-sm text-neutral-200">{d.DistanceMi.toFixed(1)} mi</span>
      </div>
      <div className="mt-1 flex items-baseline justify-between gap-2 text-xs text-neutral-500">
        <span>
          {timeRange(d.StartedAt, d.EndedAt)} · {formatDuration(dur)}
          {(d.round_trip_legs ?? 1) > 1 && <span data-round-trip-legs> · round trip, {d.round_trip_legs} drives</span>}
          {driveHasTrailer(d) === true && <span data-drive-trailer> · trailer</span>}
        </span>
        {missing ? (
          <span className="text-amber-300">no energy recorded</span>
        ) : d.estimated_cost != null ? (
          <span className="tabular-nums underline decoration-dotted underline-offset-4">
            {formatMoney(d.estimated_cost, d.estimated_currency || "USD")}
          </span>
        ) : (
          <span>{d.EnergyUsedKWh.toFixed(1)} kWh</span>
        )}
      </div>
      </div>
    </Link>
  );
}

function ChargeCard({ item, homeRate }: { item: ChargeItem; homeRate: number | null }) {
  const c: Charge = item.charge;
  const cost = chargeCostLine(c, homeRate);
  // The shared label (lib/chargePlace); the feed's geofence guess only
  // where the server gave no place.
  const label = chargePlaceLabel(c);
  const where =
    label === "Fast" ? "Fast charge" : label === "Home" ? "Home charge" : label === "Away" ? "Away charge"
    : item.fast ? "Fast charge" : item.atHome ? "Home charge" : "Charge";
  const energyEst = c.EnergyAddedKWh > 0 && isEnergyEstimated(c);
  const nothing = chargeAddedNothing(c);
  const energy = nothing ? NO_ENERGY_TEXT : c.EnergyAddedKWh > 0 ? energyKWhText(c) : "no energy recorded";
  return (
    <Link to={detailPath("charges", c.ID)} className={CARD}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-neutral-100">
          <Icon svg={chargeSessionSelectedIcon} className={`mr-1 ${item.fast ? "text-amber-400" : "text-emerald-400"}`} />
          {where} <span className="text-neutral-500">{c.StartSoCPct && c.EndSoCPct ? <>{Math.round(c.StartSoCPct)}→{Math.round(c.EndSoCPct)}%</> : batterySpan(c.StartSoCPct, c.EndSoCPct)}</span>
        </span>
        <span
          className={`tabular-nums text-sm ${nothing ? "text-neutral-400" : c.EnergyAddedKWh > 0 ? "text-neutral-200" : "text-amber-300"} ${energyEst ? ESTIMATED_FIGURE : ""}`}
          title={energyEst ? ENERGY_ESTIMATED_NOTE : undefined}
          data-energy-estimated={energyEst ? "true" : undefined}
        >
          {energy}
        </span>
      </div>
      <div className="mt-1 flex items-baseline justify-between gap-2 text-xs text-neutral-500">
        <span>{timeRange(c.StartedAt, c.EndedAt)}</span>
        <span
          className={`tabular-nums ${cost.tone === "missing" ? "text-amber-300" : cost.tone === "est" ? "underline decoration-dotted underline-offset-4" : ""}`}
        >
          {cost.text}
        </span>
      </div>
    </Link>
  );
}

function ErrandsRow({ item }: { item: ErrandItem }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-neutral-800 bg-neutral-900/30">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-baseline justify-between gap-2 p-3 text-left"
      >
        <span className="text-sm text-neutral-200">
          <Icon svg={open ? collapseIcon : expandIcon} className="mr-1" />
          {/* Recorded drives, not rows: a merged round trip counts as its legs. */}
          {item.drives.reduce((n, d) => n + (d.drive.round_trip_legs ?? 1), 0)} short drives
        </span>
        <span className="tabular-nums text-xs text-neutral-400">
          {item.miles.toFixed(1)} mi{item.cost != null ? ` · ${formatMoney(item.cost, item.currency || "USD")}` : ""}
        </span>
      </button>
      {open && (
        <ul className="space-y-2 border-t border-neutral-800 p-2">
          {item.drives.map((d) => (
            <li key={d.drive.ID}><DriveCard item={d} /></li>
          ))}
        </ul>
      )}
    </div>
  );
}
