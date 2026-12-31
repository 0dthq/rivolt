import { beforeEach, describe, expect, it } from "vitest";
import { receiptText } from "./tripReceipt";
import { tripDistance, type WholeTrip } from "./wholeTrip";
import { FULL_CARD, PRIVATE_CARD, rememberedParts, rememberParts } from "./shareParts";
import { buildTripCard, tripCardSays } from "./wholeTripCard";

const day = (o: object) => ({ date: "2026-10-03", drive_ids: [], charge_ids: [], miles: 0, estimated_cost: 0, plan_status: "none", plans: [], ...o });
const plan = (status: string) => ({ saved_trip_id: "s", name: "Secret Lake cabin", status, comparison: { status: "complete", stops: [], metrics: [
  { metric: "duration", planned: 281, actual: 312, reasons: [] }, { metric: "arrival_soc", planned: 46, actual: 38, reasons: [] }, { metric: "cost", planned: 24, actual: 29, reasons: [] }] } });
const T = {
  currency: "USD", in_progress: false, charging_min: 82, fast_min: 40, directions: {}, insights: [], trouble: [],
  trip: { trip_id: "trip_d1", started_at: "2026-10-03T14:00:00Z", ended_at: "2026-10-06T20:00:00Z", miles: 516, kwh_used: 215, cost: 55.44, unpriced_sessions: 1 },
  days: [day({ miles: 249, plan_status: "compared", plans: [plan("linked")] }), day({ date: "2026-10-04", miles: 0 }), day({ date: "2026-10-05", miles: 258 }), day({ date: "2026-10-06", miles: 9, plan_status: "compared", plans: [plan("suggested")] })],
} as unknown as WholeTrip;
const o = { model: "R1T", unit: "mi" as const, parts: PRIVATE_CARD, cost: { text: "$55.44", estimated: true, notes: ["Includes $26.40 estimated", "1 charge has no price"], complete: false } };

describe("buildTripCard", () => {
  it("shows planned and actual time and arrival charge, rounded, for a confirmed plan only", () => {
    const m = buildTripCard(T, o);
    expect(m.footer[0]).toBe("Recorded with Rivolt · rivolt.dev/app"); // every shared picture says where the app is
    expect(m.lines).toEqual([
      { title: "DAY 1 · Sat, Oct 3", right: "250 mi", sub: "", subRight: "" },
      { title: "Time", right: "5 h 10 min", sub: "Planned", subRight: "4 h 40 min" },
      { title: "Arrival charge", right: "38%", sub: "Planned", subRight: "46%" },
      { title: "", right: "", sub: "1 day in between", subRight: "" },
      { title: "DAY 3 · Mon, Oct 5", right: "260 mi", sub: "", subRight: "" },
      { title: "DAY 4 · Tue, Oct 6", right: "10 mi", sub: "", subRight: "" },
    ]);
    expect(JSON.stringify(buildTripCard({ ...T, trip: { ...T.trip, name: "Zz private name" } } as WholeTrip, o))).toBe(JSON.stringify(m)); // the name stays off a private card
    expect(receiptText(m)).not.toMatch(/no plan/i); // days with and without a plan side by side
    expect(m.big).toEqual(["520 mi", "3 driving days"]); // 250 + 260 + 10, not the trip's own 516 rounded
  });
  it("a trip of charges only says no number of driving days", () => {
    const m = buildTripCard({ ...T, days: [day({ charge_ids: ["c1"] })] } as WholeTrip, o);
    expect(m.big[1]).toBe("");
  });
  it("the total is the sum of the days as shown, in either unit", () => {
    for (const unit of ["mi", "km"] as const) {
      const m = buildTripCard({ ...T, days: [2.4, 87.6, 87.6, 102.5].map((miles) => day({ miles })) } as WholeTrip, { ...o, unit });
      const shown = m.lines.map((l) => (l.right.startsWith("<") ? 0 : parseInt(l.right, 10)));
      expect(m.big[0]).toBe(`${shown.reduce((a, b) => a + b, 0)} ${unit}`);
    }
    expect(buildTripCard({ ...T, days: [day({ miles: 2 })] } as WholeTrip, o).big[0]).toBe("< 5 mi");
  });
  it("names no place or plan, and carries no route", () => {
    const m = buildTripCard(T, { ...o, parts: { ...PRIVATE_CARD, cost: true } });
    expect(receiptText(m)).not.toMatch(/Secret|cabin/);
    expect(m.map).toBeNull();
  });
  it("has a cost only when asked, marked as an estimate in words", () => {
    expect(buildTripCard(T, o).cost).toBeNull();
    const c = buildTripCard(T, { ...o, parts: { ...PRIVATE_CARD, cost: true } }).cost!;
    expect(c).toEqual({ label: "Priced charges (part estimate)", value: "$55.44" });
    expect(buildTripCard(T, { ...o, parts: { ...PRIVATE_CARD, cost: true }, cost: { text: "$9.00", estimated: true, notes: ["Estimated"], complete: true } }).cost!.label).toBe("Charging cost (estimate)");
    // Whether a charge lacks a price isn't known yet: the figure is not called the whole cost.
    expect(buildTripCard(T, { ...o, parts: { ...PRIVATE_CARD, cost: true }, cost: { text: "$9.00", estimated: false, notes: [], complete: false } }).cost!.label).toBe("Priced charges");
  });
  it("says planned and actual only when a day is compared", () => {
    expect(buildTripCard(T, o).sub).toBe("Planned and actual");
    for (const d of [day({ miles: 9 }), day({ miles: 9, plan_status: "pro" }), day({ miles: 9, plan_status: "compared", plans: [plan("suggested")] })])
      expect(buildTripCard({ ...T, days: [d] } as WholeTrip, o).sub).toBe("Distance by day");
  });
  it("says nothing beside a day with no plan", () => {
    const subs = (days: object[]) => buildTripCard({ ...T, days } as WholeTrip, o).lines.filter((l) => l.title.startsWith("DAY")).map((l) => l.sub);
    expect(subs([day({ miles: 249 }), day({ miles: 0 }), day({ miles: 258 })])).toEqual(["", ""]);
    expect(subs([day({ miles: 249, plan_status: "compared", plans: [plan("linked")] }), day({ miles: 258 })])).toEqual(["", ""]);
  });
  it("a day still on the leg above says so, and only when that leg is on the card", () => {
    const next = day({ date: "2026-10-04", miles: 90, plan_status: "continues" });
    const sub = (status: string) => buildTripCard({ ...T, days: [day({ miles: 249, plan_status: "compared", plans: [plan(status)] }), next] } as WholeTrip, o).lines.at(-1);
    expect(sub("linked")).toEqual({ title: "DAY 2 · Sun, Oct 4", right: "90 mi", sub: "Part of the plan above", subRight: "" });
    expect(sub("suggested")!.sub).toBe("");
  });
});

