// Shareable summary cards (month, trip, milestone). The model is the privacy guarantee: it carries only display
// text (no place, id, coordinate or VIN field, so none can reach the painter), and it is painted in the browser
// from figures the page already has. Nothing is uploaded, posted or tracked. Cost is opt-in on every card.

import { RECEIPT_COLORS } from "./receiptTheme";
import { estimatedShare, monthLabel, type LedgerMonth } from "./ledger";
import { loadPictureFonts, SANS } from "./pictureFonts";
import { buildStatementCardModel } from "./statementCard";
import { shareFooterLine } from "./appLink";
import { getConfig } from "./config";
import { decodePolyline } from "./polyline";
import type { MilestoneItem } from "./api";
import type { DistanceUnit } from "./preferences";
import type { Basemap } from "../map/shareBasemap";

export type ShareKind = "month" | "milestone" | "year";
export type ShareStat = { label: string; value: string };
export type ShareCardModel = {
  kind: ShareKind;
  eyebrow: string;
  title: string;
  subtitle: string;
  stats: ShareStat[];
  notes: string[];
  sample: boolean;
};

export const SHARE_FOOTER = ["Made with Rivolt · rivolt.dev", "Not affiliated with Rivian."] as const;

// The footer as drawn: the first line gains "· iPhone app on the App Store" once the app is listed on the App Store (never TestFlight).
export const shareFooter = (): readonly string[] => [shareFooterLine(getConfig().features.iosAppUrl), SHARE_FOOTER[1]];
const SAMPLE_LINE = "Sample truck · generated data";

const n0 = (x: number) => Math.round(x).toLocaleString();
// The card says the distance, speed and efficiency in the user's unit, like the pages do (the figures arrive in miles).
const KM = 1.609344;
const kOf = (unit: DistanceUnit) => (unit === "km" ? KM : 1);
// offpeakSharePct: the share of home charging (by energy) that ran in off-peak hours, only when the user turns that line on. A
// percentage alone: no rate, no dollars, no window times.
export function buildMonthShareModel(m: LedgerMonth, o: { includeCost: boolean; sample: boolean; partialFrom?: string | null; offpeakSharePct?: number | null; unit?: DistanceUnit }): ShareCardModel {
  const unit = o.unit ?? "mi";
  const k = kOf(unit);
  const miles = m.driving.miles * k;
  const kwhUsed = m.driving.kwh_used_known;
  const stats: ShareStat[] = [
    { label: "Driven", value: `${n0(miles)} ${unit}` },
    { label: "Energy added", value: `${m.energy.includes_estimated ? "~" : ""}${n0(m.energy.kwh_added)} kWh` },
  ];
  if (kwhUsed > 0 && m.driving.miles_with_energy > 0) stats.push({ label: "Efficiency", value: `${((m.driving.miles_with_energy * k) / kwhUsed).toFixed(2)} ${unit}/kWh` });
  const notes: string[] = [];
  let title = `${n0(miles)} ${unit}`;
  let subtitle = `${m.driving.drives} ${m.driving.drives === 1 ? "drive" : "drives"} · ${m.energy.sessions} ${m.energy.sessions === 1 ? "charge" : "charges"}`;
  if (o.includeCost) {
    // The statement card's figures, behind the toggle.
    const s = buildStatementCardModel(m, { partialFrom: o.partialFrom ?? null, sample: o.sample, unit });
    title = s.total;
    subtitle = s.subtitle;
    stats.length = 0;
    for (const b of s.buckets) stats.push({ label: b.label, value: b.display });
    const est = estimatedShare(m);
    if (est > 0) notes.push(`Includes ${Math.round(est * 100)}% estimated from network rates`);
    if (s.notIncluded) notes.push(s.notIncluded);
  }
  if (o.offpeakSharePct != null && Number.isFinite(o.offpeakSharePct)) {
    stats.push({ label: "Home charging off-peak", value: `${Math.round(Math.min(100, Math.max(0, o.offpeakSharePct)))}%` });
  }
  return { kind: "month", eyebrow: `${monthLabel(m.period)}${m.is_current_month ? " so far" : ""}`, title, subtitle, stats, notes, sample: o.sample };
}

const hasMoney = (s: string) => /[$€£]\s?\d|\d\s?(USD|EUR|GBP|CAD)\b/i.test(s);

export function buildMilestoneShareModel(m: MilestoneItem, o: { sample: boolean }): ShareCardModel {
  const when = new Date(m.achieved_at);
  const month = Number.isFinite(when.getTime()) ? when.toLocaleDateString(undefined, { month: "long", year: "numeric" }) : "";
  // The server's words as given, but never a dollar figure: cost is opt-in on every card.
  const body = hasMoney(m.body) ? "" : m.body;
  return { kind: "milestone", eyebrow: "Milestone", title: m.title, subtitle: [body, month].filter(Boolean).join(" · "), stats: [], notes: [], sample: o.sample };
}

