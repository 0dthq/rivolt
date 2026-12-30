import { describe, expect, it } from "vitest";
import type { TripReceipt } from "./api";
import { FULL_CARD, PRIVATE_CARD } from "./shareParts";
import { buildReceiptModel, receiptPossible, receiptSays, receiptText, RECEIPT_FILE } from "./tripReceipt";

// What the server returns: areas only, a named public charger, an added stop as "Stop · <area>".
const R: TripReceipt = {
  depart_at: "2026-11-21T15:00:00Z",
  tz: "America/Los_Angeles",
  start_soc: 90,
  start: "Pasadena area",
  end: "Las Vegas area",
  rows: [
    { kind: "drive", from: "Pasadena area", to: "Example Fast Charge", dist_m: 160934, dur_s: 6000, from_soc: 90, to_soc: 41, rounded: true },
    { kind: "charge", name: "Example Fast Charge · Barstow", dur_s: 1080, from_soc: 41, to_soc: 80, max_kw: 250 },
    { kind: "stop", name: "Stop · Baker area", from_soc: 60, to_soc: 60 },
    { kind: "drive", from: "Example Fast Charge", to: "Las Vegas area", dist_m: 241401, dur_s: 8400, from_soc: 80, to_soc: 30, rounded: true },
  ],
  totals: { dist_m: 402335, drive_s: 14400, charge_s: 1080, stops: 1, arrive_at: "2026-11-21T21:00:00Z", arrival_soc: 30 },
  sketch: ["_p~iF~ps|U_ulLnnqC"],
};
const PLACES = { ...PRIVATE_CARD, places: true };
const o = { full: false, name: "Zz private name", model: "R1S", unit: "mi" as const, parts: PLACES, viewerTZ: "America/Chicago" };

