// The Live page's picture of the truck while it stands: the owner's own side picture from Rivian (left side, nose to the left), with the tire
// pressures. Where the picture was measured (R1S) the pressures stand under the wheels and open parts are outlined, without words.
// Without a picture the same figures are plain rows. What is open or unlocked is said at the top of the page.
import { useState } from "react";
import type { Vehicle, VehicleState } from "../lib/api";
import { tireWheels, type TirePos } from "../lib/truckHealth";
import { pickSideImage, useIsLight } from "../lib/vehicleImage";
import { Card } from "./ui";
import { closureLine, ClosureNote, DOORS } from "./LiveFacts";

// All coordinates are pixels of Rivian's 1080x708 side picture.
type Box = { x: number; y: number; w: number; h: number };
type Part = "front-door" | "rear-door" | "front-window" | "rear-window" | "frunk" | "liftgate" | "tailgate" | "tonneau";
type Shape = { crop: Box; wheels?: { front: number; rear: number }; port?: [number, number]; parts: Partial<Record<Part, string>> };

const R1S_SHAPE: Shape = {
  crop: { x: 80, y: 180, w: 910, h: 355 },
  wheels: { front: 246, rear: 789 },
  port: [137, 368],
  parts: {
    "front-door": "350,298 548,298 545,422 350,422",
    "rear-door": "550,298 743,298 745,348 718,372 698,422 549,422",
    "front-window": "414,262 466,222 540,222 532,293 420,295",
    "rear-window": "571,221 725,221 722,291 571,293",
    frunk: "112,322 172,303 300,292 344,297 338,308 180,317 118,332",
    liftgate: "920,213 949,216 969,305 937,306",
    tailgate: "937,322 969,325 973,385 938,396",
  },
};
// A model whose picture was not measured: a wider crop, no outlines, and nothing placed by where its wheels might be.
const OTHER_SHAPE: Shape = { crop: { x: 60, y: 150, w: 960, h: 410 }, parts: {} };

