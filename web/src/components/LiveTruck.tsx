// The Live page's picture of the truck while it stands: the owner's own side picture from Rivian (left side, nose to the left), with the tire
// pressures and whatever is open. Where the picture was measured (R1S) the pressures stand under the wheels and open parts are outlined.
// Without a picture the same figures are plain rows. What is open or unlocked is also said at the top of the page.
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

// A character of the 12px name is about 17 units wide on a phone, where the picture is smallest; a row of names is 48 high.
const CHAR = 17;
const ROW = 48;
const GAP = 20;

export type Mark = { key: Part; name: string };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// What is open, one entry per part. The picture shows the left side, so the name says which side.
export function openMarks(s: VehicleState, model: string): Mark[] {
  const known = (name: string) => !s.closures_unreported?.includes(name);
  const out: Mark[] = [];
  const openDoorNames = known("doors") && !s.doors_closed ? DOORS.filter(([bit]) => ((s.closures_open ?? 0) & bit) !== 0).map(([, name]) => name) : [];
  for (const row of ["front", "rear"] as const) {
    for (const kind of ["door", "window"] as const) {
      const sides = (["left", "right"] as const).filter((side) =>
        kind === "door" ? openDoorNames.includes(`${row} ${side}`) : s[`window_${row}_${side}_closed`] === "open",
      );
      if (sides.length === 0) continue;
      out.push({ key: `${row}-${kind}`, name: sides.length === 2 ? `Both ${row} ${kind}s` : `${cap(row)} ${sides[0]} ${kind}` });
    }
  }
  const r1t = model === "R1T";
  const simple: [Part, boolean, boolean][] = [
    ["frunk", true, s.frunk_closed],
    ["liftgate", !r1t, s.liftgate_closed],
    ["tailgate", true, s.tailgate_closed],
    ["tonneau", r1t, s.tonneau_closed],
  ];
  for (const [name, has, closed] of simple) {
    if (has && known(name) && !closed) out.push({ key: name, name: cap(name) });
  }
  return out;
}

const points = (poly: string) => poly.split(" ").map((p) => p.split(",").map(Number) as [number, number]);
const middle = (poly: string) => {
  const xs = points(poly).map((p) => p[0]);
  return (Math.min(...xs) + Math.max(...xs)) / 2;
};

// Names in rows above the picture: each centred over its part where there is room, pushed aside where there is not, and on a new row when the
// line is full.
export function placeNames<T extends { name: string; x: number }>(items: T[], box: { x: number; w: number }): (T & { at: number; row: number })[] {
  const half = (s: string) => (s.length * CHAR) / 2;
  const rows: T[][] = [];
  let used = 0;
  for (const item of [...items].sort((a, b) => a.x - b.x)) {
    const need = item.name.length * CHAR + GAP;
    if (rows.length === 0 || used + need > box.w + GAP) {
      rows.push([]);
      used = 0;
    }
    rows[rows.length - 1].push(item);
    used += need;
  }
  return rows.flatMap((items, row) => {
    const out = items.map((m) => ({ ...m, at: m.x, row }));
    let edge = box.x;
    for (const m of out) {
      m.at = Math.max(m.at, edge + half(m.name));
      edge = m.at + half(m.name) + GAP;
    }
    edge = box.x + box.w;
    for (let i = out.length - 1; i >= 0; i--) {
      out[i].at = Math.min(out[i].at, edge - half(out[i].name));
      edge = out[i].at - half(out[i].name) - GAP;
    }
    return out;
  });
}

// A door and a window of one row share one name: "Front left door, window", or the window in full when it is on another side.
function named(marks: Mark[]): { name: string; keys: Part[] }[] {
  const rowOf = (key: string) => key.replace(/-(door|window)$/, "");
  const side = (name: string) => name.replace(/ (door|window)s?$/, "");
  return marks.flatMap((m) => {
    const other = marks.find((o) => o.key !== m.key && rowOf(o.key) === rowOf(m.key));
    if (other && m.key.endsWith("-window")) return [];
    if (!other) return [{ name: m.name, keys: [m.key] }];
    const name = side(other.name) === side(m.name) ? `${m.name}, window` : `${m.name}, ${other.name.toLowerCase()}`;
    return [{ name, keys: [m.key, other.key] }];
  });
}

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

