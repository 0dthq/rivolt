import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { SOURCES, addedSummary, doneBanner, importFailure, importSourceLabel, limitError, skipLabel, undoWarning, warningText, batterySpan } from "./historyImport";

describe("history import copy", () => {
  it("says what was added and what undo removes", () => {
    expect(addedSummary(1, 2)).toBe("Added 1 drive, 2 charges.");
    expect(undoWarning(12, 1)).toBe("This removes 12 drives and 1 charge. Notes or tags you added to them go too.");
  });
  it("holds each source to its own file limits", () => {
    const by = (id: string) => SOURCES.find((s) => s.id === id)!;
    const MB = 1024 * 1024;
    // ElectraFi: months of files, well over the other apps' 4 files and 50 MB.
    expect(limitError(by("electrafi"), Array(12).fill(60 * MB))).toBe("");
    expect(limitError(by("electrafi"), [600 * MB, 600 * MB])).toMatch(/over 1 GB together/);
    expect(limitError(by("tezlab"), [51 * MB])).toBe("A file is over 50 MB.");
    expect(limitError(by("tezlab"), [1, 1, 1, 1, 1])).toBe("Add at most 4 files.");
  });
  it("labels skip reasons and warnings", () => {
    expect(skipLabel("overlaps_live")).toBe("already recorded by your vehicle");
    expect(skipLabel("odd_one")).toBe("odd one");
    expect(warningText("ambiguous_local_times")).toMatch(/clocks change/);
    expect(warningText("unknown")).toBe("");
  });
  it("shows header names only for unrecognized files", () => {
    const f = importFailure(new ApiError(422, { error: "x", code: "unknown_columns", header: ["a", "b"] }));
    expect(f.header).toEqual(["a", "b"]);
  });
  it("names the expected columns when the server does", () => {
    const f = importFailure(new ApiError(422, { error: "We need for drives: start time", code: "unknown_columns", header: ["a"] }));
    expect(f.text).toBe("We need for drives: start time");
    expect(importFailure(new ApiError(422, { code: "unknown_columns" })).text).toMatch(/don't recognize/);
  });
  it("a stopped commit carries its import id", () => {
    expect(importFailure(new ApiError(500, { error: "x", code: "stopped", id: "i1" })).importID).toBe("i1");
  });
  it("says another import is running on a 429 in_progress", () => {
    const e = new ApiError(429, { error: "x", code: "in_progress" });
    e.retryAfter = 10;
    expect(importFailure(e).text).toMatch(/Another import .* running.*10 seconds/);
  });
  it("maps codes, and carries what the file does not say", () => {
    expect(importFailure(new ApiError(409, { error: "x", code: "preview_stale" })).text).toMatch(/changed/);
    const n = importFailure(new ApiError(422, { error: "x", code: "need_choice", need: ["distance_unit"] }));
    expect(n.need).toEqual(["distance_unit"]);
    expect(importFailure(new ApiError(429, { code: "rate_limited" })).text).toMatch(/Too many/);
  });
});

describe("a stopped commit with no id", () => {
  it("says the outcome is unknown and points at Imports", () => {
    const f = importFailure(new ApiError(500, { error: "x", code: "stopped" }));
    expect(f.importID).toBeUndefined();
    expect(f.text).toMatch(/cannot tell whether the import went through/);
  });
});

describe("doneBanner", () => {
  it("says Added until the import is undone, then Removed", () => {
    expect(doneBanner({ drives: 60, charges: 20 })).toEqual({ text: "Added 60 drives, 20 charges.", undone: false });
    expect(doneBanner({ drives: 60, charges: 20 }, "2026-11-12T16:00:00Z")).toEqual({ text: "Removed 60 drives, 20 charges.", undone: true });
  });
});

describe("importSourceLabel", () => {
  it("names every batch source the server writes, and falls back to the raw name", () => {
    expect(importSourceLabel("electrafi_import")).toBe("ElectraFi");
    expect(importSourceLabel("tezlab_import")).toBe("TezLab");
    expect(importSourceLabel("abrp_import")).toBe("A Better Routeplanner");
    expect(importSourceLabel("rivnly_import")).toBe("Rivnly");
    expect(importSourceLabel("tezlab")).toBe("TezLab");
    expect(importSourceLabel("other_import")).toBe("other_import");
  });
});

// A file with no battery columns stores zeros: that is "not known", not an empty battery.
describe("batterySpan", () => {
  it("says nothing when neither end is known", () => {
    expect(batterySpan(0, 0)).toBe("");
  });
  it("shows only what is known", () => {
    expect(batterySpan(80.4, 74)).toBe("80% to 74%");
    expect(batterySpan(30, 80, "→")).toBe("30→80%");
    expect(batterySpan(0, 55)).toBe("to 55%");
    expect(batterySpan(80, 0, "→")).toBe("from 80%");
  });
});