// A generic name: the kind and the month, never a drive, vehicle or place.
export function shareFileName(kind: ShareKind, iso: string): string {
  const d = new Date(iso);
  const ym = Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` : "card";
  return `rivolt-${kind}-${ym}.png`;
}

const W = 1080;
const H = 1080;

function fit(g: CanvasRenderingContext2D, text: string, start: number, min: number, weight = 700): number {
  let size = start;
  g.font = `${weight} ${size}px ${SANS}`;
  while (size > min && g.measureText(text).width > W - 160) {
    size -= 8;
    g.font = `${weight} ${size}px ${SANS}`;
  }
  return size;
}

// Wraps text to the column; returns the y after the last line.
function wrap(g: CanvasRenderingContext2D, text: string, x: number, y: number, lineH: number, maxLines: number): number {
  const words = text.split(/\s+/);
  let line = "";
  let lines = 0;
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (g.measureText(test).width > W - 160 && line) {
      g.fillText(line, x, y);
      y += lineH;
      lines++;
      line = w;
      if (lines >= maxLines) return y;
    } else line = test;
  }
  if (line) {
    g.fillText(line, x, y);
    y += lineH;
  }
  return y;
}

// The server's segments decoded, each kept apart so the cut-off stretches are never joined by a line.
export function routePaths(segments: string[]): [number, number][][] {
  return segments.map((s) => decodePolyline(s, 6)).filter((p) => p.length >= 2);
}

// Draws the paths fitted into the box (equirectangular, so a mile north is as long as a mile east), as a bare line.
export function drawRoute(g: CanvasRenderingContext2D, paths: [number, number][][], x: number, y: number, w: number, h: number, color = "#e5e5e5") {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const p of paths) {
    for (const [lat, lon] of p) {
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
      minLon = Math.min(minLon, lon);
      maxLon = Math.max(maxLon, lon);
    }
  }
  const kx = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const spanX = Math.max((maxLon - minLon) * kx, 1e-6);
  const spanY = Math.max(maxLat - minLat, 1e-6);
  const k = Math.min(w / spanX, h / spanY);
  const ox = x + (w - spanX * k) / 2;
  const oy = y + (h - spanY * k) / 2;
  g.save(); // the caller draws dashed lines after this: round caps must not reach them
  g.strokeStyle = color;
  g.lineWidth = 7;
  g.lineJoin = "round";
  g.lineCap = "round";
  for (const p of paths) {
    g.beginPath();
    p.forEach(([lat, lon], i) => {
      const px = ox + (lon - minLon) * kx * k;
      const py = oy + (maxLat - lat) * k;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    });
    g.stroke();
  }
  g.restore();
}

// The basemap picture, its route already in it, in its rounded box with the credit in the corner.
export function drawBasemap(g: CanvasRenderingContext2D, b: Basemap, x: number, y: number, w: number, h: number) {
  g.save();
  g.beginPath();
  g.roundRect(x, y, w, h, 24);
  g.clip();
  g.drawImage(b.image, x, y, w, h);
  g.font = `400 22px ${SANS}`;
  g.textAlign = "right";
  g.textBaseline = "alphabetic";
  g.fillStyle = RECEIPT_COLORS[b.paper].creditGround;
  const credit = "© OpenStreetMap";
  const cw = g.measureText(credit).width;
  g.fillRect(x + w - cw - 24, y + h - 36, cw + 24, 36);
  g.fillStyle = RECEIPT_COLORS[b.paper].creditInk;
  g.fillText(credit, x + w - 12, y + h - 11);
  g.restore();
  g.textAlign = "left";
}

// Paints the model to a canvas, fixed 1080x1080 so it posts anywhere. Load the fonts (pictureFonts.ts) before painting.
export function paintShareCard(canvas: HTMLCanvasElement, c: ShareCardModel): boolean {
  const g = canvas.getContext("2d");
  if (!g) return false;
  canvas.width = W;
  canvas.height = H;
  g.fillStyle = "#0a0a0a";
  g.fillRect(0, 0, W, H);
  g.textBaseline = "alphabetic";
  g.textAlign = "left";
  g.fillStyle = "#a3a3a3";
  g.font = `500 44px ${SANS}`;
  g.fillText(c.eyebrow, 80, 140);
  g.fillStyle = "#fafafa";
  fit(g, c.title, c.kind === "milestone" ? 120 : 190, 64);
  let y = 330;
  if (c.kind === "milestone") y = wrap(g, c.title, 80, 300, 130, 2) - 40;
  else g.fillText(c.title, 80, y);
  g.fillStyle = "#a3a3a3";
  g.font = `400 44px ${SANS}`;
  y = wrap(g, c.subtitle, 80, y + 80, 56, 3) + 30;
  const rows = c.stats.slice(0, 6);
  const step = c.kind === "year" ? 66 : 78;
  // A year card has six longer rows: a little smaller so the value never meets its label.
  g.font = `500 ${c.kind === "year" ? 40 : 44}px ${SANS}`;
  for (const s of rows) {
    g.fillStyle = "#a3a3a3";
    g.textAlign = "left";
    g.fillText(s.label, 80, y);
    g.fillStyle = "#e5e5e5";
    g.textAlign = "right";
    g.fillText(s.value, W - 80, y);
    y += step;
  }
  g.textAlign = "left";
  g.font = `400 32px ${SANS}`;
  g.fillStyle = "#fbbf24";
  for (const note of c.notes) {
    g.fillText(note, 80, y);
    y += 44;
  }
  g.fillStyle = "#737373";
  g.font = `400 32px ${SANS}`;
  const footer = shareFooter();
  let fy = H - 70 - (footer.length - 1) * 44;
  if (c.sample) {
    g.fillText(SAMPLE_LINE, 80, fy - 52);
  }
  for (const line of footer) {
    g.fillText(line, 80, fy);
    fy += 44;
  }
  return true;
}

export async function shareCardBlob(c: ShareCardModel): Promise<Blob | null> {
  await loadPictureFonts("card");
  const canvas = document.createElement("canvas");
  if (!paintShareCard(canvas, c)) return null;
  return new Promise((res) => canvas.toBlob((b) => res(b), "image/png"));
}
