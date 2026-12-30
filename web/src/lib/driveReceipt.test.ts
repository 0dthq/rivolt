import { describe, expect, it } from "vitest";
import type { Drive } from "./api";
import { buildDriveReceiptModel, driveReceiptFile, driveReceiptSays } from "./driveReceipt";
import { FULL_CARD, PRIVATE_CARD } from "./shareParts";
import { receiptText } from "./tripReceipt";

const drive = {
  ID: "drv-secret", VehicleID: "veh-secret", StartedAt: "2026-10-19T14:32:00Z", EndedAt: "2026-10-19T15:47:00Z",
  DistanceMi: 51.2, EnergyUsedKWh: 17, StartSoCPct: 80, EndSoCPct: 62, StartLat: 30.12, StartLon: -97.56, EndLat: 30.5, EndLon: -97.9,
  estimated_cost: 2.4, estimated_currency: "USD",
} as unknown as Drive;
const build = (parts = PRIVATE_CARD, d = drive, unit: "mi" | "km" = "mi") => buildDriveReceiptModel(d, { model: "R1T", unit, parts, segments: ["abc"], sample: false });

describe("the receipt of one drive", () => {
  it("is private unless asked: no map, no cost, no place, time of day, id or coordinate", () => {
    const m = build();
    expect(m.map).toBeNull();
    expect(m.cost).toBeNull();
    const words = receiptText(m);
    expect(words).not.toMatch(/drv-secret|veh-secret|30\.12|97\.56|\$|Route map/);
    expect(words).not.toMatch(/\d{1,2}:\d{2}/);
    expect(m.big).toEqual(["51 mi", "1 h 15 min"]);
    expect(m.totals).toEqual([{ label: "Efficiency", value: "3.01 mi/kWh" }, { label: "Battery", value: "80% → 62%" }]);
    expect(driveReceiptSays(m)).toBe("Shows the day, distance, driving time, efficiency and charge levels. No places are named. No map.");
  });
  it("names the two areas only with Places on, and says the time only in Full details", () => {
    const places = { start: "Pasadena area", end: "Azusa area" };
    const at = (parts = PRIVATE_CARD, full = false, p = places) => buildDriveReceiptModel(drive, { model: "R1T", unit: "mi", parts, segments: ["abc"], places: p, full, sample: false });
    expect(receiptText(at())).not.toMatch(/Pasadena|Azusa|\d{1,2}:\d{2}/);
    const m = at({ ...PRIVATE_CARD, places: true });
    expect(m.title).toBe("Pasadena area → Azusa area");
    expect(m.sub).not.toMatch(/\d{1,2}:\d{2}/);
    expect(driveReceiptSays(m)).toContain("start and destination areas");
    expect(driveReceiptSays(at({ ...PRIVATE_CARD, places: true, map: true }))).toContain(" The map leaves out");
    expect(driveReceiptSays(at({ ...PRIVATE_CARD, places: true, map: true }), true)).toContain("The map names states or larger cities. It leaves out");
    const all = at(FULL_CARD, true);
    expect(all.sub).toMatch(/\d{1,2}:\d{2}.* – .*\d{1,2}:\d{2}/);
    expect(driveReceiptSays(all)).toContain("start and end time");
    expect(at(FULL_CARD, true, { start: "Azusa area", end: "Azusa area" }).title).toBe("Azusa area");
    expect(at(FULL_CARD, true, { start: "Azusa area", end: "" }).title).not.toContain("Azusa");
  });
  it("adds the server's trimmed route and the cost when they are switched on, and names no place it wasn't given", () => {
    const m = build(FULL_CARD);
    expect(m.map).toEqual(["abc"]);
    expect(m.cost).toEqual({ label: "Charging cost (estimate)", value: "$2.40" });
    expect(m.mapNames).toBeFalsy();
    expect(driveReceiptSays(m)).toContain("The map leaves out the area around home");
  });
  it("cuts the minutes like the drive page's Duration, never rounding up", () => {
    // 40 min 50 s: the page says "40m", so the receipt must not say "41 min".
    expect(build(PRIVATE_CARD, { ...drive, DrivingSeconds: 40 * 60 + 50 } as Drive).big[1]).toBe("40 min");
  });
  it("follows the unit, and a round trip says its legs and counts driving time only", () => {
    expect(build(PRIVATE_CARD, drive, "km").big[0]).toBe("82 km");
    const m = build(PRIVATE_CARD, { ...drive, round_trip_legs: 3, DrivingSeconds: 3600, EndedAt: "2026-10-19T17:32:00Z" } as Drive);
    expect(m.head[0]).toBe("RIVOLT · ROUND TRIP");
    expect(m.sub).toBe("3 legs");
    expect(m.big[1]).toBe("1 h 00 min");
  });
  it("names the file after the day only", () => {
    expect(driveReceiptFile("2026-10-19T14:32:00Z")).toBe("rivolt-drive-2026-10-19.png");
  });
});
