// The Live page while charging or parked (design_preview "live_v2"): the details the Now card leaves out, in the driving view's two
// columns. A value the truck does not report has no row.
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { backend, type Charge, type Drive, type LiveSession, type Vehicle, type VehicleState } from "../lib/api";
import { Card } from "./ui";
import { num, pct } from "../lib/format";
import { detailPath } from "../lib/demo";
import { formatTemperature, usePreferences } from "../lib/preferences";
import { fieldHidden, fieldLabel } from "../lib/fieldSupport";
import { formatDriveMode } from "../lib/driveMode";
import { tireWheels } from "../lib/truckHealth";
import { chargeAddedNothing } from "../lib/activityFeed";
import { cellsText, chargerWarning, ChargerWarning, ClosureNote, closureLine, EnergySplit } from "./LiveFacts";
import {
  chargingFieldsVisible, formatBoolish, formatChargeDuration, formatChargerState, formatChargerStatus, formatClosed, formatGear,
  formatHeading, formatOpenClosed, formatOtaAvailable, formatPower, formatPrecondition, formatTitle, formatTwelveVolt, formatWindow,
  formatYesNo, timeAgo,
} from "./LivePanel";

type Row = { k: string; v: string | null | false | undefined; warn?: boolean };

function Facts({ title, rows, children, testid }: { title: string; rows: Row[]; children?: ReactNode; testid?: string }) {
  const shown = rows.filter((r): r is Row & { v: string } => !!r.v && r.v !== "—");
  if (shown.length === 0 && !children) return null;
  return (
    <Card title={title}>
      <div data-testid={testid}>
        {children}
        <dl className="space-y-2">
          {shown.map((r) => (
            <div key={r.k} className="flex items-baseline justify-between gap-3">
              <dt className="text-sm text-neutral-400">{r.k}</dt>
              <dd className={`text-right text-sm font-medium tabular-nums ${r.warn ? "text-amber-300" : "text-neutral-100"}`}>{r.v.charAt(0).toUpperCase() + r.v.slice(1)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Card>
  );
}

const WINDOWS: [keyof VehicleState, string][] = [
  ["window_front_left_closed", "front left"],
  ["window_front_right_closed", "front right"],
  ["window_rear_left_closed", "rear left"],
  ["window_rear_right_closed", "rear right"],
];

function closureRows(s: VehicleState, model: string): Row[] {
  const known = (name: string) => !s.closures_unreported?.includes(name);
  const shut = (name: string, label: string, closed: boolean): Row => ({ k: label, v: known(name) && formatClosed(closed), warn: !closed });
  const reported = WINDOWS.filter(([key]) => !!s[key]);
  const windows: Row[] =
    reported.length === WINDOWS.length && reported.every(([key]) => s[key] === "closed")
      ? [{ k: "Windows", v: "All closed" }]
      : reported.map(([key, name]) => ({ k: `Window, ${name}`, v: formatWindow(s[key] as string), warn: s[key] === "open" }));
  return [
    shut("doors", "Doors", s.doors_closed),
    shut("frunk", "Frunk", s.frunk_closed),
    shut("liftgate", "Liftgate", s.liftgate_closed),
    ...(model === "R1T" ? [shut("tailgate", "Tailgate", s.tailgate_closed), shut("tonneau", "Tonneau", s.tonneau_closed)] : []),
    { k: "Locked", v: known("locked") && formatYesNo(s.locked), warn: !s.locked },
    ...windows,
    { k: "Gear Guard", v: isOn(s.gear_guard_locked) && "Armed" },
    { k: "Alarm", v: formatBoolish(s.alarm_sound_status) },
  ];
}

// Rivian's flags are words: on unless empty or one that says no.
function isOn(v: string | null | undefined): boolean {
  return formatBoolish(v ?? "") !== "—" && !["no", "off", "unlocked", "false", "disabled"].includes(formatBoolish(v ?? "").toLowerCase());
}

function Tires({ state }: { state: VehicleState }) {
  const wheels = (tireWheels(state) ?? []).filter((w) => w.psi != null);
  if (wheels.length === 0) return null;
  return (
    <Card title="Tires">
      <dl data-testid="live-tires" className="grid grid-cols-2 gap-x-4 gap-y-2">
        {wheels.map((w) => (
          <div key={w.pos}>
            <dt className="text-xs text-neutral-500">{w.label}</dt>
            <dd className={`text-sm font-medium tabular-nums ${w.low || w.rivianLow ? "text-amber-300" : "text-neutral-100"}`}>
              {Math.round(w.psi as number)} psi{w.low || w.rivianLow ? " · low" : ""}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function LastSessions() {
  const drives = useQuery<Drive[]>({ queryKey: ["drives", "last"], queryFn: () => backend.drives(1), staleTime: 60_000 });
  const charges = useQuery<Charge[]>({ queryKey: ["charges", "last"], queryFn: () => backend.charges(1), staleTime: 60_000 });
  const d = drives.data?.[0];
  const c = charges.data?.[0];
  if (!d && !c) return null;
  const line = "flex items-baseline justify-between gap-3 text-sm hover:text-emerald-300";
  return (
    <Card title="Before this">
      <div className="space-y-2">
        {d && (
          <Link to={detailPath("drives", d.ID)} className={line}>
            <span className="text-neutral-400">Last drive</span>
            <span className="tabular-nums text-neutral-100">
              {num(d.DistanceMi, 1, "mi")} · {timeAgo(d.EndedAt)}
            </span>
          </Link>
        )}
        {c && !chargeAddedNothing(c) && (
          <Link to={detailPath("charges", c.ID)} className={line}>
            <span className="text-neutral-400">Last charge</span>
            <span className="tabular-nums text-neutral-100">
              {pct(c.StartSoCPct, 0)} to {pct(c.EndSoCPct, 0)} · {timeAgo(c.EndedAt)}
            </span>
          </Link>
        )}
      </div>
    </Card>
  );
}

export function LiveStillView({ vehicle, state: s, charging, picture }: { vehicle: Vehicle; state: VehicleState; charging: ReactNode; picture: ReactNode }) {
  const { temperatureUnit } = usePreferences();
  const session = useQuery<LiveSession>({ queryKey: ["rivian", "live-session", vehicle.id], queryFn: () => backend.liveSession(vehicle.id), enabled: charging != null, refetchInterval: 10_000, retry: 1 });
  const temp = (c: number | null | undefined) => (c ? formatTemperature(c, temperatureUnit, 0) : null);
  const cells = cellsText(s, temperatureUnit);
  const warning = chargerWarning(charging != null ? "charging" : "parked", s);
  const blocked = ["true", "1", "on", "yes", "active"].includes((s.charging_disabled_all || "").toLowerCase());
  const miles = (km: number) => (km > 0 ? `${Math.round(km * 0.6213711922).toLocaleString()} mi` : null);
  const otaAvailable = s.ota_current_version ? formatOtaAvailable(s.ota_available_version, s.ota_current_version) : null;
  const truckLine = [vehicle.model, vehicle.trim_name, vehicle.model_year || null, vehicle.pack_kwh ? `${vehicle.pack_kwh} kWh pack` : null, vehicle.vin ? `VIN ${vehicle.vin.slice(-6)}` : null].filter(Boolean).join(" · ");
  const closures = closureRows(s, vehicle.model);
  const hasStatus = closureLine(s) != null;
  return (
    <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="space-y-3">
        {warning && <ChargerWarning warning={warning} />}
        {blocked && <p className="text-sm text-amber-300">Charging blocked by the truck</p>}
        {charging != null && (
          <Card>
            {charging}
            {session.data && <EnergySplit session={session.data} />}
          </Card>
        )}
        <Facts title="Doors and security" rows={closures} testid="live-closures-card">
          {hasStatus || (charging == null && picture) ? (
            <div className="mb-3">
              <ClosureNote state={s} />
              {charging == null && picture}
            </div>
          ) : undefined}
        </Facts>
      </div>
      <div className="space-y-3">
        <Facts
          title="Battery and cabin"
          rows={[
            { k: "Battery temperature", v: temp(s.pack_temp_avg_c) },
            { k: "Cells", v: cells && cells.replace(/^cells /, "") },
            { k: "Cabin", v: temp(s.cabin_temp_c) },
            { k: "Outside", v: fieldHidden(vehicle, "outside_temp") ? null : temp(s.outside_temp_c) },
            { k: "Preconditioning", v: formatPrecondition(s.cabin_preconditioning_status) },
            { k: "Pet Comfort", v: isOn(s.pet_mode_status) && "On" },
            { k: "Cabin hold", v: isOn(s.cabin_hold_status) && "On" },
          ]}
        />
        <Tires state={s} />
        <Facts
          title="Charging"
          testid="live-charging-card"
          rows={[
            { k: "Charge limit", v: s.charge_target_pct > 0 && pct(s.charge_target_pct, 0) },
            { k: "Charger", v: s.charger_power_kw > 0 ? num(s.charger_power_kw, 1, "kW") : s.charger_state && formatChargerState(s.charger_state) },
            { k: "Plug", v: s.charger_status && formatChargerStatus(s.charger_status) },
            { k: "Port", v: s.charge_port_state && formatOpenClosed(s.charge_port_state) },
            { k: "Remote charging", v: formatBoolish(s.remote_charging_available) },
            { k: fieldLabel(vehicle, "charge_time_remaining", "Time to full"), v: s.time_to_end_mins > 0 && chargingFieldsVisible(s) && formatChargeDuration(s.time_to_end_mins) },
            {
              k: "Trip target",
              v: s.trip_target_soc_pct > 0 && chargingFieldsVisible(s) && !fieldHidden(vehicle, "trip_target") && (s.trip_target_mins_remaining > 0 ? `${pct(s.trip_target_soc_pct, 0)} · ${formatChargeDuration(s.trip_target_mins_remaining)}` : pct(s.trip_target_soc_pct, 0)),
            },
          ]}
        />
        <Facts
          title="Truck"
          testid="live-truck-card"
          rows={[
            { k: "Odometer", v: miles(s.odometer_km) },
            { k: "12V battery", v: formatTwelveVolt(s.twelve_volt_battery_health) },
            { k: "Wiper fluid", v: s.wiper_fluid_state && formatTitle(s.wiper_fluid_state) },
            { k: "Software", v: s.ota_current_version },
            { k: "Update", v: otaAvailable !== "no" && otaAvailable !== "up-to-date" && otaAvailable },
            { k: "Update status", v: s.ota_status && formatTitle(s.ota_status) },
            { k: "Installing", v: s.ota_install_progress > 0 && pct(s.ota_install_progress, 0) },
            { k: "Power", v: s.power_state && formatPower(s.power_state) },
            { k: "Gear", v: s.gear && formatGear(s.gear) },
            { k: "Drive mode", v: s.drive_mode && formatDriveMode(s.drive_mode) },
            { k: "Heading", v: s.heading_deg > 0 && formatHeading(s.heading_deg) },
            { k: "Altitude", v: s.altitude_m !== 0 && s.altitude_m != null && num(s.altitude_m * 3.2808399, 0, "ft") },
            { k: "Driver", v: s.active_driver_name?.trim() },
          ]}
        >
          {truckLine ? <p className="mb-3 text-xs text-neutral-500">{truckLine}</p> : undefined}
        </Facts>
        {charging == null && <LastSessions />}
      </div>
    </div>
  );
}
