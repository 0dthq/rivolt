import { describe, expect, it } from "vitest";
import { activeTab, buildTabs } from "./tabs";

const base = { tripPlannerEnabled: true, isAdmin: false, liveAvailable: true };

describe("buildTabs", () => {
  it("orders Now · Activity · Money · Plan · Truck", () => {
    expect(buildTabs(base).map((t) => t.label)).toEqual(["Now", "Activity", "Money", "Plan", "Truck"]);
  });

  it("drops Plan when the trip planner flag is off", () => {
    expect(buildTabs({ ...base, tripPlannerEnabled: false }).map((t) => t.key)).toEqual([
      "now",
      "activity",
      "money",
      "truck",
    ]);
  });

  it("Truck has no Settings under it (the account's circle is the one way in); Admin only for admins", () => {
    const truck = (isAdmin: boolean) => buildTabs({ ...base, isAdmin }).find((t) => t.key === "truck")!;
    expect(truck(false).subs).toEqual([]);
    expect(truck(true).subs.map((s) => s.to)).toEqual(["/truck", "/admin"]);
  });

  it("Now and Activity have no sub-nav (one nav row; Live is linked from the Now card)", () => {
    const tabs = buildTabs(base);
    expect(tabs.find((t) => t.key === "now")!.subs).toEqual([]);
    expect(tabs.find((t) => t.key === "activity")!.subs).toEqual([]);
  });
});

describe("activeTab", () => {
  const tabs = buildTabs({ ...base, isAdmin: true });
  it.each([
    ["/", "now"],
    ["/live", "now"],
    ["/drives", "activity"],
    ["/drives/live_x_d_1", "activity"],
    ["/charges/abc", "activity"],
    ["/money", "money"],
    ["/trips/plan", "plan"],
    ["/truck", "truck"],
    ["/admin", "truck"],
  ])("%s → %s", (path, key) => {
    expect(activeTab(tabs, path)?.key).toBe(key);
  });

  it("Settings belongs to no tab", () => {
    expect(activeTab(tabs, "/settings")).toBeUndefined();
    expect(activeTab(buildTabs({ ...base, base: "/demo" }), "/demo/settings")).toBeUndefined();
  });

  it("matches / exactly and ignores lookalike prefixes", () => {
    expect(activeTab(tabs, "/nope")).toBeUndefined();
    expect(activeTab(tabs, "/moneybags")).toBeUndefined();
  });

  it("prefixes every route with the shell base for the demo and keeps the active tab logic", () => {
    const tabs = buildTabs({ ...base, base: "/demo" });
    expect(tabs.map((t) => t.to)).toEqual(["/demo", "/demo/activity", "/demo/money", "/demo/trips/plan", "/demo/truck"]);
    expect(tabs.find((t) => t.key === "truck")!.subs).toEqual([]);
    expect(activeTab(tabs, "/demo")?.key).toBe("now");
    expect(activeTab(tabs, "/demo/drives/abc")?.key).toBe("activity");
    expect(activeTab(tabs, "/demo/charges/abc")?.key).toBe("activity");
    expect(activeTab(tabs, "/demo/truck")?.key).toBe("truck");
    expect(activeTab(tabs, "/demo/trips/plan")?.key).toBe("plan");
  });
});
