import { afterEach, describe, expect, it } from "vitest";
import { shellWanted } from "./shellWanted";
import { rememberAppSeen } from "./theme";

describe("shellWanted", () => {
  afterEach(() => window.localStorage.clear());

  it("is wanted on the app's own addresses", () => {
    for (const p of ["/drives", "/drives/abc", "/trips/plan", "/activity/trips/1", "/settings"]) expect(shellWanted(p), p).toBe(true);
  });

  it("is not wanted on public pages", () => {
    for (const p of ["/login", "/signup", "/demo", "/demo/drives", "/s", "/lease-calculator", "/admin", "/driver-account", "/truckx"]) expect(shellWanted(p), p).toBe(false);
  });

  it("is wanted at / only in a browser that has had the app", () => {
    expect(shellWanted("/")).toBe(false);
    rememberAppSeen();
    expect(shellWanted("/")).toBe(true);
  });
});
