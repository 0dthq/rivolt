import { describe, expect, it } from "vitest";
import type { Charge, Drive, Sample } from "../lib/api";
import { earlierHere, minutesPerTen, powerCurve, sameRoute } from "./LiveDig";

const sample = (min: number, pct: number, kw: number) => ({ At: new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString(), BatteryLevelPct: pct, ChargerPowerKW: kw }) as Sample;
const here = { latitude: 40, longitude: -100 };
const charge = (ID: string, over: Partial<Charge> = {}) => ({ ID, VehicleID: "v", StartedAt: "2026-01-01T00:00:00Z", EndedAt: "2026-01-01T01:00:00Z", Lat: 40, Lon: -100, MaxPowerKW: 11, FinalState: "charging_complete", ...over }) as Charge;

describe("the charge curves", () => {
  it("keeps the most power seen at each percent, in battery order, and drops rows with no power", () => {
    expect(powerCurve([sample(0, 20.2, 150), sample(1, 19.8, 170), sample(2, 21, 0), sample(3, 22, 160)])).toEqual([{ x: 20, y: 170 }, { x: 22, y: 160 }]);
  });

  it("times each ten the charge covered from its start, the one under way marked", () => {
    expect(minutesPerTen([sample(0, 14, 100), sample(4, 20, 100), sample(10, 30, 100), sample(15, 36, 100)])).toEqual([{ from: 20, minutes: 6 }, { from: 30, minutes: 5, running: true }]);
    expect(minutesPerTen([sample(0, 41, 11)])).toEqual([]);
  });

  it("lists earlier charges at this place and of this kind, newest first, never the open one", () => {
    const all = [
      charge("old"),
      charge("new", { StartedAt: "2026-02-01T00:00:00Z" }),
      charge("fast", { MaxPowerKW: 190 }),
      charge("away", { Lat: 41 }),
      charge("open", { FinalState: "charging_active", EndedAt: new Date().toISOString() }),
    ];
    expect(earlierHere(all, here, false, "open").map((c) => c.ID)).toEqual(["new", "old"]);
    expect(earlierHere(all, here, true, null).map((c) => c.ID)).toEqual(["fast"]);
    expect(earlierHere(all, { latitude: 0, longitude: 0 }, null, null)).toEqual([]);
  });
});

describe("the usual on this route", () => {
  const drive = (ID: string, over: Partial<Drive> = {}) => ({ ID, VehicleID: "v", StartedAt: "2026-01-01T00:00:00Z", EndedAt: "2026-01-01T00:30:00Z", StartLat: 40, StartLon: -100, EndLat: 40.3, EndLon: -100.4, ...over }) as Drive;

  it("takes only this truck's earlier drives between the same two places", () => {
    const all = [drive("same"), drive("back", { StartLat: 40.3, StartLon: -100.4, EndLat: 40, EndLon: -100 }), drive("elsewhere", { EndLat: 40.5 }), drive("other-truck", { VehicleID: "w" }), drive("this-one", { EndedAt: "2026-03-01T00:00:00Z" })];
    expect(sameRoute(all, "v", here, { latitude: 40.3, longitude: -100.4 }, Date.parse("2026-02-01T00:00:00Z")).map((d) => d.ID)).toEqual(["same"]);
  });
});
