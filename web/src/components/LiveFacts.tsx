import { formatTemperature, type TemperatureUnit } from "../lib/preferences";
import type { LiveSession, VehicleState } from "../lib/api";

// The pieces of the Live page's charging and parked views that only say something when the truck does.

// Below this share of the energy going elsewhere than the battery, a bar would say nothing.
const MIN_ELSEWHERE = 0.05;

const ALL_SHUT = "All closed and locked";

// The doors' bits in closures_open (internal/rivian/closures.go).
export const DOORS: [number, string][] = [
  [1 << 10, "front left"],
  [1 << 11, "front right"],
  [1 << 12, "rear left"],
  [1 << 13, "rear right"],
];

// The open doors by name, when the server says which; else just "a door".
export function openDoors(s: VehicleState): string[] {
  const named = DOORS.filter(([bit]) => ((s.closures_open ?? 0) & bit) !== 0).map(([, name]) => `${name} door`);
  return named.length > 0 ? named : ["a door"];
}

// What is open or unlocked, in one line. "All closed and locked" only when the truck reported every door, closure, lock and window.
export function closureLine(s: VehicleState, model?: string | null): string | null {
  const known = (name: string) => !s.closures_unreported?.includes(name);
  const windows = [s.window_front_left_closed, s.window_front_right_closed, s.window_rear_left_closed, s.window_rear_right_closed];
  const open = (
    [
      [openDoors(s).join(", "), known("doors") && !s.doors_closed],
      ["frunk", known("frunk") && !s.frunk_closed],
      ["liftgate", known("liftgate") && !s.liftgate_closed],
      ["tailgate", known("tailgate") && !s.tailgate_closed],
      // Only the R1T has a tonneau.
      ["tonneau", (!model || model === "R1T") && known("tonneau") && !s.tonneau_closed],
    ] as [string, boolean][]
  )
    .flatMap(([name, isOpen]) => (isOpen ? [name] : []))
    // Each open window by name: the picture marks it without words.
    .concat(windows.flatMap((w, i) => (w === "open" ? [`${DOORS[i][1]} window`] : [])));
  const unlocked = known("locked") && !s.locked;
  if (open.length > 0) return `Open: ${open.join(", ")}${unlocked ? " · Unlocked" : ""}`;
  if (unlocked) return "Unlocked";
  return s.closures_complete && windows.every((w) => w === "closed") ? ALL_SHUT : null;
}

// The coldest and warmest cell, to read beside the battery's temperature.
export function cellsText(s: VehicleState, unit: TemperatureUnit): string | null {
  const lo = s.pack_temp_min_c;
  const hi = s.pack_temp_max_c;
  if (!lo || !hi) return null;
  const from = formatTemperature(lo, unit);
  const to = formatTemperature(hi, unit);
  return from === to ? null : `cells ${from.replace(/°[CF]$/, "")} to ${to}`;
}

export function chargerWarning(kind: string, s: VehicleState): { id: string; text: string } | null {
  if (kind === "driving") return null;
  if (s.charger_status === "chrgr_sts_fault") return { id: "live-charger-fault", text: "Charger fault" };
  if (kind === "charging" && s.charger_derate_status === "active") return { id: "live-charger-slow", text: "Charger is running below full power" };
  return null;
}

export function ChargerWarning({ warning, className = "" }: { warning: { id: string; text: string }; className?: string }) {
  return (
    <p data-testid={warning.id} className={`text-sm text-amber-300 ${className}`}>
      {warning.text}
    </p>
  );
}

// The status line first: quiet green when everything is shut, amber when something is open or unlocked.
export function ClosureNote({ state, model }: { state: VehicleState; model?: string | null }) {
  const line = closureLine(state, model);
  if (!line) return null;
  return (
    <p data-testid="live-closures" className={`text-lg font-semibold ${line === ALL_SHUT ? "text-emerald-200" : "text-amber-300"}`}>
      {line}
    </p>
  );
}

// Where the charger's energy has gone so far, when enough of it went elsewhere than the battery.
export function EnergySplit({ session }: { session: LiveSession }) {
  const parts = [
    { name: "Battery", kwh: session.pack_kwh ?? 0, cls: "bg-emerald-500" },
    // The battery management system's own heating and cooling of the pack, not the cabin.
    { name: "Heat/cool", kwh: session.thermal_kwh ?? 0, cls: "bg-amber-400" },
    { name: "Outlets", kwh: session.outlets_kwh ?? 0, cls: "bg-sky-400" },
    { name: "Other", kwh: session.system_kwh ?? 0, cls: "bg-neutral-400" },
  ].filter((p) => p.kwh >= 0.05);
  const total = parts.reduce((sum, p) => sum + p.kwh, 0);
  const elsewhere = parts.reduce((sum, p) => (p.name === "Battery" ? sum : sum + p.kwh), 0);
  if (!parts.some((p) => p.name === "Battery") || elsewhere < total * MIN_ELSEWHERE) return null;
  return (
    <div data-testid="live-energy-split" className="mt-3">
      <p className="ui-label mb-1">Where the energy went</p>
      <div aria-hidden className="flex h-2 gap-px overflow-hidden rounded-full">
        {parts.map((p) => (
          <div key={p.name} className={`${p.cls} min-w-[3px]`} style={{ flexGrow: p.kwh, flexBasis: 0 }} />
        ))}
      </div>
      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular-nums text-neutral-400">
        {parts.map((p, i) => (
          <span key={p.name} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={`h-2 w-2 rounded-full ${p.cls}`} />
            {p.name} {p.kwh.toFixed(1)}
            {i === parts.length - 1 && " kWh"}
          </span>
        ))}
      </p>
    </div>
  );
}
