import type { Basemap } from "../map/shareBasemap";
import { loadPictureFonts, MONO, SANS } from "./pictureFonts";
import { drawBasemap, drawRoute, routePaths } from "./shareCard";
import { RECEIPT_COLORS, type ReceiptTheme } from "./receiptTheme";
import type { ReceiptModel } from "./tripReceipt";

// Paints the trip receipt (a till receipt, on light or dark paper, on a dark ground, as tall as it needs to be). The PNG canvas.toBlob makes carries no
// metadata text. Load the fonts (pictureFonts.ts) before painting.
const W = 1080;
const PAD = 80;
const EDGE = 36;
// The box of the route map, in the card's pixels.
export const MAP_BOX = { w: W - 2 * (EDGE + PAD), h: 560 };

function clip(g: CanvasRenderingContext2D, text: string, max: number): string {
  if (g.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && g.measureText(t + "…").width > max) t = t.slice(0, -1);
  return t + "…";
}

// wrap breaks text at spaces into lines no wider than max, so a long place name moves to the next line instead of being cut off.
function wrap(g: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > max) {
      out.push(line);
      line = word;
    } else line = next;
  }
  if (line) out.push(line);
  return out.length > 0 ? out : [""];
}

function rule(g: CanvasRenderingContext2D, y: number, color: string, dotted = false) {
  g.save();
  g.strokeStyle = color;
  g.lineWidth = 3;
  g.setLineDash(dotted ? [2, 8] : [14, 10]);
  g.beginPath();
  g.moveTo(EDGE + PAD, y);
  g.lineTo(W - EDGE - PAD, y);
  g.stroke();
  g.restore();
}

