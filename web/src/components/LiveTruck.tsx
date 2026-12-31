// The Live page's picture of the truck while it stands: the side drawing with the tire pressures under the wheels, and whatever is open
// marked in yellow and named over it. The lock and "all closed" are one line below.
import type { VehicleState } from "../lib/api";
import { tireWheels } from "../lib/truckHealth";
import { CarSketch } from "./CarSketch";
import { closureLine, ClosureNote, DOORS } from "./LiveFacts";

// An area of the drawing (400 x 160, nose to the right) as a polygon.
type Area = { door: string; points: string; x: number };
const rect = (door: string, x1: number, y1: number, x2: number, y2: number): Area => ({ door, points: `${x1},${y1} ${x2},${y1} ${x2},${y2} ${x1},${y2}`, x: (x1 + x2) / 2 });

type Shape = {
  wheels: [number, number]; // rear and front hub
  doors: { front: Area; rear: Area };
  windows: { front: Area; rear: Area };
  frunk: Area;
  liftgate?: Area;
  tailgate?: Area;
  tonneau?: Area;
};

const R1S_SHAPE: Shape = {
  wheels: [108, 301.6],
  doors: { front: rect("door", 207, 65, 267, 122), rear: rect("door", 143, 65, 204, 122) },
  windows: { front: { door: "window", points: "207,36 255,36 279,62 207,62", x: 236 }, rear: rect("window", 136, 36, 204, 62) },
  frunk: { door: "frunk", points: "289,66 356,72 361,85 289,80", x: 325 },
  liftgate: rect("liftgate", 39, 32, 55, 114),
};

const R1T_SHAPE: Shape = {
  wheels: [95.2, 312.8],
  doors: { front: rect("door", 218, 65, 278, 122), rear: rect("door", 147, 65, 215, 122) },
  windows: { front: { door: "window", points: "218,36 266,36 292,62 218,62", x: 248 }, rear: rect("window", 150, 36, 215, 62) },
  frunk: { door: "frunk", points: "302,67 369,72 373,85 302,81", x: 338 },
  tailgate: rect("tailgate", 26, 66, 42, 114),
  tonneau: rect("tonneau", 30, 58, 141, 68),
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// What to mark: one entry per area of the drawing, with the name written over it. A side-on drawing shows a left and a right door in the
// same place, so the name says which.
export function openMarks(s: VehicleState, model: string): { key: string; areas: Area[]; name: string; x: number }[] {
  const shape = model === "R1T" ? R1T_SHAPE : R1S_SHAPE;
  const known = (name: string) => !s.closures_unreported?.includes(name);
  const out: { key: string; areas: Area[]; name: string; x: number }[] = [];
  const openDoorNames = known("doors") && !s.doors_closed ? DOORS.filter(([bit]) => ((s.closures_open ?? 0) & bit) !== 0).map(([, name]) => name) : [];
  for (const row of ["rear", "front"] as const) {
    for (const [kind, areas] of [["door", shape.doors], ["window", shape.windows]] as const) {
      const sides = (["left", "right"] as const).filter((side) =>
        kind === "door" ? openDoorNames.includes(`${row} ${side}`) : s[`window_${row}_${side}_closed`] === "open",
      );
      if (sides.length === 0) continue;
      const which = sides.length === 2 ? `Both ${row} ${kind}s` : `${cap(row)} ${sides[0]} ${kind}`;
      out.push({ key: `${row}-${kind}`, areas: [areas[row]], name: which, x: areas[row].x });
    }
  }
  const simple: [string, Area | undefined, boolean][] = [
    ["frunk", shape.frunk, s.frunk_closed],
    ["liftgate", shape.liftgate, s.liftgate_closed],
    ["tailgate", shape.tailgate, s.tailgate_closed],
    ["tonneau", shape.tonneau, s.tonneau_closed],
  ];
  for (const [name, area, closed] of simple) {
    if (area && known(name) && !closed) out.push({ key: name, areas: [area], name: cap(name), x: area.x });
  }
  return out.sort((a, b) => a.x - b.x);
}

// Short of "All closed and locked" (the truck left something unreported), say only what it did report.
function knownShut(s: VehicleState, model: string): string | null {
  const known = (name: string) => !s.closures_unreported?.includes(name);
  const names = ["doors", "frunk", ...(model === "R1T" ? ["tailgate", "tonneau"] : ["liftgate"])].filter(known);
  const windows = [s.window_front_left_closed, s.window_front_right_closed, s.window_rear_left_closed, s.window_rear_right_closed];
  if (windows.every((w) => w === "closed")) names.push("windows");
  const parts = [names.length > 0 ? `${cap(names.join(", "))} closed` : "", known("locked") && s.locked ? "Locked" : ""].filter(Boolean);
  return parts.join(" · ") || null;
}

export function LiveTruck({ model, state: s, charging, small = false }: { model: string; state: VehicleState; charging: boolean; small?: boolean }) {
  const r1t = model === "R1T";
  const shape = r1t ? R1T_SHAPE : R1S_SHAPE;
  const marks = openMarks(s, model);
  const line = closureLine(s);
  const shut = line ? null : knownShut(s, model);
  const wheels = (tireWheels(s) ?? []).filter((w) => w.psi != null);
  if (!line && !shut && marks.length === 0 && wheels.length === 0) return null;
  const at = (x: number) => ({ left: `${x / 4}%` });
  return (
    <div data-testid="live-truck-view" className={`mx-auto w-full ${small ? "max-w-[340px]" : "max-w-[520px]"}`}>
      {marks.length > 0 && (
        // Two heights, taken in turn, so names over neighbouring areas do not run into each other.
        <div data-testid="live-open-names" className="relative h-9">
          {marks.map((m, i) => (
            <span key={m.key} style={at(m.x)} className={`absolute -translate-x-1/2 whitespace-nowrap text-xs font-medium text-amber-300 ${i % 2 ? "top-0" : "top-4"}`}>
              {m.name}
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        <CarSketch model={model} charging={charging} className="!max-w-none" />
        {marks.length > 0 && (
          <svg aria-hidden="true" viewBox="0 0 400 160" className="absolute inset-0 h-full w-full">
            {marks.flatMap((m) => m.areas.map((a) => <polygon key={m.key} data-testid={`live-open-${m.key}`} points={a.points} className="fill-amber-400/60 stroke-amber-300" strokeWidth="1.5" strokeLinejoin="round" />))}
          </svg>
        )}
      </div>
      {wheels.length > 0 && (
        <div data-testid="live-tires" className="relative h-9">
          {(["rear", "front"] as const).map((row, i) => {
            const pair = wheels.filter((w) => w.pos.startsWith(row[0])).sort((a, b) => a.pos.localeCompare(b.pos));
            if (pair.length === 0) return null;
            return (
              <div key={row} style={at(shape.wheels[i])} className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-center">
                <p className="text-[11px] text-neutral-500">{cap(row)} tires, psi</p>
                <p className="text-sm font-medium tabular-nums text-neutral-100">
                  {pair.map((w) => (
                    <span key={w.pos} className={`mx-1 ${w.low || w.rivianLow ? "text-amber-300" : ""}`}>
                      <span className="text-xs font-normal text-neutral-500">{w.pos.endsWith("l") ? "L" : "R"} </span>
                      {Math.round(w.psi as number)}
                    </span>
                  ))}
                </p>
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-2 text-center">
        {line ? <ClosureNote state={s} /> : shut && <p data-testid="live-closures" className="text-sm text-neutral-300">{shut}</p>}
      </div>
    </div>
  );
}
