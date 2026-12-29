import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPictureFonts, MONO, SANS } from "./pictureFonts";
import receiptSource from "./receiptCard.ts?raw";
import shareSource from "./shareCard.ts?raw";

const css = readFileSync("src/index.css", "utf8");
const withFonts = (load: (f: string) => Promise<unknown>) => Object.defineProperty(document, "fonts", { configurable: true, value: { load } });
afterEach(() => {
  Reflect.deleteProperty(document, "fonts");
  vi.useRealTimers();
});

describe("loadPictureFonts", () => {
  // The card's title is drawn at fit()'s default weight, 700; the map credit on a receipt is the card's, 400.
  it.each([["card", shareSource, ["700 32px 'Geist UI'"]], ["receipt", receiptSource, ["400 32px 'Geist UI'"]]] as const)("asks for exactly the weights a %s draws", async (picture, source, more) => {
    const asked: string[] = [];
    withFonts(async (f) => asked.push(f));
    await loadPictureFonts(picture);
    const drawn = [...source.matchAll(/`(\d{3}) [^`]*px \$\{(SANS|MONO)\}`/g)].map((m) => `${m[1]} 32px 'Geist ${m[2] === "MONO" ? "Mono " : ""}UI'`);
    expect(drawn.length).toBeGreaterThan(5);
    expect(asked.sort()).toEqual([...new Set([...drawn, ...more])].sort());
  });
  it("names the families the stylesheet declares, and the system's after them", () => {
    for (const [f, name] of [[SANS, "Geist UI"], [MONO, "Geist Mono UI"]]) {
      expect(f.startsWith(`'${name}', `)).toBe(true);
      expect(css).toContain(`font-family: '${name}';`);
    }
  });
  it("settles when a font can't be loaded, never answers, or the browser has no font loading", async () => {
    await expect(loadPictureFonts("receipt")).resolves.toBeUndefined();
    withFonts(() => Promise.reject(new Error("offline")));
    await expect(loadPictureFonts("receipt")).resolves.toBeUndefined();
    vi.useFakeTimers();
    withFonts(() => new Promise(() => {}));
    const p = loadPictureFonts("receipt");
    await vi.advanceTimersByTimeAsync(5000);
    await expect(p).resolves.toBeUndefined();
    // Not waited for a second time.
    await expect(loadPictureFonts("receipt")).resolves.toBeUndefined();
  });
});
