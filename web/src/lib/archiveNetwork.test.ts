import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { archiveNetworkName } from "./archiveNetwork";
import { chargersLookup } from "./poi";

// Shared with the server (internal/dcfcrates.ArchiveNetworkName).
const file = path.join(__dirname, "../../../internal/dcfcrates/testdata/archive_networks.json");
const rows = JSON.parse(fs.readFileSync(file, "utf8")) as [string, string][];

describe("archiveNetworkName", () => {
  it("reads every archive value as the server does", () => {
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.map(([code]) => [code, archiveNetworkName(code)])).toEqual(rows);
  });
  it("is what a station read from the map tiles carries", () => {
    const base = { lat: 0, lon: 0, name: "Some Plaza", kind: "charging_station", distanceM: 0 };
    expect(chargersLookup.toPOI({ network: "FORD_CHARGE" }, base).network).toBe("Ford Charge");
    expect(chargersLookup.toPOI({}, base).network).toBeUndefined();
  });
});
