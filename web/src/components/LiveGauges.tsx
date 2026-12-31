// The Live page's gauges: the same arc as the Now card's battery ring. A gauge has a scale only where one comes from the truck's own
// readings; a value without one is a row in one small card. A value the truck does not send has neither.
import { ArcGauge } from "./ArcGauge";
import { Card } from "./ui";
import { formatTemperature, type TemperatureUnit } from "../lib/preferences";
import { tireWheels } from "../lib/truckHealth";
import type { VehicleState } from "../lib/api";

export type Gauge = {
  id: string;
  title: string;
  value: string;
  unit?: string;
  // Where the value sits on its scale, 0 to 1; null draws no arc.
  fraction: number | null;
  // A tick on the arc, 0 to 1.
  mark?: number | null;
  caption?: string | null;
  // A second small line under the gauge.
  note?: string | null;
  // Set for the compass: degrees clockwise from north.
  heading?: number;
};

const tile = "flex min-w-0 flex-col items-center rounded-xl border border-neutral-800 bg-neutral-900/40 px-2 py-3 text-center";

function Value({ g }: { g: Gauge }) {
  return (
    <span className="text-2xl font-semibold leading-tight tabular-nums text-neutral-100">
      {g.value}
      {g.unit && <span className="ml-0.5 text-xs font-normal text-neutral-400">{g.unit}</span>}
    </span>
  );
}

function Compass({ g }: { g: Gauge }) {
  const a = (((g.heading ?? 0) - 90) * Math.PI) / 180;
  return (
    <div className="relative" style={{ width: 116, height: 104 }}>
      <svg viewBox="0 0 120 108" width="100%" height="100%" role="img" aria-label={`Heading ${g.value}`}>
        <circle cx="60" cy="54" r="48" fill="none" stroke="currentColor" strokeOpacity={0.14} strokeWidth={7} className="text-neutral-300" />
        <text x="60" y="19" textAnchor="middle" className="fill-neutral-500 text-[10px]">N</text>
        <circle cx={60 + 48 * Math.cos(a)} cy={54 + 48 * Math.sin(a)} r="6" style={{ transition: "all 600ms ease" }} fill="oklch(78% 0.15 168)" />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center pt-1">
        <Value g={g} />
      </div>
    </div>
  );
}

function Tile({ g }: { g: Gauge }) {
  return (
    <div data-testid={`gauge-${g.id}`} className={`${tile} grow basis-[calc(50%-0.25rem)] sm:basis-36`}>
      {g.heading != null ? (
        <Compass g={g} />
      ) : (
        <ArcGauge value={(g.fraction ?? 0) * 100} size={116} limit={g.mark != null ? g.mark * 100 : null} label={`${g.title} ${g.value} ${g.unit ?? ""}`}>
          {() => <Value g={g} />}
        </ArcGauge>
      )}
      <p className="mt-1 text-xs font-medium text-neutral-300">{g.title}</p>
      {[g.caption, g.note].map((line) => line && <p key={line} className="text-[11px] leading-snug text-neutral-500">{line}</p>)}
    </div>
  );
}

// The figures that have no scale.
function Plain({ items }: { items: Gauge[] }) {
  return (
    <div data-testid="live-plain" className="grow-[2] basis-full sm:basis-64 [&>section]:h-full">
      <Card title="Battery">
        <dl className="space-y-2">
          {items.map((g) => (
            <div key={g.id} data-testid={`gauge-${g.id}`} className="flex items-baseline justify-between gap-3">
              <dt className="text-sm text-neutral-400">{g.title}</dt>
              <dd className="text-right text-sm font-medium tabular-nums text-neutral-100">
                {g.value}
                {g.unit && ` ${g.unit}`}
                {g.note && <span className="block text-xs font-normal text-neutral-500">{g.note}</span>}
              </dd>
            </div>
          ))}
        </dl>
      </Card>
    </div>
  );
}

// The four tires as they sit on the truck: front row first.
function Tires({ state }: { state: VehicleState }) {
  const wheels = tireWheels(state);
  if (!wheels) return null;
  return (
    <div data-testid="live-tires" className="grow-[2] basis-full text-center sm:basis-64 [&>section]:h-full">
      <Card title="Tire pressure">
        <div className="grid w-full grid-cols-2 gap-2">
          {wheels.map((w) =>
            w.psi == null ? (
              <div key={w.pos} />
            ) : (
              <div key={w.pos} data-testid={`live-tire-${w.pos}`}>
                <p className={`text-2xl font-semibold tabular-nums ${w.low || w.rivianLow ? "text-amber-300" : "text-neutral-100"}`}>
                  {Math.round(w.psi)}
                  <span className="ml-0.5 text-xs font-normal text-neutral-400">psi</span>
                </p>
                <p className="text-[11px] text-neutral-500">{w.label}</p>
              </div>
            ),
          )}
        </div>
      </Card>
    </div>
  );
}

export function Gauges({ items, state, note }: { items: (Gauge | null | false | undefined)[]; state: VehicleState; note?: string | null }) {
  const shown = items.filter((g): g is Gauge => !!g);
  if (shown.length === 0 && !tireWheels(state)) return null;
  const drawn = shown.filter((g) => g.fraction != null || g.heading != null);
  const plain = shown.filter((g) => g.fraction == null && g.heading == null);
  return (
    <div data-testid="live-gauges">
      {note && <p className="mb-2 text-xs text-neutral-400">{note}</p>}
      {/* Every row is filled: what is left over grows to take it. */}
      <div className="flex flex-wrap gap-2">
        {drawn.map((g) => (
          <Tile key={g.id} g={g} />
        ))}
        {plain.length > 0 && <Plain items={plain} />}
        <Tires state={state} />
      </div>
    </div>
  );
}

export const degrees = (c: number, unit: TemperatureUnit) => formatTemperature(c, unit, 0);

// The battery's temperature: the arc runs over what this charge or drive has seen, coolest cell to warmest.
export function batteryGauge(state: VehicleState, unit: TemperatureUnit, seen: { pack_temp_avg_c?: number; pack_temp_min_c?: number; pack_temp_max_c?: number }[], span: "charge" | "drive" | null): Gauge | null {
  const now = state.pack_temp_avg_c;
  if (!now) return null;
  const temps = seen.flatMap((s) => [s.pack_temp_min_c, s.pack_temp_max_c, s.pack_temp_avg_c]).filter((t): t is number => !!t);
  const lo = Math.min(now, ...temps);
  const hi = Math.max(now, ...temps);
  const ranged = span != null && temps.length > 0 && hi - lo >= 2;
  return {
    id: "battery-temp",
    title: "Battery temperature",
    value: degrees(now, unit),
    fraction: ranged ? (now - lo) / (hi - lo) : null,
    caption: ranged ? `this ${span}: ${degrees(lo, unit)} to ${degrees(hi, unit)}` : null,
  };
}

export function cellsGauge(state: VehicleState, unit: TemperatureUnit): Gauge | null {
  const { pack_temp_min_c: lo, pack_temp_max_c: hi } = state;
  if (!lo || !hi) return null;
  return { id: "cells", title: "Cells, coolest and warmest", value: `${degrees(lo, unit)} to ${degrees(hi, unit)}`, fraction: null };
}

// The same spread as a line under the battery temperature gauge.
export function cellsNote(state: VehicleState, unit: TemperatureUnit): string | null {
  const { pack_temp_min_c: lo, pack_temp_max_c: hi } = state;
  return lo && hi ? `cells ${degrees(lo, unit)} to ${degrees(hi, unit)}` : null;
}
