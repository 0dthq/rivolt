import { describe, expect, it } from "vitest";
import { changeLine, stopTimes } from "./stopTimes";

const ms = (s: string) => Date.parse(s);
const CENTRAL = "America/Chicago";
const MOUNTAIN = "America/Denver";

describe("stopTimes", () => {
  // Leaves at 8:00 Central, 2 h to a stop in the Mountain zone, 25 min there, 1 h 30 on.
  const trip = [
    { leaveMs: ms("2027-01-20T14:00:00Z"), distanceM: 0, zone: CENTRAL },
    { arriveMs: ms("2027-01-20T16:00:00Z"), leaveMs: ms("2027-01-20T16:25:00Z"), distanceM: 200_000, zone: MOUNTAIN },
    { arriveMs: ms("2027-01-20T17:55:00Z"), distanceM: 350_000, zone: MOUNTAIN },
  ];
  it("writes each place's own clock, names the start and says where the clock changes", () => {
    const [a, b, c] = stopTimes(trip, CENTRAL);
    expect(a.leave).toMatch(/^8:00\sAM\sCST/);
    expect(b.arrive).toMatch(/^9:00\sAM$/);
    expect(b.leave).toMatch(/^9:25\sAM$/);
    expect(c.arrive).toMatch(/^10:55\sAM$/);
    expect(b.change).toBe("Mountain Time · clocks go back 1 hour");
    expect([a.change, c.change]).toEqual(["", ""]);
    expect([b.driveSec, b.driveM, c.driveSec, c.driveM]).toEqual([7200, 200_000, 5400, 150_000]);
  });
  it("names no zone when the trip has one clock", () => {
    const rows = stopTimes(trip.map((p) => ({ ...p, zone: CENTRAL })), CENTRAL);
    expect(rows.map((r) => `${r.arrive}${r.leave}${r.change}`).join()).not.toMatch(/CST|Time/);
  });
  it("says the new day once, before the first place reached after midnight", () => {
    const rows = stopTimes([
      { leaveMs: ms("2027-01-21T04:00:00Z"), zone: CENTRAL },
      { arriveMs: ms("2027-01-21T06:40:00Z"), leaveMs: ms("2027-01-21T07:05:00Z"), zone: CENTRAL },
      { arriveMs: ms("2027-01-21T08:00:00Z"), zone: CENTRAL },
    ], CENTRAL);
    expect(rows.map((r) => r.date)).toEqual(["", "Thursday, January 21", ""].map((d) => d && expect.stringMatching(/January 21/)));
    expect(rows[1].arrive).not.toMatch(/Jan/);
  });
  it("Arizona has no daylight saving: it reads like Pacific in summer and like Mountain in winter", () => {
    expect(changeLine(ms("2027-07-01T18:00:00Z"), "America/Phoenix", "America/Los_Angeles")).toBe("");
    expect(changeLine(ms("2027-07-01T18:00:00Z"), MOUNTAIN, "America/Phoenix")).toBe("Mountain Standard Time · clocks go back 1 hour");
    expect(changeLine(ms("2027-01-01T18:00:00Z"), MOUNTAIN, "America/Phoenix")).toBe("");
  });
  it("keeps real elapsed time across the night the clocks change", () => {
    // 2027-11-07, Chicago goes back an hour at 2:00.
    const [, b] = stopTimes([{ leaveMs: ms("2027-11-07T05:30:00Z"), zone: CENTRAL }, { arriveMs: ms("2027-11-07T08:30:00Z"), zone: CENTRAL }], CENTRAL);
    expect(b.driveSec).toBe(3 * 3600);
    expect(b.arrive).toMatch(/^2:30\sAM/);
  });
  it("says whose clock a time is on when the place's zone is not known", () => {
    const [, b] = stopTimes([{ leaveMs: trip[0].leaveMs, zone: CENTRAL }, { arriveMs: trip[1].arriveMs }], CENTRAL);
    expect(b.arrive).toMatch(/CST/);
  });
  it("a start whose zone is not known is on the viewer's clock, and a later zone still changes it", () => {
    const viewer = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const [a, b] = stopTimes([{ leaveMs: trip[0].leaveMs }, trip[1]], undefined);
    expect(b.change).toBe(changeLine(trip[1].arriveMs!, viewer, MOUNTAIN));
    expect(a.leave).not.toBe("");
  });
  it("with no zone at all everything is on the viewer's clock, unnamed", () => {
    expect(stopTimes(trip.map((p) => ({ ...p, zone: undefined })), undefined).every((r) => r.change === "" && !/[A-Z]{3}$/.test(r.leave))).toBe(true);
  });
});
