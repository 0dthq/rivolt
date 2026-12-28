import { describe, expect, it } from "vitest";
import { isPicked, pickDays, pickedText, rowLabel, takenBy, type Before } from "./tripPicker";
import type { TripActivity } from "./wholeTrip";

const act = (id: string, date: string, o: Partial<TripActivity> = {}): TripActivity => ({ kind: "drive", id, vehicle_id: "v", date, started_at: `${date}T12:00:00Z`, ended_at: `${date}T13:00:00Z`, ...o });
const ref = (trip_id: string) => ({ trip_id, name: "Lake", started_at: "", ended_at: "" });

describe("picking activities", () => {
  it("ticks everything until it is unticked, and never what another trip has", () => {
    const a = act("a", "2026-10-03");
    expect(isPicked(a, new Map(), null)).toBe(true);
    expect(isPicked(a, new Map([["drive:a", false]]), null)).toBe(false);
    expect(isPicked(a, new Map(), null, false)).toBe(false); // before any days are chosen
    expect(isPicked(a, new Map([["drive:a", true]]), null, false)).toBe(true);
    const other = act("b", "2026-10-03", { trip: ref("own_x") });
    expect(takenBy(other, null)?.trip_id).toBe("own_x");
    expect(isPicked(other, new Map([["drive:b", true]]), null)).toBe(false);
  });

  it("keeps what a trip had left out on its own days, and ticks the days added to it", () => {
    const before: Before = { tripID: "own_x", first: "2026-10-03", last: "2026-10-04", keys: new Set(["drive:a"]) };
    expect(isPicked(act("a", "2026-10-03", { trip: ref("own_x") }), new Map(), before)).toBe(true);
    expect(isPicked(act("b", "2026-10-04"), new Map(), before)).toBe(false);
    expect(isPicked(act("merged", "2026-10-04", { trip: ref("own_x") }), new Map(), before)).toBe(true);
    expect(isPicked(act("b", "2026-10-04"), new Map([["drive:b", true]]), before)).toBe(true);
    expect(isPicked(act("c", "2026-10-05"), new Map(), before)).toBe(true);
  });

  it("groups by day and puts plug-ins that failed in a row on one line", () => {
    const f = (id: string, date: string) => act(id, date, { kind: "charge", failed: true });
    const days = pickDays([act("a", "2026-10-03"), f("f1", "2026-10-03"), f("f2", "2026-10-03"), act("c", "2026-10-03", { kind: "charge" }), f("f3", "2026-10-03"), f("f4", "2026-10-04")]);
    expect(days.map((d) => d.rows.map((r) => r.activities.map((a) => a.id)))).toEqual([[["a"], ["f1", "f2"], ["c"], ["f3"]], [["f4"]]]);
  });

  it("says where a row was and counts failed plug-ins apart", () => {
    const c = (id: string, o: Partial<TripActivity>) => act(id, "2026-10-03", { kind: "charge", ...o });
    const list = [act("a", "2026-10-03", { name: "Pine Hollow area" }), act("b", "2026-10-03", { place: "home" }), act("c", "2026-10-03"),
      c("f1", { failed: true, place: "fast", name: "Example Charging" }), c("f2", { failed: true, place: "fast", name: "Example Charging" }), c("f3", { failed: true, place: "fast", name: "Other" }),
      c("d", { place: "fast", name: "Example Charging Midway" }), c("e", { place: "home" })];
    expect(pickDays(list)[0].rows.map(rowLabel)).toEqual(["Drive to the Pine Hollow area", "Drive home", "Drive", "2 failed plug-ins, Example Charging", "1 failed plug-in, Other", "Fast charge, Example Charging Midway", "Home charge"]);
    expect(pickedText(list)).toBe("3 drives, 2 charges, 3 failed plug-ins");
    expect(pickedText(list.slice(0, 1))).toBe("1 drive, 0 charges");
  });
});
