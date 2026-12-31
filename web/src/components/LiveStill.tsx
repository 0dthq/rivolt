// The Live page while charging or parked (design_preview "live_v2"): the details the Now card leaves out, in the driving view's two
// columns. A value the truck does not report has no row.
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { backend, type LiveSession, type Vehicle, type VehicleState } from "../lib/api";
import { Card } from "./ui";
import { num, pct } from "../lib/format";
import { formatTemperature, usePreferences } from "../lib/preferences";
import { fieldHidden, fieldLabel } from "../lib/fieldSupport";
import { formatDriveMode } from "../lib/driveMode";
import { otaStepFromState, otaStepLine, tireWheels } from "../lib/truckHealth";
import { cellsText, chargerWarning, ChargerWarning, ClosureNote, closureLine, EnergySplit, openDoors } from "./LiveFacts";
import {
  chargingFieldsVisible, formatBoolish, formatChargeDuration, formatChargerState, formatChargerStatus, formatClosed, formatGear,
  formatHeading, formatOpenClosed, formatOtaAvailable, formatPower, formatPrecondition, formatTitle, formatTwelveVolt, formatWindow,
  formatYesNo,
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
    ...(known("doors") && !s.doors_closed && s.closures_open ? openDoors(s).map((d) => ({ k: d.charAt(0).toUpperCase() + d.slice(1), v: "open", warn: true })) : [shut("doors", "Doors", s.doors_closed)]),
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

// What needs a look, only when it does: the first thing on the page.
function problems(s: VehicleState): string[] {
  const out: string[] = [];
  if (["true", "1", "on", "yes", "active"].includes((s.charging_disabled_all || "").toLowerCase())) out.push("Charging blocked by the truck");
  const line = closureLine(s);
  if (line && line !== "All closed and locked") out.push(line);
  for (const w of tireWheels(s) ?? []) if (w.psi != null && (w.low || w.rivianLow)) out.push(`${w.label} tire low: ${Math.round(w.psi)} psi`);
  const twelve = formatTwelveVolt(s.twelve_volt_battery_health);
  if (twelve !== "—" && twelve !== "Normal") out.push(`12V battery: ${twelve.toLowerCase()}`);
  const wiper = (s.wiper_fluid_state || "").toLowerCase();
  if (wiper && !["normal", "unknown", "undefined"].includes(wiper)) out.push(`Wiper fluid: ${formatTitle(wiper).toLowerCase()}`);
  if (isOn(s.alarm_sound_status)) out.push("Alarm on");
  return out;
}

export function LiveStillView({ vehicle, state: s, charging, picture }: { vehicle: Vehicle; state: VehicleState; charging: ReactNode; picture: ReactNode }) {
  const { temperatureUnit } = usePreferences();
  const session = useQuery<LiveSession>({ queryKey: ["rivian", "live-session", vehicle.id], queryFn: () => backend.liveSession(vehicle.id), enabled: charging != null, refetchInterval: 10_000, retry: 1 });
  const step = otaStepFromState(s);
  // Plug, port and remote charging: one quiet line.
  const quiet = (
    [
      ["Plug", s.charger_status && formatChargerStatus(s.charger_status)],
      ["Port", s.charge_port_state && formatOpenClosed(s.charge_port_state)],
      ["Remote charging", formatBoolish(s.remote_charging_available)],
    ] as [string, string][]
  ).flatMap(([k, v]) => (v && v !== "—" ? [`${k}: ${v.toLowerCase()}`] : []));
  const temp = (c: number | null | undefined) => (c ? formatTemperature(c, temperatureUnit, 0) : null);
  const cells = cellsText(s, temperatureUnit);
  const warning = chargerWarning(charging != null ? "charging" : "parked", s);
  const miles = (km: number) => (km > 0 ? `${Math.round(km * 0.6213711922).toLocaleString()} mi` : null);
  const otaAvailable = s.ota_current_version ? formatOtaAvailable(s.ota_available_version, s.ota_current_version) : null;
  const closures = closureRows(s, vehicle.model);
  const allShut = closureLine(s) === "All closed and locked";
  const wrong = problems(s);
  return (
    <div className="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
      {(warning || wrong.length > 0) && (
        <div data-testid="live-problems" className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-950/20 px-4 py-3 lg:col-span-2">
          {warning && <ChargerWarning warning={warning} />}
          {wrong.map((w) => (
            <p key={w} className="text-sm text-amber-300">
              {w}
            </p>
          ))}
        </div>
      )}
      {/* On a phone the two columns become one, in the order that matters: a charge then its battery and limits; parked, doors and tires first. */}
      <div className="contents lg:block lg:space-y-3">
        {charging != null && (
          <div className="order-1">
            <Card>
              {charging}
              {session.data && <EnergySplit session={session.data} />}
            </Card>
          </div>
        )}
        <div className={`${charging != null ? "order-4" : "order-1"} empty:hidden`}>
          <Facts title="Doors and security" rows={closures} testid="live-closures-card">
            {allShut || (charging == null && picture) ? (
              <div className="mb-3">
                {allShut && <ClosureNote state={s} />}
                {charging == null && picture}
              </div>
            ) : undefined}
          </Facts>
        </div>
        <div className={`${charging != null ? "order-5" : "order-2"} empty:hidden`}>
          <Tires state={s} />
        </div>
      </div>
      <div className="contents lg:block lg:space-y-3">
        <div className={`${charging != null ? "order-2" : "order-3"} empty:hidden`}>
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
        </div>
        <div className={`${charging != null ? "order-3" : "order-4"} empty:hidden`}>
          <Facts
            title="Charging"
            testid="live-charging-card"
            rows={[
              { k: "Charge limit", v: s.charge_target_pct > 0 && pct(s.charge_target_pct, 0) },
              { k: "Charger", v: charging == null && (s.charger_power_kw > 0 ? num(s.charger_power_kw, 1, "kW") : s.charger_state && formatChargerState(s.charger_state)) },
              { k: fieldLabel(vehicle, "charge_time_remaining", "Time to full"), v: charging == null && s.time_to_end_mins > 0 && chargingFieldsVisible(s) && formatChargeDuration(s.time_to_end_mins) },
              {
                k: "Trip target",
                v: s.trip_target_soc_pct > 0 && chargingFieldsVisible(s) && !fieldHidden(vehicle, "trip_target") && (s.trip_target_mins_remaining > 0 ? `${pct(s.trip_target_soc_pct, 0)} · ${formatChargeDuration(s.trip_target_mins_remaining)}` : pct(s.trip_target_soc_pct, 0)),
              },
            ]}
          >
            {quiet.length > 0 ? <p data-testid="live-plug" className="mb-3 text-xs text-neutral-500">{quiet.join(" · ")}</p> : undefined}
          </Facts>
        </div>
        <div className="order-6 empty:hidden">
          <Facts
            title="Truck"
            testid="live-truck-card"
            rows={[
                { k: "12V battery", v: formatTwelveVolt(s.twelve_volt_battery_health) },
              { k: "Wiper fluid", v: s.wiper_fluid_state && formatTitle(s.wiper_fluid_state) },
              { k: "Odometer", v: miles(s.odometer_km) },
            { k: "Software", v: s.ota_current_version },
              { k: "Update", v: otaAvailable !== "no" && otaAvailable !== "up-to-date" && otaAvailable },
              { k: "Update status", v: step ? otaStepLine(step) : s.ota_status && formatTitle(s.ota_status) },
              { k: "Installing", v: !step && s.ota_install_progress > 0 && pct(s.ota_install_progress, 0) },
              { k: "Power", v: s.power_state && formatPower(s.power_state) },
              { k: "Gear", v: s.gear && formatGear(s.gear) },
              { k: "Drive mode", v: s.drive_mode && formatDriveMode(s.drive_mode) },
              { k: "Heading", v: s.heading_deg > 0 && formatHeading(s.heading_deg) },
              { k: "Altitude", v: s.altitude_m !== 0 && s.altitude_m != null && num(s.altitude_m * 3.2808399, 0, "ft") },
              { k: "Driver", v: s.active_driver_name?.trim() },
            ]}
          />
        </div>
      </div>
    </div>
  );
}
