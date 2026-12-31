// The Live page while charging or parked (design_preview "live_v2"): only what the Now card does not show, with the history to dig into.
// A value the truck does not report has no row.
import type { ReactNode } from "react";
import type { Vehicle, VehicleState } from "../lib/api";
import { Card } from "./ui";
import { num, pct } from "../lib/format";
import { formatTemperature, usePreferences } from "../lib/preferences";
import { fieldHidden, fieldLabel } from "../lib/fieldSupport";
import { formatDriveMode } from "../lib/driveMode";
import { otaStepFromState, otaStepLine, tireWarnings } from "../lib/truckHealth";
import { isOn } from "../lib/comfort";
import { cellsText, chargerWarning, ChargerWarning, closureLine } from "./LiveFacts";
import {
  chargingFieldsVisible, formatAlarm, formatChargeDuration, formatChargerState, formatOpenClosed, formatOtaAvailable,
  formatPrecondition, formatTitle, formatTwelveVolt, isPluggedIn,
} from "./LivePanel";
import { LiveTruck } from "./LiveTruck";
import { EarlierCharges, LastTimes, ParkedLoss, SleepWeek } from "./LiveDig";

type Row = { k: string; v: string | null | false | undefined };

function Facts({ title, rows, testid }: { title: string; rows: Row[]; testid?: string }) {
  const shown = rows.filter((r): r is Row & { v: string } => !!r.v && r.v !== "—");
  if (shown.length === 0) return null;
  return (
    <Card title={title}>
      <div data-testid={testid}>
        <dl className="space-y-2">
          {shown.map((r) => (
            <div key={r.k} className="flex items-baseline justify-between gap-3">
              <dt className="text-sm text-neutral-400">{r.k}</dt>
              <dd className="text-right text-sm font-medium tabular-nums text-neutral-100">{r.v.charAt(0).toUpperCase() + r.v.slice(1)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Card>
  );
}

// What needs a look, only when it does: the first thing on the page.
function problems(s: VehicleState, model: string): string[] {
  const out: string[] = [];
  if (["true", "1", "on", "yes", "active"].includes((s.charging_disabled_all || "").toLowerCase())) out.push("Charging blocked by the truck");
  const line = closureLine(s, model);
  if (line && line !== "All closed and locked") out.push(line);
  out.push(...tireWarnings(s));
  // Only the words that are known to be bad: any other word the truck sends is no warning.
  const twelve = formatTwelveVolt(s.twelve_volt_battery_health);
  if (twelve === "Low" || twelve === "Critical") out.push(`12V battery: ${twelve.toLowerCase()}`);
  const wiper = (s.wiper_fluid_state || "").toLowerCase();
  if (wiper.includes("low") || wiper.includes("empty")) out.push(`Wiper fluid: ${formatTitle(wiper).toLowerCase()}`);
  if (isOn(s.alarm_sound_status)) out.push("Alarm sounding");
  return out;
}

export function LiveStillView({ vehicle, state: s, charging }: { vehicle: Vehicle; state: VehicleState; charging: ReactNode }) {
  const { temperatureUnit } = usePreferences();
  const step = otaStepFromState(s);
  const temp = (c: number | null | undefined) => (c ? formatTemperature(c, temperatureUnit, 0) : null);
  const cells = cellsText(s, temperatureUnit);
  const warning = charging != null ? null : chargerWarning("parked", s);
  const miles = (km: number) => (km > 0 ? `${Math.round(km * 0.6213711922).toLocaleString()} mi` : null);
  const otaAvailable = s.ota_current_version ? formatOtaAvailable(s.ota_available_version, s.ota_current_version) : null;
  const wrong = problems(s, vehicle.model);
  const truck = <LiveTruck vehicle={vehicle} state={s} charging={charging != null} small={charging != null} />;
  const battery = (
    <Facts
      title="Battery and comfort"
      testid="live-charging-card"
      rows={[
        // While it charges the Now card has the battery's temperature and the session view the cells. Cabin and outside are on Now.
        { k: "Battery temperature", v: charging == null && temp(s.pack_temp_avg_c) },
        { k: "Cells", v: charging == null && cells && cells.replace(/^cells /, "") },
        { k: "Preconditioning", v: formatPrecondition(s.cabin_preconditioning_status) },
        { k: "Pet Comfort", v: isOn(s.pet_mode_status) && "On" },
        { k: "Cabin hold", v: isOn(s.cabin_hold_status) && "On" },
        // While it charges the session's bar shows the limit and the plug is plainly in.
        { k: "Charge limit", v: charging == null && s.charge_target_pct > 0 && pct(s.charge_target_pct, 0) },
        { k: "Plug", v: charging == null && s.charger_status && (isPluggedIn(s) ? "Connected" : "Not connected") },
        { k: "Charge port", v: charging == null && s.charge_port_state && formatOpenClosed(s.charge_port_state) },
        { k: "Charger", v: charging == null && (!s.charger_status || isPluggedIn(s)) && (s.charger_power_kw > 0 ? num(s.charger_power_kw, 1, "kW") : s.charger_state && formatChargerState(s.charger_state)) },
        { k: fieldLabel(vehicle, "charge_time_remaining", "Time to full"), v: charging == null && s.time_to_end_mins > 0 && chargingFieldsVisible(s) && formatChargeDuration(s.time_to_end_mins) },
        {
          k: "Trip target",
          v: s.trip_target_soc_pct > 0 && chargingFieldsVisible(s) && !fieldHidden(vehicle, "trip_target") && (s.trip_target_mins_remaining > 0 ? `${pct(s.trip_target_soc_pct, 0)} · ${formatChargeDuration(s.trip_target_mins_remaining)}` : pct(s.trip_target_soc_pct, 0)),
        },
      ]}
    />
  );
  const rest = (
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
        { k: "Gear Guard", v: (s.gear_guard_locked === "locked" || isOn(s.gear_guard_locked)) && "Armed" },
        { k: "Alarm", v: formatAlarm(s.alarm_sound_status) },
        { k: "Drive mode", v: s.drive_mode && formatDriveMode(s.drive_mode) },
        { k: "Driver", v: s.active_driver_name?.trim() },
      ]}
    />
  );
  const alert = (warning || wrong.length > 0) && (
    <div data-testid="live-problems" className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-950/20 px-4 py-3 lg:col-span-2">
      {warning && <ChargerWarning warning={warning} />}
      {wrong.map((w) => (
        <p key={w} className="text-sm text-amber-300">
          {w}
        </p>
      ))}
    </div>
  );
  const plugged = isPluggedIn(s);
  // Parked, the truck is the page's centre, then what has happened to it lately. Charging, the session leads.
  if (charging == null) {
    return (
      <div className="grid gap-3 lg:grid-cols-2 lg:items-start">
        {alert}
        <div className="py-1 empty:hidden lg:col-span-2">{truck}</div>
        <div className="space-y-3 empty:hidden">
          {plugged && <EarlierCharges vehicle={vehicle} state={s} />}
          <ParkedLoss vehicle={vehicle} />
          <SleepWeek vehicle={vehicle} />
        </div>
        <div className="space-y-3 empty:hidden">
          <LastTimes vehicle={vehicle} />
          {battery}
          {rest}
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
      {alert}
      <div className="order-1">{charging}</div>
      <div data-testid="live-side" className="contents lg:order-2 lg:flex lg:flex-col lg:gap-3">
        <div className="order-2 empty:hidden">{battery}</div>
        <div className="order-3 empty:hidden lg:order-5">{truck}</div>
        <div className="order-4 empty:hidden">{rest}</div>
      </div>
    </div>
  );
}
