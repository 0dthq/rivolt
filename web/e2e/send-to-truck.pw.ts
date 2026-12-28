import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi, VEHICLE_ID } from "./stub";

// "Send to truck" on a planned trip. Every answer is made in the browser: nothing here reaches a server, let alone Rivian.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

type Sent = { send_id: string; stops: { name: string; place_id?: string; lat: number; lon: number }[] };

const day = (index: number, from: string, to: string) => ({
  index,
  plan: DEMO_PLAN,
  depart_at: "2026-10-20T13:00:00Z",
  arrive_at: "2026-10-20T20:00:00Z",
  start: { latitude: 41, longitude: -87, label: from },
  end: { latitude: 41, longitude: -93, label: to },
  departure_soc: 90,
  arrival_soc: 24,
  destination_reached: true,
  soc_below_limit: false,
  ...(index === 1 ? { overnight: { name: to, parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80, capped: true } } : {}),
  costs: DEMO_PLAN.costs,
});

async function planned(page: Page, o: { on?: boolean; canSend?: boolean; answer?: object; days?: boolean } = {}) {
  await stubApi(page);
  const sent: Sent[] = [];
  const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/service/enabled", (r) => r.fulfill(json({ prep: false, tracker: false, send_to_truck: o.on ?? true })));
  await page.route("**/api/send-to-truck/**", (r) => {
    if (r.request().method() !== "POST") return r.fulfill(json({ can_send: o.canSend ?? true, reason: "" }));
    sent.push(r.request().postDataJSON() as Sent);
    return r.fulfill(json(o.answer ?? { result: "sent" }));
  });
  await page.route("**/api/vehicles/owned", (r) => r.fulfill(json({ vehicles: [{ id: "o1", rivian_vehicle_id: VEHICLE_ID, display_name: "Sample R1S", model: "R1S" }] })));
  await page.route("**/api/geocode*", (r) => {
    const q = new URL(r.request().url()).searchParams.get("q") ?? "";
    return r.fulfill(json([{ name: q, admin1: "US", country: "", latitude: q.startsWith("Des") ? 41.59 : 41.26, longitude: -95 }]));
  });
  await page.route("**/api/trips/plan", (r) => r.fulfill(json(DEMO_PLAN)));
  await page.route("**/api/trips/plan-multiday", (r) =>
    r.fulfill(json({ days: [day(1, "Home", "Des Moines"), day(2, "Des Moines", "Omaha")], total: { distance_meters: 900_000, drive_duration_sec: 30_000, charging_duration_sec: 3_000 } })),
  );
  await page.goto("/trips/plan");
  const bar = page.locator("[data-plan-bar]");
  await expect(bar.locator("[data-plan-field][data-heading='From']")).toContainText("Home"); // filled in: the truck is parked there
  await bar.locator("[data-plan-field][data-heading='To']").getByPlaceholder(/To/).fill("Omaha");
  await page.getByRole("button", { name: /Omaha/ }).first().click();
  if (o.days) {
    await bar.getByRole("button", { name: "+ Add an overnight" }).click();
    await bar.getByPlaceholder("Search city or place…").fill("Des Moines");
    await page.getByRole("button", { name: /Des Moines/ }).first().click();
  }
  await page.getByRole("button", { name: o.days ? "Plan 2-day trip" : "Plan trip" }).click();
  // The result is on screen, so a missing button is really missing.
  await expect(page.getByRole("button", { name: /^Save trip/ }).first()).toBeVisible();
  return sent;
}

