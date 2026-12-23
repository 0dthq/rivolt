import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

// Text on a solid 600-800 fill must reach WCAG AA (4.5:1) in both themes. The light theme swaps the pale shades of each hue for dark
// ones, which is right on a tinted panel and wrong on a solid button: text-emerald-50 on bg-emerald-700 came out at 2.83:1.
// Reads every class string in src that sets both a solid fill and a text colour, and measures each one in the built app's CSS.
const SRC = path.join(process.cwd(), "src");
const FILL = /^bg-[a-z]+-(600|700|800)$/;
const GREY = /^bg-(neutral|gray|zinc|slate|stone)-/;
const TEXT = /^text-(white|black|[a-z]+-\d{2,3})$/;
// Below 4.5:1 in both themes since before this check: "Re-link Rivian in Settings" (3.2) and "Subscribe" on a paused account (4.1).
const KNOWN_LOW = ["bg-amber-600 text-white", "bg-sky-600 text-white"];

function solidClassStrings(): { cls: string; at: string }[] {
  const seen = new Map<string, string>();
  for (const f of fs.readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f)) continue;
    const text = fs.readFileSync(path.join(SRC, f), "utf8");
    // Quoted strings, and template strings without their ${...} parts (each branch in there is a quoted string of its own).
    const strings = [...text.matchAll(/"([^"\n]*)"/g), ...text.matchAll(/`([^`]*)`/g)];
    for (const m of strings) {
      const words = m[1].replace(/\$\{[^}]*\}/g, " ").split(/\s+/);
      const fill = words.find((w) => FILL.test(w) && !GREY.test(w));
      const ink = words.find((w) => TEXT.test(w));
      if (fill && ink && !seen.has(`${fill} ${ink}`)) seen.set(`${fill} ${ink}`, `${f}:${text.slice(0, m.index).split("\n").length}`);
    }
  }
  return [...seen].map(([cls, at]) => ({ cls, at }));
}

test("text on solid buttons is readable in both themes", async ({ page }) => {
  const pairs = solidClassStrings();
  // The scan still finds the buttons it is here for.
  expect(pairs.map((p) => p.cls)).toEqual(expect.arrayContaining(["bg-emerald-700 text-emerald-50", "bg-emerald-600 text-white"]));
  await stubApi(page, { scenario: "parked" });
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Now" })).toBeVisible();

  const low: string[] = [];
  for (const theme of ["dark", "light"] as const) {
    const ratios = await page.evaluate(
      ({ theme, classes }) => {
        document.documentElement.setAttribute("data-theme", theme);
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        const luminance = (colour: string) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = colour;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => {
            const c = v / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        return classes.map((cls) => {
          const el = document.createElement("button");
          el.className = cls;
          el.textContent = "Save";
          document.body.append(el);
          const { color, backgroundColor } = getComputedStyle(el);
          const [hi, lo] = [luminance(color), luminance(backgroundColor)].sort((a, b) => b - a);
          el.remove();
          return (hi + 0.05) / (lo + 0.05);
        });
      },
      { theme, classes: pairs.map((p) => p.cls) },
    );
    ratios.forEach((r, i) => {
      if (process.env.E2E_SHOW_RATIOS) console.log(theme, r.toFixed(2), pairs[i].cls, pairs[i].at);
      if (r < 4.5 && !KNOWN_LOW.includes(pairs[i].cls)) low.push(`${theme} ${r.toFixed(2)}:1 ${pairs[i].cls} (${pairs[i].at})`);
    });
  }
  expect(low, low.join("\n")).toEqual([]);
});