export function LiveTruck({ vehicle, state: s, charging, small = false, tires = true }: { vehicle: Vehicle; state: VehicleState; charging: boolean; small?: boolean; tires?: boolean }) {
  const model = vehicle.model;
  const light = useIsLight();
  const [broken, setBroken] = useState("");
  const url = pickSideImage(vehicle.images, light);
  const marks = openMarks(s, model);
  const line = closureLine(s, model);
  const allShut = line === "All closed and locked";
  // "Unlocked" is said at the top of the page; what is shut is still worth saying under the truck.
  const shut = (line && line !== "Unlocked") || marks.length > 0 ? null : knownShut(s, model);
  const wheels = ((tires ? tireWheels(s) : null) ?? []).filter((w) => w.psi != null);
  if (!allShut && !shut && marks.length === 0 && wheels.length === 0) return null;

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

  if (!url || broken === url) {
    return (
      <Card title={wheels.length > 0 ? "Tires and doors" : "Doors"}>
        <div data-testid="live-truck-rows">
          {tireRows}
          <dl className="mt-2 space-y-2 text-sm empty:hidden">
            {named(marks).map((m) => (
              <div key={m.name} data-testid="live-open-row" className="flex items-baseline justify-between gap-3">
                <dt className="text-neutral-400">{m.name}</dt>
                <dd className="font-medium text-amber-300">Open</dd>
              </div>
            ))}
          </dl>
          {closures && <div className="mt-3">{closures}</div>}
        </div>
      </Card>
    );
  }

  const shape = model === "R1S" ? R1S_SHAPE : OTHER_SHAPE;
  const { crop } = shape;
  const spots = named(marks).map((m, i) => {
    const polys = m.keys.flatMap((k) => shape.parts[k] ?? []);
    const top = polys.length > 0 ? Math.min(...polys.flatMap((p) => points(p).map((xy) => xy[1]))) : null;
    return { name: m.name, top, x: polys.length > 0 ? middle(polys[0]) : crop.x + (crop.w * (i + 1)) / (marks.length + 1) };
  });
  const names = placeNames(spots, crop);
  const head = names.length > 0 ? (Math.max(...names.map((n) => n.row)) + 1) * ROW + 6 : 0;
  const view = { x: crop.x, y: crop.y - head, w: crop.w, h: crop.h + head };
  const left = (x: number) => ((x - view.x) / view.w) * 100;
  const top = (y: number) => ((y - view.y) / view.h) * 100;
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
          {marks.flatMap((m) =>
            shape.parts[m.key] ? [<polygon key={m.key} data-testid={`live-open-${m.key}`} points={shape.parts[m.key]} className="fill-amber-400/40 stroke-amber-400" strokeWidth="4" strokeLinejoin="round" />] : [],
          )}
          {names.map((n) =>
            n.top == null ? null : <line key={n.name} x1={n.at} y1={view.y + (n.row + 1) * ROW - 6} x2={n.x} y2={n.top} className="stroke-amber-400" strokeWidth="2.5" />,
          )}
          {charging && shape.port && (
            <g data-testid="live-charge-port" transform={`translate(${shape.port[0]} ${shape.port[1]})`}>
              <circle r="17" className="fill-emerald-500" />
              <path d="M3 -12 L-8 3 H-1 L-3 12 L8 -3 H1 Z" fill="#06080C" />
            </g>
          )}
        </svg>
        {names.length > 0 && (
          <div data-testid="live-open-names">
            {names.map((n) => (
              <span key={n.name} className="absolute -translate-x-1/2 whitespace-nowrap text-xs font-medium text-amber-300" style={{ left: `${left(n.at)}%`, top: `${top(view.y + n.row * ROW)}%` }}>
                {n.name}
              </span>
            ))}
          </div>
        )}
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
