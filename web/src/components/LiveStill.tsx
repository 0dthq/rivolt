// The Live page while charging or parked (design_preview "live_v2"): only what the Now card does not show, as gauges and status lights, then the
// history to dig into. A value the truck does not report has no tile, light or row.
import type { ReactNode } from "react";
import type { Vehicle, VehicleState } from "../lib/api";
import { pct } from "../lib/format";
import { usePreferences } from "../lib/preferences";
import { fieldHidden } from "../lib/fieldSupport";
import { formatScheduleStart } from "../lib/chargingSchedule";
import { chargerWarning, ChargerWarning } from "./LiveFacts";
import { chargingFieldsVisible, formatChargeDuration, formatOpenClosed, isPluggedIn } from "./LivePanel";
import { CabinDay, EarlierCharges, LastTimes, Line, ParkedLoss, SleepWeek, useLostToday } from "./LiveDig";
import { batteryGauge, Gauges, TireGauges } from "./LiveGauges";
import { Particulars, StatusCard, truckRows } from "./LiveStatus";
import { seenWhen } from "../lib/nowState";

// What no light or gauge says, on top: the charger's own trouble and a truck that blocks charging.
export function LiveStillView({ vehicle, state: s, charging, asleep = false }: { vehicle: Vehicle; state: VehicleState; charging: ReactNode; asleep?: boolean }) {
  const { temperatureUnit } = usePreferences();
  const lost = useLostToday(vehicle.id);
  const idle = charging == null;
  const warning = idle ? chargerWarning("parked", s) : null;
  const blocked = ["true", "1", "on", "yes", "active"].includes((s.charging_disabled_all || "").toLowerCase());
  const schedules = (s.charging_schedules ?? []).filter((x) => x.enabled && x.applies_here === true);
  const battery = batteryGauge(s, temperatureUnit, [], null);
  const particulars = (
    <Particulars
      rows={[
        { k: "Time to full", v: s.time_to_end_mins > 0 && chargingFieldsVisible(s) && formatChargeDuration(s.time_to_end_mins), note: s.time_to_end_source === "estimate" ? "Rivolt's estimate" : "from the truck" },
        { k: "Schedule here", v: !idle && schedules.length > 0 && schedules.map((x) => `${formatScheduleStart(x.start_min)}${x.amperage_a ? `, ${x.amperage_a} A` : ""}`).join(" · ") },
        { k: "Trip target", v: s.trip_target_soc_pct > 0 && chargingFieldsVisible(s) && !fieldHidden(vehicle, "trip_target") && pct(s.trip_target_soc_pct, 0) },
        { k: "Charge port", v: idle && s.charge_port_state && formatOpenClosed(s.charge_port_state) },
        ...truckRows(s),
      ]}
    />
  );
  const alert = (warning || blocked) && (
    <div data-testid="live-problems" className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-950/20 px-4 py-3">
      {warning && <ChargerWarning warning={warning} />}
      {blocked && <p className="text-sm text-amber-300">Charging blocked by the truck</p>}
    </div>
  );
  // Charging, the session leads with its own gauges, lights and graphs.
  if (!idle) {
    return (
      <div className="space-y-3">
        {alert}
        {charging}
        {particulars}
      </div>
    );
  }
  // Parked: the gauges, the lights, what has happened to the truck lately, then its particulars.
  return (
    <div className="space-y-3">
      {alert}
      <Gauges note={asleep ? `As of ${seenWhen(Date.parse(s.at), Date.now())}, while the truck sleeps` : null} items={[lost, battery && { ...battery, large: true }]} />
      <Line>
        <TireGauges state={s} />
        <StatusCard vehicle={vehicle} state={s} />
      </Line>
      {isPluggedIn(s) && <EarlierCharges vehicle={vehicle} state={s} />}
      <Line>
        <ParkedLoss vehicle={vehicle} />
        <CabinDay vehicle={vehicle} />
      </Line>
      <SleepWeek vehicle={vehicle} />
      <LastTimes vehicle={vehicle} />
      {particulars}
    </div>
  );
}