describe("the parts the user can add", () => {
  const extras = { start: "Pine Hollow area", end: "Lake Foo area", segments: ["abc"], stops: [{ charge_id: "c1", name: "Example Plaza" }, { charge_id: "c2", name: "Example Plaza" }, { charge_id: "c3", name: "Lake Foo area" }] };
  const trip = { ...T, trip: { ...T.trip, name: "North loop", miles: 175.2 }, days: [day({ miles: 87.6, charge_ids: ["c1", "c2"], plan_status: "compared", plans: [plan("linked")] }), day({ miles: 0, charge_ids: ["c3"] }), day({ miles: 87.6 })] } as WholeTrip;
  const card = (p: Partial<typeof PRIVATE_CARD>) => buildTripCard(trip, { ...o, extras, parts: { ...PRIVATE_CARD, ...p } });

  it("Private carries none of them, even when the data is at hand", () => {
    const m = card({});
    expect(receiptText(m)).not.toMatch(/North loop|Pine|Foo|Plaza|\$|Route/);
    expect(m.map).toBeNull();
    expect(m.big).toEqual(["180 mi", "2 driving days"]); // 90 + 90
  });
  it("each part comes alone", () => {
    expect(card({ name: true })).toMatchObject({ title: "North loop", sub: "Oct 3 to Oct 6 · Planned and actual" });
    expect(receiptText(card({ name: true }))).not.toMatch(/Pine|Plaza/);
    expect(card({ map: true }).map).toEqual(["abc"]);
    expect(receiptText(card({ map: true }))).not.toMatch(/North loop|Pine|Plaza/);
    expect(card({ places: true }).map).toBeNull();
    expect(card({ places: true }).lines.filter((l) => l.sub && l.sub !== "Planned")).toEqual([
      { title: "Route", right: "", sub: "Pine Hollow area to Lake Foo area", subRight: "" },
      { title: "Charged at", right: "", sub: "Example Plaza", subRight: "" },
      { title: "Charged at", right: "", sub: "Lake Foo area", subRight: "" },
    ]);
  });
  it("says there and back only when the server does, and only with places", () => {
    const way = (back: boolean, places = true) => buildTripCard(trip, { ...o, extras: { ...extras, back }, parts: { ...PRIVATE_CARD, places } }).lines.find((l) => l.title === "Route")?.sub;
    expect(way(true)).toBe("Pine Hollow area to Lake Foo area and back");
    expect(way(false)).toBe("Pine Hollow area to Lake Foo area");
    expect(way(true, false)).toBeUndefined();
  });
  it("names the two ways' days under the map, only when the picture has both", () => {
    const days = ["2026-10-03", "2026-10-04", "2026-10-31", "2026-11-01"].map((date, i) => day({ date, miles: 90, drive_ids: [`d${i}`] }));
    const t = { ...T, days, directions: { d0: "out", d1: "out", d2: "back", d3: "back" } } as unknown as WholeTrip;
    const ways = (each: ("out" | "back" | "")[]) => buildTripCard(t, { ...o, extras: { ...extras, segments: ["a", "b"], ways: each }, parts: { ...PRIVATE_CARD, map: true } }).ways;
    expect(ways(["out", "back"])).toEqual({ each: ["out", "back"], there: "There · Oct 3-4", back: "Back · Oct 31-Nov 1" });
    expect(ways(["out", ""])).toBeUndefined();
  });
  it("one quiet line for the days between, which doesn't say nobody drove", () => {
    const days = [day({ date: "2026-10-30", miles: 90 }), day({ date: "2026-11-06", miles: 80 })]; // over the change of the clocks
    expect(buildTripCard({ ...T, days } as WholeTrip, o).lines[1]).toEqual({ title: "", right: "", sub: "6 days in between", subRight: "" });
  });
  it("lists each place of a day once, one per line", () => {
    const stops = [{ charge_id: "c1", name: "Pine Hollow, CO" }, { charge_id: "c2", name: "Lake Foo, NM" }, { charge_id: "c3", name: "Pine Hollow, CO" }];
    const m = buildTripCard({ ...trip, days: [day({ miles: 80, charge_ids: ["c1", "c2", "c3"] })] } as WholeTrip, { ...o, extras: { ...extras, stops }, parts: { ...PRIVATE_CARD, places: true } });
    expect(m.lines.find((l) => l.title === "Charged at")!.sub).toBe("Pine Hollow, CO\nLake Foo, NM");
  });
  it("the map has names only when the card names places, and the sentence says so", () => {
    expect(card({ map: true }).mapNames).toBe(false);
    expect(card({ map: true, places: true }).mapNames).toBe(true);
    expect(tripCardSays({ ...PRIVATE_CARD, map: true })).toContain(" The map leaves out");
    // Names are said only when the drawn map carries some: in open country it has none.
    expect(tripCardSays(FULL_CARD)).toContain(" The map leaves out");
    expect(tripCardSays(FULL_CARD, true)).toContain("The map names states or larger cities. It leaves out");
  });
  it("exact shows whole miles and minutes, and the total is the one on the trip's page", () => {
    const m = card({ exact: true });
    expect(m.lines.filter((l) => l.title.startsWith("DAY")).map((l) => l.right)).toEqual(["88 mi", "88 mi"]);
    expect(m.big[0]).toBe("175 mi"); // the trip's own 175.2, not 88 + 88
    expect(m.big[0]).toBe(tripDistance(trip.trip.miles, "mi"));
    expect(buildTripCard(trip, { ...o, unit: "km", extras, parts: { ...PRIVATE_CARD, exact: true } }).big[0]).toBe(tripDistance(trip.trip.miles, "km"));
    expect(m.lines.find((l) => l.title === "Time")).toMatchObject({ right: "5 h 12 min", subRight: "4 h 41 min" });
  });
  it("the sentence matches the image", () => {
    expect(tripCardSays(PRIVATE_CARD)).toBe("Shows the dates, rounded distances and times and charge levels. No places and no map.");
    const full = tripCardSays(FULL_CARD);
    for (const w of [/, name,/, /exact distances/, /start and furthest town/, /, chargers/, /charging cost/, /leaves out the area around home, the start, the end and your stops/]) expect(full).toMatch(w);
    expect(full).not.toMatch(/No places|No map|rounded/);
    expect(tripCardSays({ ...PRIVATE_CARD, map: true })).toMatch(/No places are named\.$/);
    expect(tripCardSays({ ...PRIVATE_CARD, name: true })).not.toMatch(/No places/); // a name can hold a place
  });
  describe("remembered on this device", () => {
    beforeEach(() => window.localStorage.clear());
    it("per account, and Private until something is chosen or when the store is damaged", () => {
      expect(rememberedParts("tripCard", "a")).toEqual(PRIVATE_CARD);
      rememberParts("tripCard", "a", { ...PRIVATE_CARD, map: true });
      expect(rememberedParts("tripCard", "a").map).toBe(true);
      expect(rememberedParts("tripCard", "b")).toEqual(PRIVATE_CARD);
      expect(rememberedParts("tripReceipt", "a")).toEqual(PRIVATE_CARD); // the other image has its own choice
      expect(rememberedParts("tripCard", undefined)).toEqual(PRIVATE_CARD);
      window.localStorage.setItem("rivolt.tripCard.a", "{");
      expect(rememberedParts("tripCard", "a")).toEqual(PRIVATE_CARD);
      window.localStorage.setItem("rivolt.tripCard.a", '{"map":"yes","cost":1}');
      expect(rememberedParts("tripCard", "a")).toEqual(PRIVATE_CARD);
    });
  });
});
