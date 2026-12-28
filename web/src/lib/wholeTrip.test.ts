import { describe, expect, it } from "vitest";
import { costView, insightText, minutesText, tripDayLabel, tripDistance, troubleTitle, type ChargingTrouble } from "./wholeTrip";

describe("costView", () => {
  it("gives no figure when nothing has a price, and says what is missing", () => {
    expect(costView(0, 0, 2, "USD")).toEqual({ text: null, estimated: false, notes: ["2 charges have no price"] });
  });
  it("a free day is a real zero", () => {
    expect(costView(0, 0, 0, "USD").text).toMatch(/0\.00/);
  });
  it("a charge in another currency is not a zero", () => {
    expect(costView(0, 0, 0, "USD", 1)).toEqual({ text: null, estimated: false, notes: ["1 charge is in another currency"] });
    expect(costView(12, 0, 0, "USD", 2).text).toMatch(/12\.00/);
  });
  it("a charge with no energy count and no price is not a zero", () => {
    expect(costView(0, 0, 0, "USD", 0, 1)).toEqual({ text: null, estimated: false, notes: ["1 charge has no energy recorded, so no price"] });
  });
  it("marks an estimate, whole or in part, and never writes a tilde", () => {
    const part = costView(40, 15, 1, "USD");
    expect(part.estimated).toBe(true);
    expect(part.notes[0]).toMatch(/^Includes .*15\.00 estimated$/);
    expect(part.notes[1]).toBe("1 charge has no price");
    expect(costView(15, 15, 0, "USD").notes).toEqual(["Estimated"]);
    expect(`${part.text} ${part.notes.join(" ")}`).not.toContain("~");
  });
});

describe("wording", () => {
  const trouble = (o: Partial<ChargingTrouble>): ChargingTrouble => ({ started_at: "", date: "", network: "", charge_ids: [], failed_at_least: 0, cut_off: 0, reasons: [], worked: null, ...o });
  it("counts failed plug-ins as a floor", () => {
    expect(troubleTitle(trouble({ failed_at_least: 4 }))).toBe("At least 4 plug-ins failed");
    expect(troubleTitle(trouble({ failed_at_least: 1, cut_off: 1 }))).toBe("At least 1 plug-in failed, 1 session was cut off and started again");
  });
  it("words a distance in the reader's unit and leaves other lines as sent", () => {
    expect(insightText({ code: "different_route", detail: "x", miles: 100 }, "km")).toBe("Took a different route from the plan for about 161 km.");
    expect(insightText({ code: "left_low", detail: "Left with 71%; the plan had 85%." }, "km")).toBe("Left with 71%; the plan had 85%.");
  });
  it("does not shift a calendar day", () => {
    expect(tripDayLabel("2026-10-03")).toContain("3");
    expect(tripDistance(250, "mi")).toBe("250 mi");
    expect(minutesText(119.7)).toBe("2 h");
    expect(minutesText(80)).toBe("1 h 20 min");
  });
});