describe("buildReceiptModel", () => {
  it("says only areas, the model and the footer, never a stored label", () => {
    const t = receiptText(buildReceiptModel(R, o));
    expect(t).toContain("Pasadena area → Las Vegas area");
    expect(t).toContain("R1S");
    expect(t).toContain("Stop · Baker area");
    expect(t).toContain("Not affiliated with Rivian.");
    for (const bad of ["Home", "Sample destination", "Motel", "@", "http", "QR"]) expect(t).not.toContain(bad);
  });
  it("marks rounded figures and keeps the file name free of place and date", () => {
    const m = buildReceiptModel(R, o);
    expect(m.lines[0].title).toContain("~100 mi");
    expect(m.big[0]).toBe("~250 mi");
    expect(RECEIPT_FILE).toBe("rivolt-trip-plan.png");
  });
  it("keeps the Charging line to the shown charges and the big total to the whole trip", () => {
    const m = buildReceiptModel({ ...R, totals: { ...R.totals, drive_s: 6300, charge_s: 1080, trip_s: 7500 } }, o);
    expect(m.totals.find((x) => x.label.startsWith("Charging"))?.value).toBe("18 min");
    expect(m.big[1]).toBe("~2 h 05 min");
  });
  it("Private names nothing and has no map or cost, even when the data is at hand", () => {
    const cost = { currency: "USD", dcfc_spend_low: 10, dcfc_spend_high: 14 } as never;
    const m = buildReceiptModel(R, { ...o, parts: PRIVATE_CARD, cost });
    expect(receiptText(m)).not.toMatch(/area|Example|Barstow|Zz|\$|Route/);
    expect(m.map).toBeNull();
    expect(m).toMatchObject({ title: "Trip plan", sub: "Start with 90%" }); // never when it leaves, even with the time at hand
    expect(m.lines.map((l) => l.title)).toEqual(["DRIVE · ~100 mi", "CHARGE · 250 kW", "Stop", "DRIVE · ~150 mi"]);
    expect(buildReceiptModel({ ...R, depart_at: undefined }, { ...o, full: true, parts: FULL_CARD }).sub).toBe("Start with 90%"); // saved with no departure
  });
  it("each part comes alone", () => {
    const card = (p: object) => buildReceiptModel(R, { ...o, parts: { ...PRIVATE_CARD, ...p } });
    expect(card({ name: true })).toMatchObject({ title: "Zz private name", sub: "Start with 90%" });
    expect(receiptText(card({ name: true }))).not.toMatch(/area|Example/);
    expect(card({ map: true }).map).toEqual(R.sketch);
    expect(receiptText(card({ map: true }))).not.toMatch(/area|Example|Zz/);
    expect(card({ name: true, places: true }).lines[0]).toMatchObject({ title: "Route", sub: "Pasadena area → Las Vegas area" });
    expect(buildReceiptModel({ ...R, sketch: [] }, { ...o, parts: FULL_CARD }).map).toBeNull();
  });
  it("the total is the drives as shown, and exact figures carry no ~", () => {
    const drive = (dist_m: number, dur_s: number, rounded: boolean) => ({ kind: "drive" as const, dist_m, dur_s, from_soc: 90, to_soc: 80, rounded });
    const totals = { ...R.totals, dist_m: 282000, drive_s: 10000, trip_s: 11200 };
    const near = buildReceiptModel({ ...R, totals, rows: [drive(88514, 3600, true), drive(88514, 3600, true)] }, o);
    expect(near.big[0]).toBe("~110 mi"); // 55 + 55
    const exact = buildReceiptModel({ ...R, totals, rows: [drive(140976, 5010, false), drive(140976, 5010, false)] }, { ...o, full: true, parts: FULL_CARD });
    expect(exact.big).toEqual(["176 mi", "6 h 00 min"]); // 88 + 88, not 175.2 rounded; 15:00Z to 21:00Z
    expect(exact.totals[0].value).toBe("2 h 48 min"); // 84 + 84 min
    expect(receiptText(exact)).not.toContain("~");
  });
  it("exact times add up as shown, and a tiny leg isn't 0", () => {
    const charge = { kind: "charge" as const, dur_s: 1110, from_soc: 40, to_soc: 70 }; // 18 min 30 s, shown as 19
    const m = buildReceiptModel({ ...R, depart_at: "2026-11-21T15:00:40Z", rows: [{ kind: "drive", dist_m: 300, dur_s: 60, from_soc: 90, to_soc: 90 }, charge, charge],
      totals: { ...R.totals, stops: 2, charge_s: 2220, trip_s: 9560, arrive_at: "2026-11-21T17:40:00Z" } }, { ...o, full: true, parts: FULL_CARD });
    expect(m.lines[1].title).toBe("DRIVE · < 1 mi");
    expect(m.totals[1].value).toBe("38 min"); // 19 + 19
    expect(m.sub).toMatch(/9:00\sAM/);
    expect(m.totals[2].value).toMatch(/^9:40\sAM\sPST/);
    expect(m.big[1]).toBe("2 h 40 min"); // 9:00 to 11:40 CST
  });
  it("a charge that takes longer than planned makes the times and the cost the least they could be", () => {
    const cost = { currency: "USD", dcfc_spend_low: 10, dcfc_spend_high: 14 } as never;
    const card = (longer?: boolean) => buildReceiptModel({ ...R, totals: { ...R.totals, longer } }, { ...o, full: true, parts: FULL_CARD, cost });
    const m = card(true);
    expect(m.totals[1].value).toBe("18 min or more");
    expect(m.totals[2].value).toMatch(/^1:00\sPM\sPST or later · 30%$/);
    expect(m.big[1]).toBe("6 h 00 min");
    expect(m.bigNote).toBe("or more");
    expect(receiptText(m)).not.toContain("+");
    expect(m.cost).toMatchObject({ value: "$10–$14", note: "or more" });
    expect(receiptText(m)).toContain("$10–$14 or more");
    expect(receiptText(card())).not.toMatch(/or more|or later|\+/);
  });
  it("a stop with no price makes the cost the least it could be, said once and only there", () => {
    const priced = { currency: "USD", dcfc_spend_low: 10, dcfc_spend_high: 14, estimate_basis: "observed", priced_stops: 1, unpriced_stops: 1 };
    const card = (cost: object, longer?: boolean, parts = FULL_CARD) => buildReceiptModel({ ...R, totals: { ...R.totals, longer } }, { ...o, full: true, parts, cost: cost as never });
    const count = (m: ReturnType<typeof card>) => receiptText(m).split("or more").length - 1;
    expect(card(priced).cost).toMatchObject({ value: "$10–$14", note: "or more" });
    expect(count(card(priced))).toBe(1);
    expect(card(priced, true).cost).toMatchObject({ value: "$10–$14", note: "or more" });
    expect(card({ ...priced, unpriced_stops: 0 }).cost!.note).toBeUndefined();
    expect(card({ currency: "USD", estimate_basis: "observed", priced_stops: 0, unpriced_stops: 2 }).cost).toBeNull();
    expect(card({ currency: "USD", dcfc_spend: 12 }).cost).toMatchObject({ value: "$12" });
    expect(count(card({ currency: "USD", dcfc_spend: 12 }))).toBe(0);
    expect(count(card(priced, false, { ...FULL_CARD, cost: false }))).toBe(0);
  });
  it("the sentence matches the image", () => {
    expect(receiptSays(PRIVATE_CARD)).toBe("Shows distances and times, charge levels and charging stops. Distances and times near the start, the destination and your stops are rounded. No places and no map.");
    expect(receiptSays({ ...PRIVATE_CARD, name: true }, R)).toMatch(/the trip name as you saved it.* No map\.$/); // a name can hold a place
    expect(receiptSays({ ...PRIVATE_CARD, map: true }, R)).toMatch(/No places are named\.$/);
    const full = receiptSays(FULL_CARD, R);
    expect(full).toMatch(/^Shows your departure day and time, arrival time, /);
    for (const w of [/exact distances and times/, /start and destination areas, chargers and estimated charging cost\./, /Stops you added show only as an area/, /leaves out the area around home/]) expect(full).toMatch(w);
    expect(full).not.toMatch(/The map names/);
    expect(receiptSays(FULL_CARD, R, true)).toContain("The map names states or larger cities. It leaves out");
    expect(full).not.toMatch(/No places|No map|rounded/);
  });
  it("adds the cost only when asked for, as an estimate", () => {
    const cost = { currency: "USD", dcfc_spend_low: 10, dcfc_spend_high: 14 } as never;
    expect(buildReceiptModel(R, { ...o, cost }).cost).toBeNull();
    expect(buildReceiptModel(R, { ...o, parts: { ...PLACES, cost: true }, cost }).cost?.label).toMatch(/estimate/);
  });
  it("states the zone of the leave time and of the arrival, so a trip across zones reconciles", () => {
    const m = buildReceiptModel(R, { ...o, full: true });
    // The start's own clock, whoever looks; the viewer's only while the start names no zone.
    expect(buildReceiptModel({ ...R, depart_tz: "America/Denver" }, { ...o, full: true }).sub).toMatch(/^Leave Sat, Nov 21 · 8:00\sAM\sMST · start with 90%$/);
    // Leave 15:00Z in Chicago (CST, UTC-6) and arrive 21:00Z in Los Angeles (PST, UTC-8): 9:00 AM CST + 6 h = 3:00 PM CST = 1:00 PM PST.
    expect(m.sub).toMatch(/9:00\sAM\sCST/);
    expect(m.totals.find((t) => t.label === "Arrive")?.value).toMatch(/1:00\sPM\sPST/);
  });
  it("shows how long an added stop lasts and drops an unchanged battery line", () => {
    const m = buildReceiptModel({ ...R, rows: [{ kind: "stop", name: "Stop · Baker area", dur_s: 1800, from_soc: 60, to_soc: 60 }, { kind: "stop", name: "Stop · Baker area", from_soc: 60, to_soc: 58 }] }, o);
    expect(m.lines[0].right).toBe("30 min");
    expect(m.lines[0].subRight).toBe("");
    expect(m.lines[1].right).toBe("");
    expect(m.lines[1].subRight).toBe("60% → 58%");
  });
  it("shows a leg that rounds to nothing as under one rounding step", () => {
    const m = buildReceiptModel({ ...R, rows: [{ kind: "drive", from: "A area", to: "B area", dist_m: 0, dur_s: 600, from_soc: 90, to_soc: 88, rounded: true }] }, o);
    expect(m.lines[0].title).toBe("DRIVE · < 5 mi");
    expect(buildReceiptModel({ ...R, rows: [{ kind: "drive", from: "A", to: "B", dist_m: 0, dur_s: 600, from_soc: 90, to_soc: 88, rounded: true }] }, { ...o, unit: "km" }).lines[0].title).toBe("DRIVE · < 5 km");
  });
});

describe("receiptPossible", () => {
  it("is true for a one-day plan with its route line", () => {
    expect(receiptPossible({ Routes: [{ Geometry: "abc" }] })).toBe(true);
    expect(receiptPossible({ Routes: [{ Geometry: "abc", GeometryPrecision: 6 }] })).toBe(true);
  });
  it("is false where the server answers 409", () => {
    expect(receiptPossible({ kind: "multiday", days: [{ Routes: [{ Geometry: "abc" }] }] })).toBe(false);
    expect(receiptPossible({ Routes: [{ TotalDriveDistanceMeters: 5 }] })).toBe(false);
    expect(receiptPossible({ Routes: [{ Geometry: "" }] })).toBe(false);
    expect(receiptPossible({ Routes: [{ Geometry: "abc", GeometryPrecision: 5 }] })).toBe(false);
    expect(receiptPossible({ Routes: [] })).toBe(false);
    expect(receiptPossible(null)).toBe(false);
  });
});
