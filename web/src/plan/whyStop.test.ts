import { describe, expect, it } from "vitest";
import { whyStopLine, type WhyPoint } from "./whyStop";

const at = (arrive: number, depart: number, name: string, source?: string): WhyPoint => ({ arrive, depart, name, source });
const end = (arrive: number) => at(arrive, arrive, "Fairview");

describe("why a charging stop is there", () => {
  it.each([
    ["not reached without it", [at(14, 68, "A"), end(30)], "Without charging here you wouldn't reach Fairview."],
    ["reached with little", [at(14, 40, "A"), end(30)], "Without charging here you'd reach Fairview with 4%."],
    ["exactly nothing left", [at(10, 40, "A"), end(30)], "Without charging here you wouldn't reach Fairview."],
    ["a shade above nothing is not 'wouldn't reach'", [at(10, 40, "A"), end(30.2)], "Without charging here you'd reach Fairview with under 1%."],
    ["plenty left: it does not say why", [at(14, 24, "A"), end(30)], null],
    ["the next charger, past a place that does not charge", [at(14, 68, "A"), at(40, 40, "Mine", "via"), at(12, 60, "Ridgeway"), end(30)], "Without charging here you wouldn't reach Ridgeway."],
    ["the person's own stop", [at(14, 68, "A", "via"), end(30)], "You added this stop."],
    ["the night's charge", [at(14, 90, "A", "overnight"), end(30)], "Overnight charge."],
    ["no arrival figure for the next place", [at(14, 68, "A"), end(0)], null],
    ["no charge here", [at(40, 40, "A"), end(30)], null],
  ])("%s", (_, points, line) => {
    expect(whyStopLine(points as WhyPoint[], 0)).toBe(line);
  });
  it("takes the person's target as the measure", () => {
    const points = [at(14, 29, "A"), end(30)];
    expect(whyStopLine(points, 0)).toBeNull();
    expect(whyStopLine(points, 0, 20)).toBe("Without charging here you'd reach Fairview with 15%.");
  });
});