for (const theme of ["dark", "light"] as const) {
  for (const width of [393, 1440]) {
    test(`look at the trip, send it once, read the answer · ${width} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      const sent = await planned(page);
      const box = page.locator("[data-send-to-truck]");
      const shot = async (n: string) => {
        await box.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SHOTS, `send-to-truck-${n}-${width}-${theme}.png`) });
      };
      await expect(box.getByRole("button", { name: "Send to truck" })).toBeVisible();
      await shot("button");
      await box.getByRole("button", { name: "Send to truck" }).click();
      await expect(box.getByText(/^Send this trip to .+\?$/)).toBeVisible();
      await expect(box.getByText("Omaha")).toBeVisible();
      expect(sent).toHaveLength(0);
      await shot("confirm");
      await box.getByRole("button", { name: "Send", exact: true }).click();
      await expect(box.getByRole("status")).toContainText("Rivian accepted the trip.");
      await shot("accepted");
      expect(sent).toHaveLength(1);
      expect(sent[0].stops.map((s) => s.name)).toEqual(["Home", "Sample Fast Charge, Barstow", "Omaha"]);
      expect(sent[0].stops[1].place_id).toBe("demo-1");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
}

test("each day of a multi-day trip has its own button and sends that day", async ({ page }) => {
  const sent = await planned(page, { days: true, answer: { result: "unknown" } });
  const boxes = page.locator("[data-send-to-truck]");
  await expect(boxes).toHaveCount(2);
  await boxes.first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, "send-to-truck-days.png"), fullPage: true });
  await boxes.first().getByRole("button", { name: "Send to truck" }).click();
  await boxes.first().getByLabel("Include Rivolt's charging stops").uncheck();
  await boxes.first().getByRole("button", { name: "Send", exact: true }).click();
  await expect(boxes.first().getByRole("status")).toContainText("may or may not have arrived");
  await expect(boxes.last().getByRole("status")).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0].stops.map((s) => s.name)).toEqual(["Home", "Des Moines"]);
});

for (const running of [true, false]) {
  test(`a trip on screen goes with its own places while a new plan ${running ? "is running" : "has failed"}`, async ({ page }) => {
    const sent = await planned(page);
    const w = DEMO_PLAN.Routes[0].Waypoints;
    const at = (x: { Latitude: number; Longitude: number }, label: string) => ({ lat: x.Latitude, lon: x.Longitude, label });
    const inputs = { origin: at(w[0], "Old start"), destination: at(w[w.length - 1], "Old end"), extra_stops: [] };
    const when = "2026-10-17T00:00:00Z";
    await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Old trip", inputs, plan: DEMO_PLAN, created_at: when, updated_at: when }] }));
    let asked = 0;
    await page.route("**/api/trips/plan", (r) => {
      asked++;
      return running ? undefined : r.fulfill({ status: 400, json: { error: "no route" } });
    });
    await page.goto("/trips/plan");
    await page.getByRole("tab", { name: /^Saved/ }).click();
    await page.getByRole("button", { name: /Old trip/ }).first().click();
    await page.getByRole("tab", { name: "Planner" }).click();
    const box = page.locator("[data-send-to-truck]");
    await expect(box).toBeVisible();
    await page.getByRole("button", { name: "Clear To" }).click();
    await page.locator("[data-plan-field][data-heading='To']").getByPlaceholder(/To/).fill("Omaha");
    await page.getByRole("button", { name: /Omaha/ }).first().click();
    await page.getByRole("button", { name: /^(Plan trip|Plan again|Re-?plan)/ }).first().click();
    await expect.poll(() => asked).toBeGreaterThan(0);
    await box.getByRole("button", { name: "Send to truck" }).click();
    await expect(box.getByText("Old end")).toBeVisible();
    await box.getByRole("button", { name: "Send", exact: true }).click();
    await expect(box.getByRole("status")).toBeVisible();
    expect(sent.at(-1)?.stops.at(-1)).toEqual({ name: "Old end", lat: w[w.length - 1].Latitude, lon: w[w.length - 1].Longitude });
  });
}

for (const [name, o] of [["the flag is off", { on: false }], ["the account may not send", { canSend: false }]] as const) {
  test(`no button when ${name}`, async ({ page }) => {
    await planned(page, o);
    await expect(page.locator("[data-send-to-truck]")).toHaveCount(0);
  });
}
