// The Live page's gauges: the Now card's battery ring, small. A ring has a scale only where one comes from real readings (this drive, this
// charge, the account's own history), and the line under it says which; a figure without one stands in the same tile with no ring. A value the
// truck does not send has no tile.
import { ArcGauge } from "./ArcGauge";
import { Card } from "./ui";
import { formatTemperature, type TemperatureUnit } from "../lib/preferences";
import { tireWheels, type Wheel } from "../lib/truckHealth";
import type { LiveSession, VehicleState } from "../lib/api";

export type Gauge = {
  id: string;
  title: string;
  value: string;
  unit?: string;
  // Where the value sits on its scale, 0 to 1; null draws no ring.
  fraction: number | null;
  // A tick on the ring, 0 to 1.
  mark?: number | null;
  // What the scale is.
  caption?: string | null;
  note?: string | null;
  // Set for the compass: degrees clockwise from north.
  heading?: number;
  // One of the two that matter most in this mode.
  large?: boolean;
};

export const share = (v: number, of: number) => (of > 0 ? Math.max(0, Math.min(1, v / of)) : null);

function Value({ g }: { g: Gauge }) {
  return (
    <span className={`${g.large ? "text-3xl" : "text-lg"} whitespace-nowrap font-semibold leading-tight tabular-nums text-neutral-100`}>
      {g.value}
      {g.unit && <span className="ml-0.5 text-[10px] font-normal text-neutral-400">{g.unit}</span>}
    </span>
  );
}

function Compass({ g, size }: { g: Gauge; size: number }) {
  const a = (((g.heading ?? 0) - 90) * Math.PI) / 180;
  return (
    <div className="relative max-w-full" style={{ width: size, aspectRatio: "120 / 108" }}>
      <svg viewBox="0 0 120 108" width="100%" height="100%" role="img" aria-label={`Heading ${g.value}`}>
        <circle cx="60" cy="54" r="48" fill="none" stroke="currentColor" strokeOpacity={0.14} strokeWidth={7} className="text-neutral-300" />
        <text x="60" y="21" textAnchor="middle" className="fill-neutral-500 text-[12px]">N</text>
        <circle cx={60 + 48 * Math.cos(a)} cy={54 + 48 * Math.sin(a)} r="6" style={{ transition: "all 600ms ease" }} fill="oklch(78% 0.15 168)" />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center pt-1">
        <Value g={g} />
      </div>
    </div>
  );
}

function Tile({ g }: { g: Gauge }) {
  const size = g.large ? 140 : 96;
  return (
    <div
      data-testid={`gauge-${g.id}`}
      className={`flex min-w-0 grow flex-col items-center rounded-xl border border-neutral-800 bg-neutral-900/40 px-1 py-2.5 text-center ${g.large ? "basis-[calc(50%-0.25rem)] sm:basis-56" : "basis-[calc(33.333%-0.375rem)] sm:basis-32"}`}
    >
      {g.heading != null ? (
        <Compass g={g} size={size} />
      ) : g.fraction != null ? (
        <ArcGauge value={g.fraction * 100} size={size} limit={g.mark != null ? g.mark * 100 : null} label={`${g.title} ${g.value} ${g.unit ?? ""}`}>
          {() => <Value g={g} />}
        </ArcGauge>
      ) : (
        <div className="flex items-center" style={{ height: size * 0.9 }}>
          <Value g={g} />
        </div>
      )}
      <p className="mt-1 text-xs font-medium leading-snug text-neutral-300">{g.title}</p>
      {[g.caption, g.note].map((line) => line && <p key={line} className="text-[10px] leading-snug text-neutral-500">{line}</p>)}
    </div>
  );
}

export function Gauges({ items, note }: { items: (Gauge | null | false | undefined)[]; note?: string | null }) {
  const shown = items.filter((g): g is Gauge => !!g);
  if (shown.length === 0) return null;
  const row = (list: Gauge[]) =>
    list.length > 0 && (
      <div className="flex flex-wrap gap-2">
        {list.map((g) => (
          <Tile key={g.id} g={g} />
        ))}
      </div>
    );
  return (
    <div data-testid="live-gauges" className="space-y-2">
      {note && <p className="text-xs text-neutral-400">{note}</p>}
      {row(shown.filter((g) => g.large))}
      {row(shown.filter((g) => !g.large))}
    </div>
  );
}

// The truck's own word for a tire. No recommended pressure is known, so the ring's color says nothing of Rivolt's own beyond the warning floor.
function tireState(w: Wheel, status: string): { word: string; tone: "ok" | "low" | "critical" } | null {
  const s = (status || "").trim().toLowerCase();
  if (s.includes("puncture")) return { word: "Puncture", tone: "critical" };
  if (w.low || w.rivianLow) return { word: "Low", tone: "low" };
  return /^(tire_pressure_status_)?(ok|normal)$/.test(s) ? { word: "Fine", tone: "ok" } : null;
}