// The parts the picture can outline that are open. The problems box at the top of the page names them; the picture only marks where.
export function openParts(s: VehicleState, model: string): Part[] {
  const known = (name: string) => !s.closures_unreported?.includes(name);
  const open = known("doors") && !s.doors_closed ? DOORS.filter(([bit]) => ((s.closures_open ?? 0) & bit) !== 0).map(([, name]) => name) : [];
  const out: Part[] = [];
  for (const row of ["front", "rear"] as const) {
    if (open.some((name) => name.startsWith(row))) out.push(`${row}-door`);
    if (s[`window_${row}_left_closed`] === "open" || s[`window_${row}_right_closed`] === "open") out.push(`${row}-window`);
  }
  const r1t = model === "R1T";
  const simple: [Part, boolean, boolean][] = [
    ["frunk", true, s.frunk_closed],
    ["liftgate", !r1t, s.liftgate_closed],
    ["tailgate", true, s.tailgate_closed],
    ["tonneau", r1t, s.tonneau_closed],
  ];
  for (const [name, has, closed] of simple) {
    if (has && known(name) && !closed) out.push(name);
  }
  return out;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// Short of "All closed and locked" (the truck left something unreported), say only what it did report.
function knownShut(s: VehicleState, model: string): string | null {
  const known = (name: string) => !s.closures_unreported?.includes(name);
  const names = ["doors", "frunk", ...(model === "R1T" ? ["tailgate", "tonneau"] : ["liftgate", "tailgate"])].filter(known);
  const windows = [s.window_front_left_closed, s.window_front_right_closed, s.window_rear_left_closed, s.window_rear_right_closed];
  if (windows.every((w) => w === "closed")) names.push("windows");
  const parts = [names.length > 0 ? `${cap(names.join(", "))} closed` : "", known("locked") && s.locked ? "Locked" : ""].filter(Boolean);
  return parts.join(" · ") || null;
}

const TIRE_ROWS = ["front", "rear"] as const;

export function LiveTruck({ vehicle, state: s, charging, small = false }: { vehicle: Vehicle; state: VehicleState; charging: boolean; small?: boolean }) {
  const model = vehicle.model;
  const light = useIsLight();
  const [broken, setBroken] = useState("");
  const url = pickSideImage(vehicle.images, light);
  const marks = openParts(s, model);
  const line = closureLine(s, model);
  const allShut = line === "All closed and locked";
  // "Unlocked" is said at the top of the page; what is shut is still worth saying under the truck.
  const shut = (line && line !== "Unlocked") || marks.length > 0 ? null : knownShut(s, model);
  const wheels = (tireWheels(s) ?? []).filter((w) => w.psi != null);
  const bare = !url || broken === url;
  if (!allShut && !shut && wheels.length === 0 && (bare || marks.length === 0)) return null;

  const pressures = (row: (typeof TIRE_ROWS)[number]) => wheels.filter((w) => w.pos.startsWith(row[0])).sort((a, b) => a.pos.localeCompare(b.pos));
  const psi = (pos: TirePos, value: number, warn: boolean) => (
    <span key={pos} className={`mx-1 ${warn ? "text-amber-300" : ""}`}>
      <span className="text-xs font-normal text-neutral-500">{pos.endsWith("l") ? "L" : "R"} </span>
      {Math.round(value)}
    </span>
  );
  const closures = allShut ? <ClosureNote state={s} model={model} /> : shut && <p data-testid="live-closures" className="text-sm text-neutral-300">{shut}</p>;

  const tireRows = (
    <dl className="space-y-2 text-sm">
      {TIRE_ROWS.map((row) => {
        const pair = pressures(row);
        return (
          pair.length > 0 && (
            <div key={row} className="flex items-baseline justify-between gap-3">
              <dt className="text-neutral-400">{cap(row)} tires, psi</dt>
              <dd className="font-medium tabular-nums text-neutral-100">{pair.map((w) => psi(w.pos, w.psi as number, w.low || w.rivianLow))}</dd>
            </div>
          )
        );
      })}
    </dl>
  );

  if (bare) {
    return (
      <Card title="Tires and doors">
        <div data-testid="live-truck-rows">
          {tireRows}
          {closures && <div className="mt-3">{closures}</div>}
        </div>
      </Card>
    );
  }

  const shape = model === "R1S" ? R1S_SHAPE : OTHER_SHAPE;
  const { crop } = shape;
  const view = crop;
  const left = (x: number) => ((x - view.x) / view.w) * 100;
  return (
    <div data-testid="live-truck-view" className={`mx-auto w-full ${small ? "max-w-[420px]" : "max-w-[640px]"}`}>
      <div className="relative w-full overflow-hidden" style={{ aspectRatio: `${view.w} / ${view.h}` }}>
        <img
          data-testid="live-truck-picture"
          src={url}
          alt=""
          onError={() => setBroken(url)}
          className="absolute max-w-none"
          style={{ width: `${(1080 / view.w) * 100}%`, left: `${(-view.x / view.w) * 100}%`, top: `${(-view.y / view.h) * 100}%` }}
        />
        <svg aria-hidden="true" viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} className="absolute inset-0 h-full w-full">
          {marks.flatMap((part) =>
            shape.parts[part] ? [<polygon key={part} data-testid={`live-open-${part}`} points={shape.parts[part]} className="fill-amber-400/40 stroke-amber-400" strokeWidth="4" strokeLinejoin="round" />] : [],
          )}
          {charging && shape.port && (
            <g data-testid="live-charge-port" transform={`translate(${shape.port[0]} ${shape.port[1]})`}>
              <circle r="17" className="fill-emerald-500" />
              <path d="M3 -12 L-8 3 H-1 L-3 12 L8 -3 H1 Z" fill="#06080C" />
            </g>
          )}
        </svg>
      </div>
      {wheels.length > 0 && !shape.wheels && <div data-testid="live-tires">{tireRows}</div>}
      {wheels.length > 0 && shape.wheels && (
        <div data-testid="live-tires" className="relative h-9">
          {TIRE_ROWS.map((row) => {
            const pair = pressures(row);
            if (pair.length === 0) return null;
            return (
              <div key={row} style={{ left: `${left(shape.wheels![row])}%` }} className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-center">
                <p className="text-[11px] text-neutral-500">{cap(row)} tires, psi</p>
                <p className="text-sm font-medium tabular-nums text-neutral-100">{pair.map((w) => psi(w.pos, w.psi as number, w.low || w.rivianLow))}</p>
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-2 text-center">{closures}</div>
    </div>
  );
}
