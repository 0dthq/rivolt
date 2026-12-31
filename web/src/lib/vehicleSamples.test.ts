import { describe, expect, it } from "vitest";
import type { Sample } from "./api";
import { forVehicle, secondsUpTo, upToLastSeen } from "./vehicleSamples";

const s = (VehicleID: string, n: number) => ({ VehicleID, At: `2026-01-01T00:00:${String(n).padStart(2, "0")}Z` }) as Sample;

describe("forVehicle", () => {
  const mixed = [s("A", 1), s("B", 2), s("A", 3), s("B", 4)];
  it("keeps only the drive's own vehicle, in order", () => {
    expect(forVehicle(mixed, "A").map((x) => x.At.slice(17, 19))).toEqual(["01", "03"]);
  });
  it("never blanks the page when nothing matches or the id is missing", () => {
    expect(forVehicle(mixed, "Z")).toBe(mixed);
    expect(forVehicle(mixed, "")).toBe(mixed);
  });
});

describe("a drive whose truck is out of signal", () => {
  const T = Date.parse("2026-11-20T09:13:00Z");
  const row = (sec: number) => ({ At: new Date(T + sec * 1000).toISOString(), VehicleID: "v1" }) as Sample;
  // Rivian's re-sent snapshots are stored too, under new times: they are not the drive.
  it("ends its samples at the time it was last seen, so a graph ends where the card says", () => {
    const got = upToLastSeen([row(-60), row(0), row(8), row(200), row(2400)], T);
    expect(got.map((p) => Date.parse(p.At))).toEqual([T - 60_000, T, T]);
  });
  it("leaves a truck in signal as it was", () => {
    const rows = [row(0), row(200)];
    expect(upToLastSeen(rows, null)).toBe(rows);
  });
  it("counts the drive's time up to there", () => {
    expect(secondsUpTo(3000, T - 600_000, T)).toBe(600);
    expect(secondsUpTo(500, T - 600_000, T)).toBe(500);
    expect(secondsUpTo(3000, T - 600_000, null)).toBe(3000);
  });
});
