import { describe, expect, it } from "vitest";
import type { SavedTripInputs } from "../lib/api";
import { multiDayFirst, shareableTripName, shortPlace, suggestedTripName, tripSubtitle, tripTag } from "./tripSubtitle";

const pt = (label: string, lat: number, lon: number) => ({ label, lat, lon });
const home = pt("Rose Bowl parking (sample)", 34.16, -118.17);
const hotel = pt("Las Vegas hotel (sample)", 36.17, -115.14);
const inp = (extra: Partial<SavedTripInputs>): SavedTripInputs => ({ origin: home, destination: home, extra_stops: [], ...extra }) as SavedTripInputs;

describe("tripSubtitle", () => {
  it("keeps a single day as origin → end", () => {
    expect(tripSubtitle(inp({ destination: pt("Las Vegas, NV", 36, -115) }))).toBe("Rose Bowl parking (sample) → Las Vegas, NV");
  });
  it("reads a round trip as there-and-back, not the same place twice", () => {
    expect(tripSubtitle(inp({ extra_stops: [hotel], overnight_flags: [true] }))).toBe("Rose Bowl parking ↔ Las Vegas hotel · 2 days");
  });
  it("says how many overnights when there are several, and where for one-way trips", () => {
    expect(tripSubtitle(inp({ destination: pt("Denver", 39, -104), extra_stops: [pt("Des Moines", 41, -93)], overnight_flags: [true] }))).toBe(
      "Rose Bowl parking → Denver · 2 days · overnight in Des Moines",
    );
    expect(tripSubtitle(inp({ destination: pt("Denver", 39, -104), extra_stops: [pt("A", 1, 1), pt("B", 2, 2)], overnight_flags: [true, true] }))).toBe(
      "Rose Bowl parking → Denver · 3 days · 2 overnights",
    );
  });
  it("falls back to a round trip line when the far stop is the start", () => {
    expect(tripSubtitle(inp({ extra_stops: [pt("Rose Bowl parking", 34.1601, -118.1701)], overnight_flags: [true] }))).toBe("Rose Bowl parking round trip · 2 days");
  });
});

describe("tripTag and ordering", () => {
  it("tags a hotel night and puts multi-day samples first", () => {
    const multi = inp({ extra_stops: [hotel], overnight_flags: [true] });
    const single = inp({ destination: pt("X", 1, 1) });
    expect(tripTag(multi)).toBe("2 days · hotel night");
    expect(tripTag(single)).toBeNull();
    expect(multiDayFirst([{ inputs: single, id: "a" }, { inputs: multi, id: "b" }, { inputs: single, id: "c" }]).map((t) => t.id)).toEqual(["b", "a", "c"]);
  });
});

describe("shortPlace", () => {
  it("keeps the first part of a geocoder address and names the truck's position", () => {
    expect(shortPlace("1 Ferry Building, San Francisco, California, United States")).toBe("1 Ferry Building");
    expect(shortPlace("Parked truck, last seen 3 d ago")).toBe("Truck");
    expect(shortPlace("Parked truck")).toBe("Truck");
    expect(shortPlace("Current vehicle position")).toBe("Truck");
    expect(shortPlace("Rose Bowl parking (sample)")).toBe("Rose Bowl parking");
    expect(shortPlace(undefined)).toBe("");
  });
});

describe("shareableTripName", () => {
  const street = inp({ origin: pt("12 Sample St, Springfield", 40, -100), destination: pt("Pine Hollow, Kansas", 39, -99) });
  it("keeps a name the user made", () => {
    expect(shareableTripName("Desert weekend", street)).toBe("Desert weekend");
    expect(shareableTripName("Pine Hollow loop", street)).toBe("Pine Hollow loop");
  });
  it("leaves out the app's own name, and any name that still holds a picked address", () => {
    expect(suggestedTripName("12 Sample St, Springfield", "Pine Hollow, Kansas", 1)).toBe("12 Sample St to Pine Hollow");
    for (const n of ["12 Sample St to Pine Hollow", "12 sample st weekend"]) expect(shareableTripName(n, street)).toBe("");
    const towns = inp({ origin: pt("Oakfield, Kansas", 38, -98), destination: pt("Pine Hollow, Kansas", 39, -99) });
    expect(shareableTripName("Oakfield to Pine Hollow", towns)).toBe("");
  });
  // The same cases as in the iPhone app's SavedTripLogic tests.
  const moved = inp({ origin: pt("Pueblo, Colorado", 38, -104), destination: pt("Walsenburg, Colorado", 37, -104) });
  it("leaves out a suggestion that kept an address the trip no longer has", () => {
    for (const n of ["12 Example Street to Walsenburg", "To 12 Example Street", "12 Example Street round trip", "12 Example Street to Walsenburg · 2 days", " 12 Example Street round trip ", "12 Example Street round trip 2", "12 Example Street round trip (2)", "½ Example Lane to Walsenburg"]) expect(shareableTripName(n, moved)).toBe("");
    for (const n of ["Quarry weekend 2026", "Walsenburg to the quarry", "Quarry · 3 days"]) expect(shareableTripName(n, moved)).toBe(n);
  });
  it("leaves out the iPhone app's suggestions, also cut at 60 characters", () => {
    expect(shareableTripName("To Walsenburg", moved)).toBe("");
    const long = "12 Example Street at the corner of the Very Long Avenue Building, Pueblo";
    const cut = `${shortPlace(long)} to Walsenburg`.slice(0, 60);
    expect(cut).not.toMatch(/ to /);
    expect(shareableTripName(cut, moved)).toBe("");
    expect(shareableTripName(`${cut.trim()} `, inp({ origin: pt(long, 38, -104), destination: moved.destination }))).toBe("");
  });
});
