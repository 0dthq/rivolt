import { afterEach, describe, expect, it, vi } from "vitest";
import { importFailure } from "./historyImport";
import { importApi } from "./importApi";

const choices = { source: "electrafi", vehicleID: "v", tz: "UTC" } as never;
const file = new File(["x"], "a.csv");

// The server's stream, one event a line, ending where the list ends.
const stream = (...events: object[]) => vi.stubGlobal("fetch", vi.fn(async () => new Response(events.map((e) => JSON.stringify(e) + "\n").join(""), { status: 200 })));
const commit = () => importApi.importCommit([file], choices, "");
const said = async () => importFailure(await commit().catch((e: unknown) => e)).text;

afterEach(() => vi.unstubAllGlobals());

describe("an ElectraFi import's stream", () => {
  it("does not say nothing was imported when it ends early after a file failed", async () => {
    stream({ event: "file_done", result: { Drives: 1, Charges: 0 } }, { event: "error", file: "b.csv", error: "bad row" });
    expect(await said()).toMatch(/^We lost the connection/);
  });
  it("says nothing was imported when the server ends with every file failed", async () => {
    stream({ event: "error", file: "a.csv", error: "bad row" }, { event: "error", error: "a.csv: bad row" });
    expect(await said()).toBe("Nothing was imported. a.csv: bad row");
  });
  it("adds up what came in and names what was left out", async () => {
    stream({ event: "error", file: "b.csv", error: "bad row" }, { event: "done", files: [{ Drives: 2, Charges: 1 }], error: "b.csv: bad row" });
    expect(await commit()).toEqual({ drives: 2, charges: 1, failed: "b.csv: bad row" });
  });
});

describe("a time zone the server does not know", () => {
  it("is named, with what to type instead", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: "bad_tz", error: "invalid tz" }), { status: 400 })));
    const err = await importApi.importPreview([file], choices).catch((e: unknown) => e);
    expect(importFailure(err).text).toBe("We don't know that time zone. Use a name like America/Chicago.");
  });
});
