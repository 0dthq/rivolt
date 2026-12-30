import { expect, test, type Page } from "@playwright/test";
import { allTime, DEMO_PLAN, stubApi } from "./stub";
import { quiet, stillPicture } from "./settle";

// A browser drops a background page's WebGL context (phones do). Every map must come back by itself with what was on it: the picture after the
// context returns is the one before it, also when the app theme changed in between. The demo's own made-up data. A road trip's map is the same
// component as "all drives"; the Live page's is live-context-lost.pw.ts.
const open = async (page: Page, path: string) => {
  await allTime(page);
  await stubApi(page, { signedIn: false, demo: true, nowEndpoint: true, scenario: "parked", designPreview: ["plan_v2", "now_slot"] });
  await page.goto(path);
};
const follow = (from: string, href: string) => async (page: Page) => {
  await open(page, from);
  await page.locator(`a[href^="${href}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(href));
};
const asMap = (path: string) => async (page: Page) => {
  await open(page, path);
  await page.getByRole("button", { name: "Map", exact: true }).click();
};
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const MAPS: [string, (page: Page) => Promise<void>][] = [
  ["Now, parked", (p) => open(p, "/demo")],
  ["all drives", asMap("/demo/drives")],
  ["one drive", follow("/demo/activity", "/demo/drives/")],
  ["all charges", asMap("/demo/charges")],
  ["one charge", follow("/demo/activity", "/demo/charges/")],
  ["the planner", async (p) => {
    await stubApi(p, { designPreview: ["plan_v2"] });
    const inputs = { origin: pt("Los Angeles", 34.05, -118.24), destination: pt("Las Vegas", 36.17, -115.14), extra_stops: [], overnight_flags: [] };
    await p.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Weekend trip", inputs, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }] }));
    await p.route("**/api/trips/plan", (r) => r.fulfill({ json: DEMO_PLAN }));
    await p.goto("/trips/plan");
    await p.getByRole("tab", { name: "Saved" }).click();
    await p.getByRole("button", { name: /Weekend trip/ }).click();
    await expect(p.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true");
    await p.getByRole("button", { name: "Plan trip" }).click();
  }],
];

// The share of pixels that differ between two pictures of one size; 1 when the sizes differ.
const differ = (page: Page, a: Buffer, b: Buffer) => page.evaluate(async ([x, y]) => {
  const read = async (s: string) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
    const c = new OffscreenCanvas(img.width, img.height).getContext("2d")!;
    c.drawImage(img, 0, 0);
    return c.getImageData(0, 0, img.width, img.height);
  };
  const [p, q] = [await read(x), await read(y)];
  if (p.width !== q.width || p.height !== q.height) return 1;
  let n = 0;
  for (let i = 0; i < p.data.length; i += 4) if (Math.abs(p.data[i] - q.data[i]) + Math.abs(p.data[i + 1] - q.data[i + 1]) + Math.abs(p.data[i + 2] - q.data[i + 2]) > 40) n++;
  return n / (p.data.length / 4);
}, [a.toString("base64"), b.toString("base64")]);

for (const [name, go] of MAPS) {
  for (const flip of [false, true]) {
    test(`${name}: the map comes back after a lost WebGL context${flip ? ", theme changed meanwhile" : ""}`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.emulateMedia({ colorScheme: "dark" });
      await go(page);
      const map = page.locator(".maplibregl-map").first();
      await expect(map.locator("canvas").first()).toBeVisible();
      const shot = async (label: string) => {
        await page.mouse.move(0, 0); // a marker under the pointer is drawn hovered
        const picture = await stillPicture(page, map);
        if (process.env.SHOTS_DIR) await map.screenshot({ path: `${process.env.SHOTS_DIR}/${name.replace(/\W+/g, "-")}-${flip ? "flip" : "same"}-${label}.png` });
        return picture;
      };
      let want = await shot("before");
      if (flip) {
        await page.emulateMedia({ colorScheme: "light" });
        want = await shot("light");
        await page.emulateMedia({ colorScheme: "dark" });
        await shot("dark-again");
      }
      await map.locator("canvas").first().evaluate((c: HTMLCanvasElement) => {
        const ext = (c.getContext("webgl2") ?? c.getContext("webgl"))!.getExtension("WEBGL_lose_context")!;
        (window as unknown as { lost: unknown }).lost = ext;
        ext.loseContext();
      });
      await expect.poll(() => map.locator("canvas").first().evaluate((c: HTMLCanvasElement) => (c.getContext("webgl2") ?? c.getContext("webgl"))!.isContextLost())).toBe(true);
      await quiet(page);
      if (flip) await page.emulateMedia({ colorScheme: "light" });
      await quiet(page);
      await page.evaluate(() => (window as unknown as { lost: { restoreContext: () => void } }).lost.restoreContext());
      const got = await shot("after");
      expect(await differ(page, want, got)).toBeLessThan(0.002); // a missing pill or dot is a few thousandths
      expect(errors).toEqual([]);
    });
  }
}
