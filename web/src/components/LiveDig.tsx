// What the Live page adds to the Now card, to dig into: this charge against the earlier ones here, the last drive and charge, and the
// week's sleep. Only reads the server already has; nothing the Now card shows is said again.
import { useMemo, useState, type ReactNode } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { backend, DETAIL_SAMPLE_LIMIT, type Charge, type Drive, type LiveSession, type Sample, type Vehicle, type VehicleState } from "../lib/api";
import { Card } from "./ui";
import { BarChart, LineChart } from "./charts";
import { formatMoney } from "../lib/ledger";
import { displayTimeZone, isActiveCharge, pct } from "../lib/format";
import { usePreferences } from "../lib/preferences";
import { clock, haversineM } from "../lib/nowState";
import { batteryGauge, Gauges, share, SplitRing, TireGauges, type Gauge } from "./LiveGauges";
import { StatusCard } from "./LiveStatus";
import { forVehicle } from "../lib/vehicleSamples";
import { powerMax } from "./LiveChargeGraph";
import { retryUnlessLimit } from "../lib/proLimit";
import { drivesAllQuery } from "../lib/activityLists";
import { chargerWarning, ChargerWarning } from "./LiveFacts";

const SAME_PLACE_M = 200;
const DC_KW = 25;
const EARLIER = 3;
const EARLIER_COLORS = ["#60a5fa", "#a78bfa", "#94a3b8"];
const NOW_COLOR = "#f59e0b";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: displayTimeZone() });