// draw lays the receipt out from the top and returns its height; the paper fills the canvas, whatever its height.
function draw(g: CanvasRenderingContext2D, m: ReceiptModel, map: Basemap | null, theme: ReceiptTheme): number {
  const c = RECEIPT_COLORS[theme];
  const L = EDGE + PAD;
  const R = W - EDGE - PAD;
  const inner = R - L;
  g.textBaseline = "alphabetic";
  g.fillStyle = c.ground;
  g.fillRect(0, 0, W, g.canvas.height);
  let y = EDGE + 100;
  g.fillStyle = c.paper;
  g.fillRect(EDGE, EDGE, W - 2 * EDGE, g.canvas.height);
  g.fillStyle = c.ink;
  g.font = `700 30px ${MONO}`;
  g.textAlign = "left";
  g.fillText(m.head[0], L, y);
  g.textAlign = "right";
  g.fillText(m.head[1], R, y);
  g.textAlign = "left";
  y += 90;
  let size = 64;
  g.font = `800 ${size}px ${SANS}`;
  while (size > 34 && g.measureText(m.title).width > inner) {
    size -= 4;
    g.font = `800 ${size}px ${SANS}`;
  }
  // A name of the user's own can be longer than one line at the smallest size.
  const title = wrap(g, m.title, inner);
  title.forEach((t, i) => g.fillText(clip(g, t, inner), L, y + i * (size + 8)));
  y += (title.length - 1) * (size + 8);
  y += 50;
  g.fillStyle = c.muted;
  g.font = `400 28px ${MONO}`;
  // With nothing to say under the title, no empty line is left there.
  if (m.sub) {
    g.fillText(clip(g, m.sub, inner), L, y);
    y += 40;
  }
  const route = m.map ? routePaths(m.map) : [];
  if (route.length > 0) {
    if (map) drawBasemap(g, map, L, y, MAP_BOX.w, MAP_BOX.h);
    else drawRoute(g, route, L, y + 10, MAP_BOX.w, MAP_BOX.h - 20, c.ink);
    y += MAP_BOX.h + 20;
    // Only over the map: without one the route is one plain line.
    if (m.ways && map) {
      let x = L;
      g.font = `400 28px ${MONO}`;
      for (const [color, words] of [[c.wayOut, m.ways.there], [c.wayBack, m.ways.back]]) {
        g.fillStyle = color;
        g.fillRect(x, y + 14, 44, 9);
        g.fillStyle = c.ink;
        g.fillText(words, x + 58, y + 27);
        x += 58 + g.measureText(words).width + 48;
      }
      y += 48;
    }
  }
  y += 20;
  rule(g, y, c.rule);
  y += 60;
  for (const l of m.lines) {
    if (!l.title) {
      g.fillStyle = c.muted;
      g.font = `400 27px ${MONO}`;
      g.fillText(clip(g, l.sub, inner), L, y);
      y += 62;
      continue;
    }
    g.fillStyle = c.ink;
    g.font = `700 32px ${MONO}`;
    g.textAlign = "right";
    g.fillText(l.right, R, y);
    const rw = g.measureText(l.right).width;
    g.textAlign = "left";
    g.fillText(clip(g, l.title, inner - rw - 24), L, y);
    y += 40;
    if (l.sub || l.subRight) {
      g.fillStyle = c.muted;
      g.font = `400 27px ${MONO}`;
      g.textAlign = "right";
      g.fillText(l.subRight, R, y);
      const sw = g.measureText(l.subRight).width;
      g.textAlign = "left";
      const lines = l.sub.split("\n").flatMap((t) => wrap(g, t, inner - sw - 24));
      lines.forEach((t, i) => {
        g.fillText(clip(g, t, inner - sw - 24), L, y + i * 36);
      });
      y += 40 + (lines.length - 1) * 36;
    }
    y += 22;
  }
  // A receipt with no rows (a drive) goes from the first rule straight to its totals.
  if (m.lines.length > 0) {
    rule(g, y - 6, c.rule);
    y += 50;
  }
  g.font = `400 32px ${MONO}`;
  const note = (words: string) => {
    g.fillStyle = c.muted;
    g.font = `400 27px ${MONO}`;
    g.textAlign = "right";
    g.fillText(words, R, y);
  };
  const totals: NonNullable<ReceiptModel["cost"]>[] = m.cost ? [...m.totals, m.cost] : m.totals;
  for (const t of totals) {
    g.fillStyle = c.ink;
    g.textAlign = "left";
    g.fillText(t.label, L, y);
    const lw = g.measureText(t.label).width;
    g.textAlign = "right";
    g.font = `700 32px ${MONO}`;
    g.fillText(t.value, R, y);
    const vw = g.measureText(t.value).width;
    g.font = `400 32px ${MONO}`;
    rule(g, y - 8, c.rule, true);
    // The dotted leader sits between label and value: paper over the parts that touch the words.
    g.fillStyle = c.paper;
    g.fillRect(L, y - 40, lw + 12, 50);
    g.fillRect(R - vw - 12, y - 40, vw + 12, 50);
    g.fillStyle = c.ink;
    g.textAlign = "left";
    g.fillText(t.label, L, y);
    g.textAlign = "right";
    g.font = `700 32px ${MONO}`;
    g.fillText(t.value, R, y);
    if (t.note) {
      y += 38;
      note(t.note);
    }
    g.font = `400 32px ${MONO}`;
    y += 52;
  }
  y += 4;
  rule(g, y, c.rule);
  y += 90;
  g.fillStyle = c.ink;
  g.font = `800 68px ${SANS}`;
  g.textAlign = "left";
  g.fillText(m.big[0], L, y);
  g.textAlign = "right";
  g.fillText(m.big[1], R, y);
  if (m.bigNote) {
    y += 44;
    note(m.bigNote);
  }
  y += 24;
  rule(g, y + 10, c.rule);
  y += 80;
  g.fillStyle = c.muted;
  g.font = `400 26px ${MONO}`;
  g.textAlign = "center";
  for (const line of m.footer) {
    g.fillText(line, W / 2, y);
    y += 38;
  }
  g.textAlign = "left";
  return y + 20;
}

// paintReceipt sizes the canvas to the receipt and draws it, with a scalloped bottom edge.
export function paintReceipt(canvas: HTMLCanvasElement, m: ReceiptModel, map: Basemap | null = null, theme: ReceiptTheme = "light"): boolean {
  const probe = document.createElement("canvas");
  probe.width = W;
  probe.height = 1; // only measured, never shown
  const pg = probe.getContext("2d");
  const g = canvas.getContext("2d");
  if (!pg || !g) return false;
  const paperH = draw(pg, m, map, theme);
  const H = paperH + EDGE;
  canvas.width = W;
  canvas.height = H;
  draw(g, m, map, theme);
  g.fillStyle = RECEIPT_COLORS[theme].ground;
  g.fillRect(0, paperH, W, EDGE + 20);
  for (let x = EDGE + 18; x < W - EDGE; x += 36) {
    g.beginPath();
    g.arc(x, paperH, 14, 0, Math.PI * 2);
    g.fill();
  }
  return true;
}

export async function receiptBlob(m: ReceiptModel, map: Basemap | null = null, theme: ReceiptTheme = "light"): Promise<Blob | null> {
  await loadPictureFonts("receipt");
  const canvas = document.createElement("canvas");
  if (!paintReceipt(canvas, m, map, theme)) return null;
  return new Promise((res) => canvas.toBlob((b) => res(b), "image/png"));
}
