import { afterEach, describe, expect, it } from "vitest";
import { RECEIPT_COLORS, rememberedReceiptTheme, rememberReceiptTheme } from "./receiptTheme";

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

describe("receipt colors", () => {
  afterEach(() => window.localStorage.clear());
  for (const [theme, c] of Object.entries(RECEIPT_COLORS)) {
    it(`${theme}: text reads at 4.5:1 and the route at 3:1`, () => {
      for (const [ink, ground] of [[c.ink, c.paper], [c.muted, c.paper], [c.creditInk, c.creditGround]]) expect(contrast(ink, ground), `${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      for (const line of [c.wayOut, c.wayBack]) for (const ground of [c.paper, c.mapLand]) expect(contrast(line, ground), `${line} on ${ground}`).toBeGreaterThanOrEqual(3);
    });
  }
  it("light until dark is chosen, then dark on this device", () => {
    expect(rememberedReceiptTheme()).toBe("light");
    rememberReceiptTheme("dark");
    expect(rememberedReceiptTheme()).toBe("dark");
  });
});
