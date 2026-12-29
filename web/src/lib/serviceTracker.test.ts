import { describe, expect, it } from "vitest";
import { SERVICE_TRACKER } from "../../e2e/service-tracker-fixture";
import { partNote, requestLine, sinceLines, sortVisits, trackerError, visitLines, visitTitle, warrantyText, type ProblemsSince, type ServiceVisit } from "./serviceTracker";

const tz = "America/Denver";
const [done, next] = SERVICE_TRACKER.visits;
const now = new Date(2026, 9, 20, 9);

describe("service tracker", () => {
  it("tells refused, not loaded and empty apart", () => {
    expect(partNote("refused", 0, "None.", "your warranty")).toBe("Rivian didn't share this with your account.");
    expect(partNote("failed", 0, "None.", "your warranty")).toBe("No answer from Rivian for your warranty. Refresh to try again.");
    expect(partNote("ok", 0, "None.", "your warranty")).toBe("None.", "your warranty");
    expect(partNote("ok", 2, "None.", "your warranty")).toBeNull();
  });

  it("puts open visits first, soonest first, one without a time last", () => {
    const later: ServiceVisit = { ...next, starts_at: "2026-11-02T16:00:00Z" };
    const unset: ServiceVisit = { ...next, starts_at: null };
    const older: ServiceVisit = { ...done, completed_at: "2026-01-06T22:00:00Z" };
    expect(sortVisits([older, unset, done, later, next])).toEqual([next, later, unset, done, older]);
  });

  it("describes a visit with only what Rivian gave", () => {
    expect(visitLines(next, tz)).toEqual(["Service center visit", "Oct 26, 2026, 10:00 AM to 11:00 AM MDT", "Estimate waiting for your approval", "Estimate total: $184.50"]);
    expect(visitLines(done, tz)).toEqual(["Service center visit", "Completed Sep 6, 2026"]);
    const bare: ServiceVisit = { kind: "", starts_at: null, ends_at: null, completed_at: null, location: "", status: "", estimate_total: null };
    expect([visitTitle(bare), ...visitLines(bare, tz)]).toEqual(["Service visit", "No appointment time given"]);
    expect(visitLines({ ...next, estimate_total: null }, tz)).toContain("No estimate total yet");
    expect(visitLines({ ...next, estimate_state: "refused", estimate_total: null }, tz)).toContain("Rivian didn't share the estimate with your account");
    // A visit that ends on another day shows its start only.
    expect(visitLines({ ...next, ends_at: "2026-10-28T17:00:00Z" }, tz)[1]).toBe("Oct 26, 2026, 10:00 AM MDT");
    expect(requestLine(SERVICE_TRACKER.requests[0], tz)).toBe("Sent Oct 17, 2026. Scheduled");
    expect(requestLine({ title: "", created_at: null, status: "new_word" }, tz)).toBe("");
  });

  it("works out what is left of a warranty", () => {
    const w = { name: "Comprehensive", active: true, ends_on: "2029-01-25", miles: 60000 };
    expect(warrantyText(w, 21500, "mi", now)).toEqual({ ends: "Until Jan 25, 2029 or 60,000 mi, whichever comes first", left: "2 years 3 months and 38,500 mi left" });
    expect(warrantyText(w, 0, "mi", now).left).toBe("2 years 3 months left"); // no odometer: no distance claimed
    expect(warrantyText({ ...w, miles: 100 }, 0, "km", now).ends).toContain("161 km");
    expect(warrantyText({ ...w, ends_on: "2026-11-05" }, 0, "mi", now).left).toBe("less than a month left");
    expect(warrantyText({ ...w, ends_on: "2026-10-20" }, 0, "mi", now).left).toBe("less than a month left");
    expect(warrantyText({ ...w, ends_on: "2026-10-19" }, 0, "mi", now).left).toBe("Past its end");
    expect(warrantyText(w, 60001, "mi", now).left).toBe("Past its end");
    expect(warrantyText({ ...w, active: false }, 0, "mi", now).left).toBe("Not active");
    expect(warrantyText({ name: "Tires", active: null, miles: null }, 100, "mi", now)).toEqual({ ends: "No end given", left: "" });
  });

  it("says whether the same problem came back, and when it can't tell", () => {
    const s = SERVICE_TRACKER.since!;
    expect(sinceLines(s)).toEqual([
      "Recorded again: plug-ins that added nothing (fast charging), at 1 stop since and 2 before.",
      "Not recorded again: sharp drops in power (fast charging), at 1 stop before.",
      "6 fast charges and 14 slower charges added energy since.",
    ]);
    const home: ProblemsSince = { ...s, fast_charges: 0, other_charges: 3 };
    expect(sinceLines(home)[1]).toBe("Can't tell yet: sharp drops in power (fast charging), at 1 stop before. No fast charge since.");
    expect(sinceLines({ ...s, fast_charges: 0, other_charges: 0, kinds: [s.kinds[1]] })).toEqual(["No charge has been recorded since, so there is nothing to compare yet."]);
    // Every plug-in since failed: that is a problem again, not nothing to compare.
    expect(sinceLines({ ...s, fast_charges: 0, other_charges: 0 })[0]).toContain("Recorded again");
    expect(sinceLines({ ...s, kinds: [{ kind: "error", fast: false, before: 0, after: 2 }] })[0]).toBe("New since the visit: errors while charging (slower charging), at 2 stops.");
    expect(sinceLines({ ...s, kinds: [] })[0]).toBe("No charging problems were recorded before or since.");
  });

  it("has words for each way the whole read fails", () => {
    expect(trackerError(409, "sign_in")).toContain("Sign in again");
    expect(trackerError(503, "paused")).toContain("paused");
    expect(trackerError(429, undefined)).toContain("Wait a minute");
    expect(trackerError(502, "unavailable")).toBe("Try again in a moment.");
  });
});
