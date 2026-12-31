// The Live page's yes-or-no readings as small status lights in one card, and the truck's own particulars in another. A light is never color
// alone: its word stands beside it. What the truck does not report has no light and no row.
import type { ReactNode } from "react";
import type { Vehicle, VehicleState } from "../lib/api";
import { Card } from "./ui";
import { isOn } from "../lib/comfort";
import { openDoors } from "./LiveFacts";
import { formatAlarm, formatOtaAvailable, formatPrecondition, formatTitle, formatTwelveVolt, isPluggedIn } from "./LivePanel";
import { LiveTruck } from "./LiveTruck";
import { otaStepFromState, otaStepLine } from "../lib/truckHealth";

export type Light = { k: string; word: string; tone: "ok" | "look" | "off" };

export function lights(s: VehicleState, model: string, busy = false): Light[] {
  const out: (Light | false | null | undefined | "")[] = [];
  const known = (name: string) => !s.closures_unreported?.includes(name);
  const shut = (k: string, name: string, closed: boolean, open = "Open"): Light | false =>
    known(name) && { k, word: closed ? "Closed" : open, tone: closed ? "ok" : "look" };
  const windows = [s.window_front_left_closed, s.window_front_right_closed, s.window_rear_left_closed, s.window_rear_right_closed];
  const r1t = model === "R1T";
  const doors = openDoors(s).join(", ");
  out.push(shut("Doors", "doors", s.doors_closed, `${doors.charAt(0).toUpperCase()}${doors.slice(1)} open`));
  out.push(shut("Frunk", "frunk", s.frunk_closed));
  if (!r1t) out.push(shut("Liftgate", "liftgate", s.liftgate_closed));
  // The R1T's tailgate. On any other truck only an open one is worth a light.
  if (r1t || !s.tailgate_closed) out.push(shut("Tailgate", "tailgate", s.tailgate_closed));
  if (r1t) out.push(shut("Tonneau", "tonneau", s.tonneau_closed));
  if (windows.includes("open")) out.push({ k: "Windows", word: "Open", tone: "look" });
  else if (windows.every((w) => w === "closed")) out.push({ k: "Windows", word: "Closed", tone: "ok" });
  out.push(known("locked") && { k: "Locks", word: s.locked ? "Locked" : "Unlocked", tone: s.locked ? "ok" : "look" });
  out.push(!busy && !!s.charger_status && { k: "Plug", word: isPluggedIn(s) ? "Connected" : "Not connected", tone: isPluggedIn(s) ? "ok" : "off" });
  const guard = s.gear_guard_locked;
  // A word that is neither is no claim either way.
  if (guard === "locked" || isOn(guard)) out.push({ k: "Gear Guard", word: "Armed", tone: "ok" });
  else if (guard === "unlocked" || guard === "off" || guard === "false") out.push({ k: "Gear Guard", word: "Off", tone: "off" });
  const alarm = formatAlarm(s.alarm_sound_status);
  out.push(!!alarm && alarm !== "—" && { k: "Alarm", word: alarm, tone: isOn(s.alarm_sound_status) ? "look" : "off" });
  const pre = formatPrecondition(s.cabin_preconditioning_status);
  out.push(!!pre && pre !== "—" && { k: "Preconditioning", word: pre, tone: pre === "Active" ? "ok" : "off" });
  const temp = s.pet_mode_temperature_status && formatTitle(s.pet_mode_temperature_status);
  out.push(isOn(s.pet_mode_status) && { k: "Pet Comfort", word: temp ? `On, ${temp.toLowerCase()}` : "On", tone: "ok" });
  out.push(isOn(s.cabin_hold_status) && { k: "Cabin hold", word: "On", tone: "ok" });
  const twelve = formatTwelveVolt(s.twelve_volt_battery_health);
  // Only the words that are known to be bad: any other word the truck sends is no warning.
  out.push(!!twelve && twelve !== "—" && { k: "12V battery", word: twelve, tone: twelve === "Low" || twelve === "Critical" ? "look" : "ok" });
  const wiper = (s.wiper_fluid_state || "").toLowerCase();
  out.push(!!wiper && { k: "Wiper fluid", word: formatTitle(wiper), tone: wiper.includes("low") || wiper.includes("empty") ? "look" : "ok" });
  const trailer = s.trailer_state;
  out.push(trailer === "present" && { k: "Trailer", word: "Connected", tone: "ok" });
  return out.filter((l): l is Light => !!l);
}

const DOT = { ok: "bg-emerald-600", look: "bg-amber-400", off: "bg-neutral-600" };

// The lights, under the truck's own picture while it stands, with whatever is open outlined on it.
export function StatusCard({ vehicle, state: s, charging = false, driving = false }: { vehicle: Vehicle; state: VehicleState; charging?: boolean; driving?: boolean }) {
  const list = lights(s, vehicle.model, driving || charging);
  if (list.length === 0) return null;
  return (
    <Card title="Status">
      {!driving && <LiveTruck vehicle={vehicle} state={s} charging={charging} />}
      <ul data-testid="live-lights" className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
        {list.map((l) => (
          <li key={l.k} className="flex min-w-0 items-start gap-2">
            <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[l.tone]}`} />
            <span className="min-w-0">
              <span className="block text-[11px] leading-snug text-neutral-500">{l.k}</span>
              <span className={`block text-sm leading-snug ${l.tone === "look" ? "text-amber-300" : "text-neutral-200"}`}>{l.word}</span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export type Row = { k: string; v: string | null | false | undefined; note?: string };

export function truckRows(s: VehicleState): Row[] {
  const miles = s.odometer_km > 0 ? `${Math.round(s.odometer_km * 0.6213711922).toLocaleString()} mi` : null;
  const step = otaStepFromState(s);
  const available = s.ota_current_version ? formatOtaAvailable(s.ota_available_version, s.ota_current_version) : null;
  return [
    { k: "Odometer", v: miles },
    { k: "Software", v: s.ota_current_version },
    { k: "Update", v: available !== "no" && available !== "up-to-date" && available },
    { k: "Update status", v: step ? otaStepLine(step) : s.ota_status && formatTitle(s.ota_status) },
    { k: "Installing", v: !step && s.ota_install_progress > 0 && `${Math.round(s.ota_install_progress)}%` },
    { k: "Capacity the truck reports", v: !!s.battery_capacity_kwh && `${Math.round(s.battery_capacity_kwh)} kWh` },
    { k: "Driver", v: s.active_driver_name?.trim() },
  ];
}

// The last card of the page: figures that are names and totals, with nothing to set them against.
export function Particulars({ rows }: { rows: Row[] }): ReactNode {
  const shown = rows.filter((r): r is Row & { v: string } => !!r.v && r.v !== "—");
  if (shown.length === 0) return null;
  return (
    <Card title="More">
      <dl data-testid="live-truck-card" className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        {shown.map((r) => (
          <div key={r.k} className="min-w-0">
            <dt className="text-xs text-neutral-400">{r.k}</dt>
            <dd className="text-sm font-medium tabular-nums text-neutral-100">{r.v.charAt(0).toUpperCase() + r.v.slice(1)}</dd>
            {r.note && <dd className="text-[11px] text-neutral-500">{r.note}</dd>}
          </div>
        ))}
      </dl>
    </Card>
  );
}
