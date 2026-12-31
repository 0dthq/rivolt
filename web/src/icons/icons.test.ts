import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as icons from "./index";
import { RING } from "../plan/chargeRing";

const files = readdirSync("src/icons/set").filter((f) => f.endsWith(".svg")).map((f) => f.slice(0, -4));
const exportName = (file: string) => file.replace(/-on$/, "Selected") + "Icon";

// The only files that draw their own <svg>: brand marks, pictures, graphs, the gauges and route drawings. None of them is an icon.
const DRAWINGS = [
  "components/Logo.tsx", // the brand mark
  "components/ProviderButton.tsx", // Apple's logo
  "components/LiveTruck.tsx", // what is open, outlined over the truck picture, and the sign at its charge port
  "components/charts.tsx", "components/SocTrendChart.tsx", "components/DriveGraph.tsx", "components/DriveTimeline.tsx", "components/NowChargeGraph.tsx",
  "components/ParkedGraph.tsx", "components/PackHealthCard.tsx", "components/BatteryCapacityCard.tsx", "components/DrainCard.tsx", "components/IdleAwakeTile.tsx",
  "plan/ElevationChart.tsx", // graphs
  "components/ArcGauge.tsx", // the gauge
  "components/LiveGauges.tsx", // the compass
  "plan/chargeRing.ts", "plan/RingMark.tsx", // the charge ring, a gauge on the map (its bolt is the set's)
  "components/RouteThumb.tsx", "pages/SharedTripPage.tsx", "pages/landing/HeroTrip.tsx", // route drawings
  "pages/LandingPage.tsx", // the road illustration
];
// Tests, this folder and the admin pages are not looked at.
const notScanned = (path: string) => /\.test\.tsx?$|^(test|icons|contract|lib\/__fixtures__)\/|(^|\/)(admin\/|Admin)|^lib\/admin/.test(path);
// "×" is also the sign for "times" in sentences: only one that stands alone (a button's whole text, or a string of its own) is an icon.
// An arrow inside a sentence ("Home → Cabin") is text; one that opens or closes a label is an icon, and so is a leading "+".
const GLYPHS = /[◀▶‹›▲▼↑↓○✕✓⚠☾★☆✦⤢↗⇅▾▸]|📅|🕐|🏠|📲|⚡|(^|[>"'`])\s*×\s*($|[<"'`])|(^\s*|[>"'`]\s*)←|→\s*($|[<"'`])|>\s*\+ \p{L}|^\s*\+ \p{L}/u;

function sources(dir = "src"): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}
// Signs that are text, not icons: the Markdown reader's table of HTML entities, and the arrow between an arrival and a departure time.
const TEXT = [/^lib\/miniMarkdown\.tsx: const ENTITIES/, /^plan\/StopCard\.tsx: \{arrive && leave && /];
// Comments may show a glyph to explain what is drawn.
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

describe("the icon set", () => {
  it("has one export for each file and one file for each export", () => {
    const made = Object.keys(icons).filter((k) => k.endsWith("Icon") && k !== "Icon");
    expect(made.sort()).toEqual(files.map(exportName).sort());
    for (const f of files) expect((icons as unknown as Record<string, string>)[exportName(f)]).toBe(readFileSync(`src/icons/set/${f}.svg`, "utf8"));
  });

  it("is the only place icons come from", () => {
    const found = sources().flatMap((file) => {
      const path = file.slice("src/".length);
      if (notScanned(path)) return [];
      const text = code(readFileSync(file, "utf8"));
      return [
        ...(!DRAWINGS.includes(path) && text.includes("<svg") ? [`${path}: <svg`] : []),
        ...text.split("\n").filter((line) => GLYPHS.test(line)).map((line) => `${path}: ${line.trim()}`),
      ];
    });
    expect(found.filter((f) => !TEXT.some((t) => t.test(f)))).toEqual([]);
  });

  // The set is on a 24-unit grid and each path says fill="currentColor": both matter where the markup is put into a page or a drawing.
  it("puts no space around the markup, and leaves a drawing's shapes to the drawing's colour", () => {
    for (const f of files) {
      const file = readFileSync(`src/icons/set/${f}.svg`, "utf8");
      expect(file).toContain('viewBox="0 0 24 24"');
      expect(icons.iconSvg(file, 12), f).toMatch(/^<svg [\s\S]*<\/svg>$/);
      expect(icons.iconShapes(file), f).not.toContain("fill=");
    }
  });

  it("draws the charge ring's bolt 16 units wide in its 30", () => {
    const scale = Number(/scale\(([\d.]+)\)/.exec(RING.boltAt)![1]);
    expect(scale * 24).toBeCloseTo(16, 1);
  });

  it("has the meanings the iPhone app names", () => {
    const swift = readFileSync("../ios/Rivolt/Theme/AppIcon.swift", "utf8");
    const from = swift.indexOf("enum AppIcon: String, CaseIterable");
    expect(from).toBeGreaterThanOrEqual(0);
    const names: string[] = [];
    // The cases of the enum, up to its first member that is not one.
    for (const line of swift.slice(from).split("\n").slice(1)) {
      const l = line.replace(/\/\/.*$/, "").trim();
      if (/^(\}|((private|public|static)\s+)*(var|func|let|init)\b)/.test(l)) break;
      if (!l.startsWith("case ")) continue;
      for (const c of l.slice(5).split(",")) {
        const m = /^\s*`?(\w+)`?(?:\s*=\s*"([^"]+)")?/.exec(c);
        if (m) names.push(m[2] ?? m[1]);
      }
    }
    expect(names.sort()).toEqual(files.filter((f) => !f.endsWith("-on")).sort());
  });

  // The web's tests run whenever a file of the set changes, so a catalog left behind is caught here.
  it("is what the iPhone app's symbols are drawn from", () => {
    const shapes = (svg: string) => [...svg.matchAll(/<path\b[^>]*?\sd="([^"]*)"/g)].map((m) => m[1]);
    const catalog = "../ios/Rivolt/Icons.xcassets/Icons";
    expect(readdirSync(catalog).filter((f) => f.endsWith(".symbolset")).map((f) => f.slice(0, -10)).sort()).toEqual([...files].sort());
    for (const f of files) {
      const built = shapes(readFileSync(`${catalog}/${f}.symbolset/${f}.svg`, "utf8"));
      const drawn = shapes(readFileSync(`src/icons/set/${f}.svg`, "utf8"));
      // once for each image scale (small, medium, large): iOS draws nothing at a scale the symbol does not carry
      expect(built, `${f}: run python3 ios/design/generate_icons.py`).toEqual([...drawn, ...drawn, ...drawn]);
    }
  });
});
