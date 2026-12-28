import { asSent, chartPicks, clockText, dayText, listOrder, placeText, stopLines, zoneText, type ChartPick, type ProblemStop } from "./serviceReport";

// The report's pictures, for the photo slots of Rivian's service request: at most three, 4:3, readable on a phone. Always black on white, whatever the
// app's theme, since they are looked at elsewhere.
export const MAX_IMAGES = 3;
export const IMG_W = 1600;
export const IMG_H = 1200;
const PAD = 90;
const FONT = "system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif";
const INK = "#171717";
const MUTED = "#525252";
const LINE = "#1d4ed8";
const MARK = "#b91c1c";
const FOOT = "From the owner's own records, made with Rivolt. Not a Rivian document.";
// Rows on the list picture; the rest are in the text.
const LIST_ROWS = 7;

export type ServiceImage = { name: string; alt: string; paint: (g: CanvasRenderingContext2D) => void };

export function serviceImages(picked: ProblemStop[]): ServiceImage[] {
  if (picked.length === 0) return [];
  const sent = asSent(picked);
  const charts = chartPicks(sent, MAX_IMAGES - 1);
  return [
    { name: "charging-1-list.jpg", alt: "List of the charging problems", paint: (g) => paintList(g, listOrder(sent)) },
    ...charts.map((c, i) => ({
      name: `charging-${i + 2}-power.jpg`,
      alt: `Charging power on ${dayText(c.trace.started_at, c.stop.tz)}, ${placeText(c.stop)}`,
      paint: (g: CanvasRenderingContext2D) => paintChart(g, c),
    })),
  ];
}

export function paintImage(canvas: HTMLCanvasElement, img: ServiceImage): boolean {
  const g = canvas.getContext("2d");
  if (!g) return false;
  canvas.width = IMG_W;
  canvas.height = IMG_H;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, IMG_W, IMG_H);
  g.textBaseline = "alphabetic";
  img.paint(g);
  label(g, FOOT, PAD, IMG_H - 45, 28, MUTED);
  return true;
}

export async function imageBlob(img: ServiceImage): Promise<Blob> {
  const canvas = document.createElement("canvas");
  if (!paintImage(canvas, img)) throw new Error("This browser can't make the pictures.");
  const b = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.92));
  if (!b) throw new Error("This browser can't make the pictures.");
  return b;
}

function label(g: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color = INK, weight = 400, align: CanvasTextAlign = "left") {
  g.font = `${weight} ${size}px ${FONT}`;
  g.fillStyle = color;
  g.textAlign = align;
  g.fillText(s, x, y);
}

// fit cuts s to one line of at most w pixels.
function fit(g: CanvasRenderingContext2D, s: string, size: number, w: number, weight = 400): string {
  g.font = `${weight} ${size}px ${FONT}`;
  if (g.measureText(s).width <= w) return s;
  let t = s;
  while (t.length > 1 && g.measureText(`${t}…`).width > w) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

function paintList(g: CanvasRenderingContext2D, stops: ProblemStop[]) {
  // The newest are the likeliest to still be in the truck's logs.
  const shown = stops.slice(-LIST_ROWS);
  const w = IMG_W - 2 * PAD;
  label(g, "Charging problems", PAD, 125, 60, INK, 600);
  label(g, shown.length < stops.length ? `The latest ${shown.length} of ${stops.length} stops, local times` : "Local times", PAD, 178, 34, MUTED);
  shown.forEach((s, i) => {
    const y = 232 + i * 128;
    g.fillStyle = "#d4d4d4";
    g.fillRect(PAD, y - 12, w, 2);
    const lines = stopLines(s);
    label(g, fit(g, `${dayText(s.started_at, s.tz)} · ${placeText(s)}`, 36, w, 600), PAD, y + 36, 36, INK, 600);
    const more = lines.length > 1 ? ` (+${lines.length - 1} more)` : "";
    label(g, fit(g, `${lines[0] ?? ""}${more}`, 32, w), PAD, y + 82, 32, INK);
  });
}

const niceStep = (max: number, n: number) => {
  const raw = max / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((k) => k * mag).find((v) => v >= raw) ?? raw;
};

function paintChart(g: CanvasRenderingContext2D, { stop, trace, events }: ChartPick) {
  const w = IMG_W - 2 * PAD;
  const e = events[0];
  const head = e.kind === "power_drop" ? `Power fell from ${e.kw_before} to ${e.kw_after} kW` : e.kind === "cut_off" ? "Charging ended early" : "Fault while charging";
  label(g, head, PAD, 125, 60, INK, 600);
  label(g, fit(g, `${dayText(trace.started_at, stop.tz)} (${zoneText(trace.started_at, stop.tz)}), ${placeText(stop)}`, 36, w), PAD, 180, 36, MUTED);

  const x0 = PAD + 90;
  const x1 = IMG_W - PAD;
  const y0 = IMG_H - 190;
  const y1 = 330;
  const last = Math.max(60, trace.points[trace.points.length - 1].s);
  const top = Math.max(10, ...trace.points.map((p) => p.kw));
  const step = niceStep(top, 4);
  const yMax = Math.ceil(top / step) * step;
  const X = (s: number) => x0 + (Math.min(Math.max(s, 0), last) / last) * (x1 - x0);
  const Y = (kw: number) => y0 - (Math.max(kw, 0) / yMax) * (y0 - y1);
  for (let kw = 0; kw <= yMax + 1e-6; kw += step) {
    g.fillStyle = kw === 0 ? "#737373" : "#e5e5e5";
    g.fillRect(x0, Y(kw) - 1, x1 - x0, 2);
    label(g, String(Math.round(kw)), x0 - 18, Y(kw) + 11, 30, MUTED, 400, "right");
  }
  label(g, "kW", x0 - 18, y1 - 36, 30, MUTED, 400, "right");
  const start = Date.parse(trace.started_at);
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const s = (last * i) / ticks;
    label(g, clockText(new Date(start + s * 1000).toISOString(), stop.tz), X(s), y0 + 48, 30, MUTED, 400, i === 0 ? "left" : i === ticks ? "right" : "center");
  }
  g.strokeStyle = LINE;
  g.lineWidth = 6;
  g.lineJoin = "round";
  g.beginPath();
  trace.points.forEach((p, i) => (i === 0 ? g.moveTo(X(p.s), Y(p.kw)) : g.lineTo(X(p.s), Y(p.kw))));
  g.stroke();
  // Each problem is a line at its time, named above the chart; at most two so the names never collide.
  events.slice(0, 2).forEach((ev, i) => {
    const x = X((Date.parse(ev.at) - start) / 1000);
    g.fillStyle = MARK;
    g.fillRect(x - 2, y1 - 20 - (1 - i) * 44, 4, y0 - y1 + 20 + (1 - i) * 44);
    const soc = ev.soc == null ? "" : `, ${Math.round(ev.soc)}% charged`;
    const right = x > (x0 + x1) / 2;
    const text = `${clockText(ev.at, stop.tz)}: ${ev.kind === "power_drop" ? "power dropped" : ev.kind === "cut_off" ? `ended. ${ev.text}` : ev.text}${soc}`;
    label(g, fit(g, text, 32, right ? x - PAD : IMG_W - PAD - x), right ? x - 14 : x + 14, y1 - 28 - (1 - i) * 44, 32, MARK, 600, right ? "right" : "left");
  });
}
