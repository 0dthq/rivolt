import { afterEach, describe, expect, it, vi } from "vitest";
import { backend } from "./api";

const answer = (rows: { ID: string }[], older?: string) =>
  new Response(JSON.stringify(rows), { status: 200, headers: older ? { "X-Older-Before": older } : {} });

afterEach(() => vi.unstubAllGlobals());

describe("the whole drive and charge lists", () => {
  it("reads on until the server names nothing older, dropping the rows two pages share", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(answer([{ ID: "c" }, { ID: "b" }], "2022-01-01T00:00:00.000001Z"))
      .mockResolvedValueOnce(answer([{ ID: "b" }, { ID: "a" }]));
    vi.stubGlobal("fetch", fetch);
    expect((await backend.allDrives({ slim: true })).map((d) => d.ID)).toEqual(["c", "b", "a"]);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      "/api/drives?limit=5000&slim=1",
      "/api/drives?limit=5000&slim=1&before=2022-01-01T00%3A00%3A00.000001Z",
    ]);
  });
  it("is one request for a history shorter than a page", async () => {
    const fetch = vi.fn().mockResolvedValue(answer([{ ID: "a" }]));
    vi.stubGlobal("fetch", fetch);
    expect(await backend.allCharges()).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("stops if a page brings nothing new", async () => {
    const fetch = vi.fn().mockImplementation(async () => answer([{ ID: "a" }], "2022-01-01T00:00:00Z"));
    vi.stubGlobal("fetch", fetch);
    expect(await backend.allCharges()).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