export function Figures({ rows }: { rows: { k: string; v: string | null | undefined | false; note?: string }[] }) {
  const shown = rows.filter((r) => !!r.v);
  if (shown.length === 0) return null;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
      {shown.map((r) => (
        <div key={r.k} className="min-w-0">
          <dt className="text-xs text-neutral-400">{r.k}</dt>
          <dd className="text-base font-medium tabular-nums text-neutral-100">{r.v}</dd>
          {r.note && <dd className="text-[11px] text-neutral-500">{r.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

function useSamplesOf(vehicleId: string, charges: Charge[], live: string | null) {
  return useQueries({
    queries: charges.map((c) => ({
      queryKey: ["samples", "live-curve", vehicleId, c.ID],
      queryFn: () => {
        const end = c.ID === live ? Date.now() : Date.parse(c.EndedAt);
        return backend.samples(new Date(Date.parse(c.StartedAt) - 60_000), DETAIL_SAMPLE_LIMIT, new Date(end + 60_000), vehicleId).then((r) => forVehicle(r, vehicleId));
      },
      retry: retryUnlessLimit(1),
      staleTime: c.ID === live ? 10_000 : Infinity,
      refetchInterval: c.ID === live ? 30_000 : (false as const),
      refetchIntervalInBackground: false,
    })),
  });
}

// Power against battery level: the most power seen at each percent.
export function powerCurve(samples: Sample[]): { x: number; y: number }[] {
  const at = new Map<number, number>();
  for (const s of samples) {
    if (!(s.ChargerPowerKW > 0) || !(s.BatteryLevelPct > 0)) continue;
    const p = Math.round(s.BatteryLevelPct);
    at.set(p, Math.max(at.get(p) ?? 0, s.ChargerPowerKW));
  }
  return [...at].sort((a, b) => a[0] - b[0]).map(([x, y]) => ({ x, y }));
}

// Minutes each whole ten percent took; a ten the charge did not cover from its start is left out. The one under way is marked so.
export function minutesPerTen(samples: Sample[]): { from: number; minutes: number; running?: boolean }[] {
  const rows = samples.filter((s) => s.BatteryLevelPct > 0).map((s) => ({ t: Date.parse(s.At), p: s.BatteryLevelPct })).sort((a, b) => a.t - b.t);
  if (rows.length < 2) return [];
  const last = rows[rows.length - 1];
  const reached = (p: number) => rows.find((r) => r.p >= p)?.t;
  const out: { from: number; minutes: number; running?: boolean }[] = [];
  for (let from = Math.ceil(rows[0].p / 10) * 10; from < last.p; from += 10) {
    const a = reached(from);
    const b = reached(from + 10);
    if (a != null && b != null && b > a) out.push({ from, minutes: (b - a) / 60_000 });
    else if (a != null && b == null && last.t > a) out.push({ from, minutes: (last.t - a) / 60_000, running: true });
  }
  return out;
}

function TenBars({ tens }: { tens: ReturnType<typeof minutesPerTen> }) {
  const max = Math.max(...tens.map((t) => t.minutes));
  return (
    <div data-testid="live-tens" role="img" aria-label="Minutes each ten percent of this charge took" className="flex items-end gap-1.5">
      {tens.map((t) => (
        <div key={t.from} className="flex min-w-0 flex-1 flex-col items-center">
          <span className="text-xs font-medium tabular-nums text-neutral-200">{Math.max(1, Math.round(t.minutes))} min</span>
          <div className={`mt-1 w-full rounded-t ${t.running ? "border border-dashed border-emerald-400 bg-emerald-500/15" : "bg-emerald-500/70"}`} style={{ height: Math.max(4, (t.minutes / max) * 100) }} />
          <span className="mt-1 whitespace-nowrap text-[11px] tabular-nums text-neutral-400">
            {t.from}-{t.from + 10}%
          </span>
          <span className="h-4 text-[11px] text-neutral-500">{t.running ? "so far" : ""}</span>
        </div>
      ))}
    </div>
  );
}

// Cabin temperature over a stretch of samples, drawn once it has moved by a few degrees.
export function CabinGraph({ samples, title }: { samples: Sample[]; title: string }) {
  const { temperatureUnit } = usePreferences();
  const points = samples
    .filter((p) => Number.isFinite(p.InsideTempC) && p.InsideTempC !== 0)
    .map((p) => ({ x: Date.parse(p.At), y: temperatureUnit === "c" ? p.InsideTempC : (p.InsideTempC * 9) / 5 + 32 }))
    .sort((a, b) => a.x - b.x);
  if (points.length < 2) return null;
  const ys = points.map((p) => p.y);
  if (Math.max(...ys) - Math.min(...ys) < (temperatureUnit === "c" ? 2 : 3)) return null;
  return (
    <Card title={title}>
      <LineChart ariaLabel={title} height={120} yTicks={2} xTicks={3} formatX={clock} formatY={(v) => `${Math.round(v)}°`} series={[{ points, color: "#f472b6", strokeWidth: 1.4, label: "Cabin" }]} />
    </Card>
  );
}

// The last day of the cabin while the truck stood, read once per visit.
export function CabinDay({ vehicle }: { vehicle: Vehicle }) {
  const q = useQuery({
    queryKey: ["samples", "live-cabin-day", vehicle.id],
    queryFn: () => backend.samples(new Date(Date.now() - 86_400_000), DETAIL_SAMPLE_LIMIT, new Date(), vehicle.id).then((r) => forVehicle(r, vehicle.id)),
    retry: retryUnlessLimit(1),
    staleTime: Infinity,
  });
  return <CabinGraph samples={q.data ?? []} title="Cabin temperature, last 24 hours" />;
}

// History is read once a visit. While a charge is on and its record is not there yet, it is asked for again each minute.
const HISTORY_MS = 5 * 60_000;
function useCharges(vehicleId: string, waitForOpen = false) {
  return useQuery<Charge[]>({
    queryKey: ["charges", "all"],
    queryFn: () => backend.allCharges(),
    retry: retryUnlessLimit(1),
    staleTime: HISTORY_MS,
    refetchInterval: (q) => (waitForOpen && !q.state.data?.some((c) => c.VehicleID === vehicleId && isActiveCharge(c)) ? 60_000 : false),
    select: (all) => all.filter((c) => c.VehicleID === vehicleId),
  });
}

// Earlier charges at this place, of the same kind (fast or not), newest first.
export function earlierHere(all: Charge[], here: { latitude: number; longitude: number }, dc: boolean | null, openId: string | null): Charge[] {
  if (!here.latitude && !here.longitude) return [];
  return all
    .filter((c) => c.ID !== openId && !isActiveCharge(c) && (c.Lat !== 0 || c.Lon !== 0))
    .filter((c) => haversineM({ latitude: c.Lat, longitude: c.Lon }, here) <= SAME_PLACE_M && (dc == null || (c.MaxPowerKW > DC_KW) === dc))
    .sort((a, b) => Date.parse(b.StartedAt) - Date.parse(a.StartedAt));
}

const perKwh = (cost: number, currency: string, kwh: number) => (cost > 0 && kwh > 0 ? `${formatMoney(cost / kwh, currency || "USD")}/kWh` : null);

function EarlierList({ charges }: { charges: Charge[] }) {
  return (
    <ul data-testid="live-earlier" className="divide-y divide-neutral-800">
      {charges.map((c, i) => (
        <li key={c.ID}>
          <Link to={`/charges/${c.ID}`} className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
            <span className="flex items-center gap-2 text-neutral-200">
              <i className="inline-block h-0.5 w-3 rounded" style={{ background: EARLIER_COLORS[i] ?? "transparent" }} />
              {day(c.StartedAt)}
              <span className="text-neutral-500">
                {Math.round(c.StartSoCPct)}% to {Math.round(c.EndSoCPct)}%
              </span>
            </span>
            <span className="text-right tabular-nums text-neutral-300">
              {[c.MaxPowerKW > 0 ? `${Math.round(c.MaxPowerKW)} kW peak` : null, perKwh(c.Cost, c.Currency, c.EnergyAddedKWh)].filter(Boolean).join(" · ")}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// Power against battery level: this charge (when there is one) over the earlier ones here. Touch the graph to read it.
function Curves({ current, earlier }: { current: { x: number; y: number }[]; earlier: { charge: Charge; points: { x: number; y: number }[] }[] }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const series = [
    ...earlier.map((e, i) => ({ points: e.points, color: EARLIER_COLORS[i], strokeWidth: 1.1, label: day(e.charge.StartedAt) })),
    ...(current.length > 1 ? [{ points: current, color: NOW_COLOR, strokeWidth: 2, label: "This charge" }] : []),
  ].filter((s) => s.points.length > 1);
  if (series.length === 0) return null;
  return (
    <div data-testid="live-curves">
      <div className="mb-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-neutral-400">
        {series.map((s) => (
          <span key={s.label} className="inline-flex items-center gap-1.5">
            <i className="inline-block h-0.5 w-3 rounded" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      <LineChart
        ariaLabel="Charging power against battery level"
        height={220}
        yTicks={4}
        yDomain={[0, powerMax(Math.max(...series.flatMap((x) => x.points.map((p) => p.y))))]}
        series={series}
        formatY={(v) => `${Math.round(v)} kW`}
        formatX={(v) => `${Math.round(v)}%`}
        cursorX={cursor}
        onCursorChange={setCursor}
      />
    </div>
  );
}

// The Live view of a charge: the Now card has the finish, the battery, what was added and the cost.
export function LiveChargeDig({ vehicle, state: s, session }: { vehicle: Vehicle; state: VehicleState; session: LiveSession | null }) {
  const { temperatureUnit } = usePreferences();
  const charges = useCharges(vehicle.id, true);
  const all = charges.data ?? [];
  const open = all.find((c) => isActiveCharge(c)) ?? null;
  const powerNow = session && session.power_kw > 0 ? session.power_kw : s.charger_power_kw;
  const dc = powerNow > 0 ? Math.max(powerNow, open?.MaxPowerKW ?? 0) > DC_KW : null;
  const earlier = earlierHere(all, s, dc, open?.ID ?? null);
  const picked = earlier.slice(0, EARLIER);
  const wanted = open ? [open, ...picked] : picked;
  const read = useSamplesOf(vehicle.id, wanted, open?.ID ?? null);
  const samplesOf = (id: string) => read[wanted.findIndex((c) => c.ID === id)]?.data ?? [];
  const mine = open ? samplesOf(open.ID) : [];
  const current = useMemo(() => powerCurve(mine), [mine]);
  const before = picked.map((c) => ({ charge: c, points: powerCurve(samplesOf(c.ID)) })).filter((e) => e.points.length > 1);
  const tens = minutesPerTen(mine);
  const powers = mine.map((p) => p.ChargerPowerKW).filter((p) => p > 0);
  const hereBest = Math.max(0, ...earlier.map((c) => c.MaxPowerKW));
  const scale = Math.max(hereBest, open?.MaxPowerKW ?? 0, ...powers, powerNow);
  const warning = chargerWarning("charging", s);
  const battery = batteryGauge(s, temperatureUnit, mine, "charge");
  const peak = powers.length > 0 ? Math.max(...powers) : 0;
  const average = powers.length > 1 ? powers.reduce((a, b) => a + b, 0) / powers.length : 0;
  return (
    <div className="space-y-3">
      {warning && <ChargerWarning warning={warning} />}
      <Gauges
        items={[
          powerNow > 0 && { id: "power", title: "Power", value: `${Math.round(powerNow)}`, unit: "kW", large: true, fraction: share(powerNow, scale), caption: `of ${Math.round(scale)} kW, ${hereBest >= scale ? "your best here" : "this charge's peak"}` },
          battery && { ...battery, large: true },
          average > 0 && { id: "average", title: "Average power", value: `${Math.round(average)}`, unit: "kW", fraction: share(average, peak), caption: `of this charge's peak` },
          peak > 0 && { id: "peak", title: "Peak power", value: `${Math.round(peak)}`, unit: "kW", fraction: hereBest > 0 ? share(peak, Math.max(hereBest, peak)) : null, caption: hereBest > 0 ? `your best here: ${Math.round(hereBest)}` : null },
          priceGauge(session, all, open?.ID ?? null, dc),
          s.trip_target_soc_pct > 0 && { id: "trip", title: "Trip target", value: pct(s.trip_target_soc_pct, 0), fraction: s.trip_target_soc_pct / 100, caption: "of a full battery" },
        ]}
      />
      {session && <SplitRing session={session} />}
      <TireGauges state={s} />
      <StatusCard vehicle={vehicle} state={s} charging />
      {/* Without an earlier charge to set it against, this would be the Now card's power line again. */}
      {before.length > 0 && (
        <Card title="Power by battery level, against earlier charges here">
          <Curves current={current} earlier={before} />
        </Card>
      )}
      {tens.length > 0 && (
        <Card title="Minutes for each 10%">
          <TenBars tens={tens} />
        </Card>
      )}
      <CabinGraph samples={mine} title="Cabin temperature, this charge" />
      {earlier.length > 0 && (
        <Card title={`Earlier charges here (${earlier.length})`}>
          <EarlierList charges={earlier.slice(0, 5)} />
        </Card>
      )}
    </div>
  );
}

// This charge's price per kWh against what the account has paid for the same kind of charging.
function priceGauge(session: LiveSession | null, all: Charge[], openId: string | null, dc: boolean | null): Gauge | null {
  if (!session?.active || session.is_free_session) return null;
  const now = Number(session.current_price) / session.total_charged_energy_kwh;
  if (!Number.isFinite(now) || now <= 0) return null;
  const currency = session.current_currency || "USD";
  const past = all
    .filter((c) => c.ID !== openId && !isActiveCharge(c) && c.Cost > 0 && c.EnergyAddedKWh > 0 && (c.Currency || "USD") === currency && (dc == null || (c.MaxPowerKW > DC_KW) === dc))
    .map((c) => c.Cost / c.EnergyAddedKWh);
  const top = Math.max(now, ...past);
  const usual = past.length > 0 ? median(past) : null;
  return {
    id: "price",
    title: "Price per kWh",
    value: formatMoney(now, currency),
    fraction: usual != null ? now / top : null,
    mark: usual != null ? usual / top : null,
    caption: usual != null ? `usual ${formatMoney(usual, currency)}, highest ${formatMoney(Math.max(...past), currency)}` : null,
  };
}

// What parking has cost today, against a usual day of the last two weeks.
export function useLostToday(vehicleId: string): Gauge | null {
  const q = useDrain(vehicleId);
  const days = (q.data?.daily ?? []).slice(-15);
  const today = days[days.length - 1];
  if (!q.data || !today || today.drain_pct == null || today.day.slice(0, 10) !== new Date().toLocaleDateString("en-CA", { timeZone: q.data.tz })) return null;
  const past = days.slice(0, -1).map((d) => d.drain_pct).filter((v): v is number => v != null);
  const usual = past.length >= 3 ? median(past) : null;
  const top = Math.max(today.drain_pct, ...past);
  return {
    id: "lost",
    title: "Lost today while parked",
    value: `${today.drain_pct.toFixed(1)}%`,
    large: true,
    fraction: usual != null ? share(today.drain_pct, top) : null,
    mark: usual != null ? share(usual, top) : null,
    caption: usual != null ? `usual day ${usual.toFixed(1)}%, ring to the most: ${top.toFixed(1)}%` : null,
  };
}

const useDrain = (vehicleId: string) => useQuery({ queryKey: ["vehicle", "drain", vehicleId], queryFn: () => backend.vehicleDrain(vehicleId), retry: retryUnlessLimit(1), staleTime: HISTORY_MS });

// Waiting to charge: what this charger gave before.
export function EarlierCharges({ vehicle, state: s }: { vehicle: Vehicle; state: VehicleState }) {
  const charges = useCharges(vehicle.id);
  const earlier = earlierHere(charges.data ?? [], s, null, null);
  const picked = earlier.slice(0, EARLIER);
  const read = useSamplesOf(vehicle.id, picked, null);
  if (picked.length === 0) return null;
  return (
    <Card title={`Earlier charges here (${earlier.length})`}>
      <Curves current={[]} earlier={picked.map((c, i) => ({ charge: c, points: powerCurve(read[i]?.data ?? []) }))} />
      <EarlierList charges={earlier.slice(0, 5)} />
    </Card>
  );
}

// The last drive and the last charge, each one tap from its own page.
export function LastTimes({ vehicle }: { vehicle: Vehicle }) {
  const { distanceUnit } = usePreferences();
  const charges = useCharges(vehicle.id);
  const drives = useQuery<Drive[]>({ queryKey: ["drives", "recent"], queryFn: () => backend.drives(5), retry: retryUnlessLimit(1), staleTime: HISTORY_MS });
  const d = (drives.data ?? []).find((x) => x.VehicleID === vehicle.id);
  const c = (charges.data ?? []).find((x) => !isActiveCharge(x) && x.EndSoCPct > x.StartSoCPct);
  if (!d && !c) return null;
  const miles = d ? (distanceUnit === "km" ? d.DistanceMi * 1.609344 : d.DistanceMi) : 0;
  const efficiency = d && d.EnergyUsedKWh > 0 ? `${(miles / d.EnergyUsedKWh).toFixed(1)} ${distanceUnit}/kWh` : null;
  const row = (to: string, title: string, when: string, text: (string | null | false)[]) => (
    <Link to={to} className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
      <span className="text-neutral-200">
        {title} <span className="text-neutral-500">{day(when)}</span>
      </span>
      <span className="text-right tabular-nums text-neutral-300">{text.filter(Boolean).join(" · ")}</span>
    </Link>
  );
  return (
    <Card title="Last time">
      <div data-testid="live-last" className="divide-y divide-neutral-800">
        {d && row(`/drives/${d.ID}`, "Drive", d.StartedAt, [`${miles.toFixed(miles < 100 ? 1 : 0)} ${distanceUnit}`, efficiency])}
        {c && row(`/charges/${c.ID}`, "Charge", c.StartedAt, [`${Math.round(c.StartSoCPct)}% to ${Math.round(c.EndSoCPct)}%`, c.EnergyAddedKWh > 0 && `${c.EnergyAddedKWh.toFixed(1)} kWh`, c.Cost > 0 && formatMoney(c.Cost, c.Currency || "USD")])}
      </div>
    </Card>
  );
}

// A week of hours asleep and awake while parked; the Truck page has the longer story.
export function SleepWeek({ vehicle }: { vehicle: Vehicle }) {
  const since = useMemo(() => new Date(new Date().setHours(0, 0, 0, 0) - 6 * 86_400_000).toISOString(), []);
  const q = useQuery({ queryKey: ["sleep-activity", vehicle.id, since], queryFn: () => backend.sleepActivity(since, vehicle.id), retry: retryUnlessLimit(1), staleTime: HISTORY_MS });
  const days = (q.data ?? []).slice(-7);
  if (!days.some((d) => d.asleep_h > 0 || d.idle_awake_h > 0)) return null;
  const label = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" });
  const chart = (title: string, pick: (d: (typeof days)[number]) => number, color: string) => (
    <div>
      <p className="mb-1 text-xs text-neutral-400">{title}</p>
      <BarChart ariaLabel={title} height={90} color={color} data={days.map((d) => ({ label: label(d.day), value: pick(d) }))} formatY={(v) => `${Math.round(v)} h`} formatValue={(v) => `${v.toFixed(1)} h`} />
    </div>
  );
  return (
    <Card title="Sleep this week">
      <div data-testid="live-sleep" className="grid gap-3 lg:grid-cols-2">
        {chart("Asleep", (d) => d.asleep_h, "#6366f1")}
        {chart("Awake while parked", (d) => d.idle_awake_h, "#f59e0b")}
      </div>
      <Link to="/truck#sleep" className="mt-2 inline-flex min-h-11 items-center text-sm text-emerald-300">
        More on Truck
      </Link>
    </Card>
  );
}

// Battery lost while parked, day by day, over the last weeks. A day the truck was driven or charged throughout has no bar.
export function ParkedLoss({ vehicle }: { vehicle: Vehicle }) {
  const q = useDrain(vehicle.id);
  const days = (q.data?.daily ?? []).slice(-14);
  if (days.filter((d) => d.drain_pct != null).length < 2) return null;
  const label = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <Card title="Battery lost while parked, each day">
      <div data-testid="live-loss">
        <BarChart
          ariaLabel="Battery percent lost while parked, each day"
          height={110}
          color="#f59e0b"
          data={days.map((d) => ({ label: label(d.day), value: d.drain_pct ?? 0 }))}
          xEdges={Array.from({ length: days.length + 1 }, (_, i) => (i % 4 === 0 && i < days.length ? label(days[i].day) : ""))}
          formatY={(v) => `${v.toFixed(v < 2 ? 1 : 0)}%`}
          formatValue={(v) => `${v.toFixed(1)}% lost`}
        />
      </div>
    </Card>
  );
}

const NEAR_M = 500;

// Earlier drives that began and ended where this one does.
export function sameRoute(all: Drive[], vehicleId: string, from: { latitude: number; longitude: number }, to: { latitude: number; longitude: number }, beforeMs: number): Drive[] {
  const near = (lat: number, lon: number, p: { latitude: number; longitude: number }) => (lat !== 0 || lon !== 0) && haversineM({ latitude: lat, longitude: lon }, p) <= NEAR_M;
  return all
    .filter((d) => d.VehicleID === vehicleId && Date.parse(d.EndedAt) < beforeMs && near(d.StartLat, d.StartLon, from) && near(d.EndLat, d.EndLon, to))
    .sort((a, b) => Date.parse(b.StartedAt) - Date.parse(a.StartedAt));
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function UsualRoute({ vehicle, from, to, startedMs }: { vehicle: Vehicle; from: { latitude: number; longitude: number }; to: { latitude: number; longitude: number }; startedMs: number }) {
  const { distanceUnit } = usePreferences();
  const q = useQuery({ ...drivesAllQuery(), retry: retryUnlessLimit(1) });
  const same = sameRoute(q.data ?? [], vehicle.id, from, to, startedMs);
  if (same.length < 3) return null;
  const unit = distanceUnit === "km" ? 1.609344 : 1;
  const effs = same.filter((d) => d.EnergyUsedKWh > 0 && d.DistanceMi > 0).map((d) => (d.DistanceMi * unit) / d.EnergyUsedKWh);
  const mins = same.map((d) => (Date.parse(d.EndedAt) - Date.parse(d.StartedAt)) / 60_000).filter((m) => m > 0);
  return (
    <Card title={`Your usual on this route, from ${same.length} drives`}>
      <div data-testid="live-usual" className="space-y-3">
        <Figures
          rows={[
            { k: "Usual time", v: mins.length > 0 && `${Math.round(median(mins))} min` },
            { k: "Usual efficiency", v: effs.length > 0 && `${median(effs).toFixed(1)} ${distanceUnit}/kWh` },
          ]}
        />
        <ul className="divide-y divide-neutral-800">
          {same.slice(0, 4).map((d) => (
            <li key={d.ID}>
              <Link to={`/drives/${d.ID}`} className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
                <span className="text-neutral-200">{day(d.StartedAt)}</span>
                <span className="tabular-nums text-neutral-300">
                  {[`${Math.round((Date.parse(d.EndedAt) - Date.parse(d.StartedAt)) / 60_000)} min`, d.EnergyUsedKWh > 0 && `${((d.DistanceMi * unit) / d.EnergyUsedKWh).toFixed(1)} ${distanceUnit}/kWh`].filter(Boolean).join(" · ")}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

// Cards that share a line on a wide screen: equal heights, and one left alone takes the whole line.
export function Line({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-3 empty:hidden lg:flex-row lg:[&>*]:min-w-0 lg:[&>*]:flex-1">{children}</div>;
}
