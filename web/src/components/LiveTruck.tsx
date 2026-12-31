// The Live page's picture of the truck while it stands: the side drawing with the tire pressures under the wheels, and whatever is open
// marked in yellow and named just above it. "All closed and locked" is one line below; what is open or unlocked is said at the top of the page.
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
  // Its name stands right of the charging bolt, which ends at 312.
  frunk: { door: "frunk", points: "289,66 356,72 361,85 289,80", x: 335 },
  liftgate: rect("liftgate", 39, 32, 55, 80),
  tailgate: rect("tailgate", 39, 82, 55, 114),
};

const R1T_SHAPE: Shape = {
  wheels: [95.2, 312.8],
  doors: { front: rect("door", 218, 65, 278, 122), rear: rect("door", 147, 65, 215, 122) },
  windows: { front: { door: "window", points: "218,36 266,36 292,62 218,62", x: 248 }, rear: rect("window", 150, 36, 215, 62) },
  frunk: { door: "frunk", points: "302,67 369,72 373,85 302,81", x: 338 },
  tailgate: rect("tailgate", 26, 66, 42, 114),
  tonneau: rect("tonneau", 30, 58, 141, 68),
};

// Where a part's name stands (drawing units, y grows down): over the roof, or over the hood or bed for the parts that sit low. A character of the
// 12-unit label is about 6.5 units wide.
const NAME_HIGH = 8;
const NAME_LOW = 46;
const NAME_HEADROOM = 24;
const CHAR = 6.5;

// Names of one height, centred over their part where there is room and pushed apart where there is not, so no two overlap.
export function placeNames<T extends { name: string; x: number }>(items: T[]): (T & { at: number })[] {
  const half = (s: string) => (s.length * CHAR) / 2;
  const out = [...items].sort((a, b) => a.x - b.x).map((m) => ({ ...m, at: m.x }));
  let edge = 0;
  for (const m of out) {
    m.at = Math.max(m.at, edge + half(m.name));
    edge = m.at + half(m.name) + 8;
  }
  edge = 400;
  for (let i = out.length - 1; i >= 0; i--) {
    out[i].at = Math.min(out[i].at, edge - half(out[i].name));
    edge = out[i].at - half(out[i].name) - 8;
  }
  return out;
}

// The drawing shows the truck's right side. With only left-side doors or windows open it is turned round, so the marked one is the open one.
export function showsLeftSide(marks: { name: string }[]): boolean {
  const names = marks.map((m) => m.name.toLowerCase());
  return names.some((n) => n.includes(" left ")) && !names.some((n) => n.includes(" right ") || n.startsWith("both "));
}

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
  const names = ["doors", "frunk", ...(model === "R1T" ? ["tailgate", "tonneau"] : ["liftgate", "tailgate"])].filter(known);
  const windows = [s.window_front_left_closed, s.window_front_right_closed, s.window_rear_left_closed, s.window_rear_right_closed];
  if (windows.every((w) => w === "closed")) names.push("windows");
  const parts = [names.length > 0 ? `${cap(names.join(", "))} closed` : "", known("locked") && s.locked ? "Locked" : ""].filter(Boolean);
  return parts.join(" · ") || null;
}

export function LiveTruck({ model, state: s, charging, small = false }: { model: string; state: VehicleState; charging: boolean; small?: boolean }) {
  const r1t = model === "R1T";
  const shape = r1t ? R1T_SHAPE : R1S_SHAPE;
  const marks = openMarks(s, model);
  const line = closureLine(s, model);
  const allShut = line === "All closed and locked";
  const shut = line || marks.length > 0 ? null : knownShut(s, model);
  const wheels = (tireWheels(s) ?? []).filter((w) => w.psi != null);
  if (!allShut && !shut && marks.length === 0 && wheels.length === 0) return null;
  const left = showsLeftSide(marks);
  const flip = (x: number) => (left ? 400 - x : x);
  const at = (x: number) => ({ left: `${x / 4}%` });
  // A door and a window of one row share one name, over the door: "Front left door, window", or the window in full when it is on another side.
  const rowOf = (key: string) => key.replace(/-(door|window)$/, "");
  const spots = marks.flatMap((m) => {
    const other = marks.find((o) => o.key !== m.key && rowOf(o.key) === rowOf(m.key));
    if (other && m.key.endsWith("-window")) return [];
    const side = (name: string) => name.replace(/ (door|window)s?$/, "");
    const name = !other ? m.name : side(other.name) === side(m.name) ? `${m.name}, window` : `${m.name}, ${other.name.toLowerCase()}`;
    const areas = [...m.areas, ...(other?.areas ?? [])];
    const top = Math.min(...areas.flatMap((a) => a.points.split(" ").map((pt) => Number(pt.split(",")[1]))));
    // The hood and the bed lie low, so their names stand just over them; everything else is named over the roof.
    const low = m.key === "frunk" || m.key === "tailgate" || m.key === "tonneau";
    return [{ x: flip(m.x), name, top, height: low ? NAME_LOW : NAME_HIGH }];
  });
  const names = [NAME_HIGH, NAME_LOW].flatMap((y) => placeNames(spots.filter((o) => o.height === y)));
  return (
    <div data-testid="live-truck-view" className={`mx-auto w-full ${small ? "max-w-[340px]" : "max-w-[520px]"}`}>
      {/* Room above the drawing for the names, only when there is something to name. 24 of the drawing's 400 units. */}
      <div className={`relative ${marks.length > 0 ? "pt-[6%]" : ""}`}>
        <CarSketch model={model} charging={charging} className={`!max-w-none ${left ? "-scale-x-100 [&>span]:-scale-x-100" : ""}`} />
        {marks.length > 0 && (
          <svg viewBox={`0 -${NAME_HEADROOM} 400 ${160 + NAME_HEADROOM}`} className="absolute inset-0 h-full w-full overflow-visible">
            <g aria-hidden="true" transform={left ? "matrix(-1 0 0 1 400 0)" : undefined} data-testid={left ? "live-left-side" : undefined}>
              {marks.flatMap((m) => m.areas.map((a) => <polygon key={m.key} data-testid={`live-open-${m.key}`} points={a.points} className="fill-amber-400/60 stroke-amber-300" strokeWidth="1.5" strokeLinejoin="round" />))}
            </g>
            <g data-testid="live-open-names">
              {names.map((n) => (
                <g key={n.name}>
                  <line aria-hidden="true" x1={n.at} y1={n.height + 4} x2={n.x} y2={n.top} className="stroke-amber-300" strokeWidth="1" />
                  <text x={n.at} y={n.height} textAnchor="middle" fontSize="12" className="fill-amber-300 font-medium">
                    {n.name}
                  </text>
                </g>
              ))}
            </g>
          </svg>
        )}
      </div>
      {wheels.length > 0 && (
        <div data-testid="live-tires" className="relative h-9">
          {(["rear", "front"] as const).map((row, i) => {
            const pair = wheels.filter((w) => w.pos.startsWith(row[0])).sort((a, b) => a.pos.localeCompare(b.pos));
            if (pair.length === 0) return null;
            return (
              <div key={row} style={at(flip(shape.wheels[i]))} className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-center">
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
        {allShut ? <ClosureNote state={s} model={model} /> : shut && <p data-testid="live-closures" className="text-sm text-neutral-300">{shut}</p>}
      </div>
    </div>
  );
}
