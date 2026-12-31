import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi, VEHICLE_ID, vehicleState } from "./stub";

// The Now hero shows the vehicle's Rivian image: three-quarter when parked (a charge shows the charging card instead), the design
// that matches the theme. Without images, or when one fails to load, the card has no picture, no drawing and no gap. Image URLs here are made up and served by the test.
const names = ["front", "in-use", "overhead", "rear", "side-charging", "side-rear", "side", "three-quarter"];
const images = names.flatMap((placement) =>
  ["dark", "light"].map((design) => ({ vehicle_id: VEHICLE_ID, url: `https://img.example/${placement}-${design}.png`, placement, design, size: "large", resolution: "xxhdpi" })),
);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function open(page: Page, o: { scenario?: "parked" | "charging"; theme?: "dark" | "light"; withImages?: boolean; model?: string }) {
  // A paused charge (no power).
  const paused = o.scenario === "charging" ? { nowEndpoint: true, chargeCase: { elapsedMin: 60, soc: () => 50, kw: () => 0 } } : {};
  await stubApi(page, { scenario: o.scenario ?? "parked", noFix: true, ...paused });
  await page.route("**/img.example/**", (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await page.route("**/api/vehicles", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([{ id: VEHICLE_ID, vin: "SAMPLE0000000001", name: "Sample R1S", model: o.model ?? "R1S", pack_kwh: 135, images: o.withImages === false ? [] : images }]) }),
  );
  await page.addInitScript((t) => localStorage.setItem("rivolt.theme", t), o.theme ?? "dark");
  await page.goto("/");
}

test("@webkit parked: the three-quarter image in the dark design, beside the gauge", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await open(page, {});
  const car = page.getByTestId("now-car");
  await expect(car).toHaveAttribute("src", "https://img.example/three-quarter-dark.png");
});

test("light theme picks the light design", async ({ page }) => {
  await open(page, { theme: "light" });
  await expect(page.getByTestId("now-car")).toHaveAttribute("src", "https://img.example/three-quarter-light.png");
});

test("charging with no power reading shows the charging card, not the picture", async ({ page }) => {
  await open(page, { scenario: "charging" });
  await expect(page.getByTestId("now-pill")).toHaveText("Starting to charge…");
  await expect(page.getByTestId("now-charge-power")).toHaveCount(0);
  const hero = page.locator("[data-now-v2]");
  await expect(hero).not.toContainText("Charging to");
  await expect(hero).not.toContainText("when done");
  await expect(hero).not.toContainText("mi/h");
  await expect(page.getByTestId("now-car")).toHaveCount(0);
});

// The card without a picture: nothing stands in for it, the state's lines follow each other at the card's usual spacing, and the rest is there.
async function expectNoPicture(page: Page) {
  const hero = page.locator("[data-now-v2]");
  await expect(page.getByTestId("now-live-link")).toBeVisible();
  await expect(hero).toContainText("range");
  await expect(page.getByTestId("now-month")).toBeVisible();
  await expect(page.getByTestId("now-car")).toHaveCount(0);
  await expect(hero.locator("img")).toHaveCount(0);
  await expect(hero.getByRole("img", { name: /Rivian/ })).toHaveCount(0);
  // No empty box where the picture was: every block of the lower half has a height.
  const heights = await hero.locator("div.space-y-4").first().evaluate((e) => [...e.children].map((c) => c.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(0);
  expect(Math.min(...heights)).toBeGreaterThan(0);
}

test("@webkit no images: no picture, no drawing, no gap, everything else there", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await open(page, { withImages: false });
  await expectNoPicture(page);
});

test("an image that 404s is dropped from Now and from Live; a good one shows on both", async ({ page }) => {
  const FULL = { ...JSON.parse(fs.readFileSync(path.join(process.cwd(), "..", "ios", "RivoltTests", "Fixtures", "state_full.json"), "utf8")), ...vehicleState("parked"), latitude: 0, longitude: 0 };
  await open(page, {});
  await page.route(`**/api/state/${VEHICLE_ID}`, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FULL) }));
  await page.goto("/live");
  await expect(page.getByRole("img", { name: "Sample R1S" })).toHaveCount(1);
  await page.route("**/img.example/**", (r) => r.fulfill({ status: 404, body: "" }));
  await page.reload();
  await expect(page.getByRole("img", { name: "Sample R1S" })).toHaveCount(0);
  await page.goto("/");
  await expectNoPicture(page);
});

test("the Live pill has its own row: the image starts at least 8 px below it", async ({ page }) => {
  for (const [w, theme] of [[393, "dark"], [393, "light"], [1280, "dark"]] as const) {
    await page.setViewportSize({ width: w, height: 900 });
    await open(page, { theme });
    const pill = (await page.getByTestId("now-live-link").boundingBox())!;
    const car = (await page.getByTestId("now-car").boundingBox())!;
    expect(car.y).toBeGreaterThanOrEqual(pill.y + pill.height + 8);
  }
});

test("desktop: the hero takes the full content width and the Live button is compact", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await open(page, {});
  const hero = page.locator("[data-now-v2]");
  const main = page.getByTestId("now-month");
  const [h, m] = [await hero.boundingBox(), await main.boundingBox()];
  expect(Math.abs(h!.width - m!.width)).toBeLessThan(4);
  const live = await page.getByTestId("now-live-link").boundingBox();
  expect(live!.height).toBeLessThanOrEqual(34);
});

test("touch: the Live button keeps its 44 px target", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await open(page, {});
  const live = await page.getByTestId("now-live-link").boundingBox();
  expect(live!.height).toBeGreaterThanOrEqual(44);
  await ctx.close();
});
