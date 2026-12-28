import { describe, expect, it } from "vitest";
import { SERVICE_PROBLEMS } from "../../e2e/service-fixture";
import { serviceImages } from "./serviceImages";
import { chartPicks, hintOf, INDEPENDENT, NOT_A_DIAGNOSIS, reportText, stopLines, workedText, type ProblemStop } from "./serviceReport";

const by = (id: string) => SERVICE_PROBLEMS.stops.find((s) => s.id === id)!;
const [a, b, home, restart] = [by("p-a"), by("p-b"), by("p-home"), by("p-home-restart")];
const truck = { software: "2099.1.0", odometer: "12,345 mi" };

describe("service report", () => {
  it("says what happened at each stop in its own time zone", () => {
    expect(stopLines(a)).toEqual([
      "10:05 AM: at least 2 plug-ins added nothing. The charger reported an error.",
      "10:26 AM: charging ended after 13 minutes at 51%, running at 148 kW. The charger reported an error.",
    ]);
    expect(stopLines(b)).toEqual(["12:41 PM: power fell from 172 to 31 kW at 42% and stayed low."]);
    expect(workedText(a)).toBe("Worked next: 10:35 AM, at the same place, 41 kWh, up to 180 kW.");
    expect(workedText(b)).toBe("Worked next: Oct 6, 2026, 10:00 AM, at another stop (Example Charging), 55 kWh, up to 205 kW.");
    expect(workedText({ ...b, worked: null })).toBe("No later session that worked is recorded.");
  });

  it("hints at the truck or the charger, never more", () => {
    expect(hintOf([a, b])).toMatchObject({ code: "several_sites", text: "This happened at 2 different places, so it may be the truck." });
    expect(hintOf([a, b, home]).text).toContain("3 different places, home included");
    expect(hintOf([a, { ...a, id: "x" }])).toMatchObject({ code: "one_site", text: "This only happened at one place, so it may be that charger. 3 other sessions there went through." });
    expect(hintOf([a]).code).toBe("one_stop");
    expect(hintOf([]).code).toBe("none");
    expect(hintOf([a, b, { ...a, site: 0 }]).text).toContain("1 stop had no place recorded and isn't counted.");
    expect(hintOf([{ ...a, site: 0 }, { ...b, site: 0 }]).code).toBe("unplaced");
    // A payment that failed elsewhere doesn't make it two places.
    const paid: ProblemStop = { ...b, events: [{ ...b.events[0], state: "charging_payment_error" }] };
    expect(hintOf([a, paid]).code).toBe("one_stop");
  });

  it("writes only the picked stops, oldest first, with what isn't known", () => {
    const t = reportText([home, a], truck);
    expect(t.indexOf("Example Charging, Exampleton area")).toBeLessThan(t.indexOf(", Home"));
    expect(t).not.toContain("Sampleville");
    expect(t).not.toContain("VIN");
    expect(t).toContain("Software now: 2099.1.0");
    expect(t).toContain(NOT_A_DIAGNOSIS);
    expect(t).toContain(INDEPENDENT);
  });

  it("makes at most three pictures: the list, then the clearest charts", () => {
    expect(serviceImages([a, b, home]).map((i) => i.name)).toEqual(["charging-1-list.jpg", "charging-2-power.jpg", "charging-3-power.jpg"]);
    expect(chartPicks([a, b], 2).map((c) => c.trace.charge_id)).toEqual(["b1", "a3"]);
    expect(serviceImages([restart])).toHaveLength(1);
    expect(serviceImages(Array.from({ length: 9 }, () => b))).toHaveLength(3);
    expect(serviceImages([])).toEqual([]);
  });
});