// The four tires as they sit on the truck: front row first.
export function TireGauges({ state }: { state: VehicleState }) {
  const wheels = tireWheels(state);
  if (!wheels) return null;
  const status = { fl: state.tire_pressure_status_fl, fr: state.tire_pressure_status_fr, rl: state.tire_pressure_status_rl, rr: state.tire_pressure_status_rr };
  return (
    <div data-testid="live-tires" className="text-center [&>section]:h-full">
      <Card title="Tire pressure">
        <div className="mx-auto grid max-w-sm grid-cols-2 gap-x-2 gap-y-3">
          {wheels.map((w) => {
            const t = tireState(w, status[w.pos]);
            // A wheel that sent nothing keeps its place empty.
            if (w.psi == null && !t) return <div key={w.pos} />;
            const value = <span className="text-lg font-semibold tabular-nums text-neutral-100">{w.psi == null ? "" : Math.round(w.psi)}<span className="ml-0.5 text-[10px] font-normal text-neutral-400">{w.psi == null ? "" : "psi"}</span></span>;
            return (
              <div key={w.pos} data-testid={`live-tire-${w.pos}`} className="flex flex-col items-center">
                {t ? (
                  <ArcGauge value={100} size={88} tone={t.tone} label={`${w.label} tire ${t.word}`}>
                    {() => value}
                  </ArcGauge>
                ) : (
                  <div className="flex h-[79px] items-center">{value}</div>
                )}
                <p className="text-[11px] text-neutral-400">
                  {w.label}
                  {t && <span className={t.tone === "ok" ? "text-neutral-500" : t.tone === "low" ? "text-amber-300" : "text-red-300"}> · {t.word}</span>}
                </p>
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-[10px] text-neutral-500">Ring color is the truck's own word for each tire.</p>
      </Card>
    </div>
  );
}

const PARTS = [
  { name: "Battery", key: "pack_kwh", color: "#10b981" },
  // The battery management system's own heating and cooling of the pack, not the cabin.
  { name: "Heat/cool", key: "thermal_kwh", color: "#fbbf24" },
  { name: "Outlets", key: "outlets_kwh", color: "#38bdf8" },
  { name: "Other", key: "system_kwh", color: "#a3a3a3" },
] as const;

// Where the charger's energy has gone so far, as one ring, when enough of it went elsewhere than the battery.
export function SplitRing({ session }: { session: LiveSession }) {
  const parts = PARTS.map((p) => ({ ...p, kwh: session[p.key] ?? 0 })).filter((p) => p.kwh >= 0.05);
  const total = parts.reduce((sum, p) => sum + p.kwh, 0);
  const battery = parts.find((p) => p.name === "Battery");
  if (!battery || total - battery.kwh < total * 0.05) return null;
  const r = 48;
  const around = 2 * Math.PI * r;
  let from = 0;
  return (
    // Beside the taller tire card, the ring sits in the middle.
    <div className="[&>section]:flex [&>section]:h-full [&>section]:flex-col [&>section>div]:my-auto">
    <Card title="Where the energy went">
      <div data-testid="live-energy-split" className="flex flex-wrap items-center justify-center gap-6">
        <div className="relative shrink-0" style={{ width: 120, height: 120 }}>
          <svg viewBox="0 0 120 120" width="120" height="120" aria-hidden="true">
            {parts.map((p) => {
              const len = (p.kwh / total) * around;
              const at = from;
              from += len;
              return <circle key={p.name} cx="60" cy="60" r={r} fill="none" stroke={p.color} strokeWidth="9" strokeDasharray={`${Math.max(1, len - 2)} ${around}`} strokeDashoffset={-at} transform="rotate(-90 60 60)" />;
            })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-lg font-semibold tabular-nums text-neutral-100">{total.toFixed(1)}</span>
            <span className="text-[10px] text-neutral-400">kWh in</span>
          </div>
        </div>
        <ul className="space-y-1 text-xs tabular-nums text-neutral-300">
          {parts.map((p) => (
            <li key={p.name} className="flex items-center gap-2">
              <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: p.color }} />
              {p.name} {p.kwh.toFixed(1)} kWh
            </li>
          ))}
        </ul>
      </div>
    </Card>
    </div>
  );
}

export const degrees = (c: number, unit: TemperatureUnit) => formatTemperature(c, unit, 0);
// "63 to 82°F": the unit once, so the line holds under a small gauge.
const degreeRange = (lo: number, hi: number, unit: TemperatureUnit) => `${degrees(lo, unit).replace(/°[CF]$/, "")} to ${degrees(hi, unit)}`;

// The battery's temperature: the ring runs over what this charge or drive has seen, coolest cell to warmest.
export function batteryGauge(state: VehicleState, unit: TemperatureUnit, seen: { pack_temp_avg_c?: number; pack_temp_min_c?: number; pack_temp_max_c?: number }[], span: "charge" | "drive" | "day" | null): Gauge | null {
  const now = state.pack_temp_avg_c;
  const { pack_temp_min_c: cellLo, pack_temp_max_c: cellHi } = state;
  const cells = cellLo && cellHi ? degreeRange(cellLo, cellHi, unit) : null;
  // A truck that sends only its cells still says how warm they are.
  if (!now) return cells ? { id: "cells", title: "Cells, coolest to warmest", value: cells, fraction: null } : null;
  const temps = seen.flatMap((s) => [s.pack_temp_min_c, s.pack_temp_max_c, s.pack_temp_avg_c]).filter((t): t is number => !!t);
  const lo = Math.min(now, ...temps);
  const hi = Math.max(now, ...temps);
  const ranged = span != null && temps.length > 0 && hi - lo >= 2;
  return {
    id: "battery-temp",
    title: "Battery temperature",
    value: degrees(now, unit),
    fraction: ranged ? (now - lo) / (hi - lo) : null,
    caption: ranged ? `${span === "day" ? "24 hours" : `this ${span}`}: ${degreeRange(lo, hi, unit)}` : null,
    note: cells && `cells ${cells}`,
  };
}
