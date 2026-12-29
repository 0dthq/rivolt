import { describe, expect, it } from "vitest";
import { whyStopLine, type WhyPoint } from "./whyStop";

const at = (arrive: number, depart: number, name: string, source?: string): WhyPoint => ({ arrive, depart, name, source });
const end = (arrive: number) => at(arrive, arrive, "Fairview");

describe("why a charging stop is there", () => {
  it.each([
    ["not reached without it", [at(14, 68, "A"), end(30)], "Without charging here you wouldn't reach Fairview."],
    ["reached with little", [at(14, 40, "A"), end(30)], "Without charging here you'd reach Fairview with 4%."],
    ["a point below nothing", [at(10, 40, "A"), end(29)], "Without charging here you wouldn't reach Fairview."],
    ["rounded figures at nothing: too close to call", [at(10, 40, "A"), end(30)], null],
    ["a shade above nothing is not 'wouldn't reach'", [at(10, 40, "A"), end(30.2)], "Without charging here you'd reach Fairview with under 1%."],
    ["plenty left: it does not say why", [at(14, 24, "A"), end(30)], null],
    ["the next charger, past a place that does not charge", [at(14, 68, "A"), at(40, 40, "Mine", "via"), at(12, 60, "Ridgeway"), end(30)], "Without charging here you wouldn't reach Ridgeway."],
    ["the person's own stop", [at(14, 68, "A", "via"), end(30)], "You added this stop."],
    ["no arrival figure here", [at(0, 68, "A"), end(30)], null],
    ["a place on the way with no departure figure", [at(14, 68, "A"), at(40, 0, "B"), end(30)], null],
    ["ten or more at the next charger", [at(14, 24, "A"), at(22, 60, "B"), end(30)], null],
    ["corrected lower, not reached by either", [at(14, 68, "A"), { ...end(30), corrected: 20 }], "Without charging here you wouldn't reach Fairview."],
    ["corrected differs: no percentage", [at(14, 29, "A"), { ...end(23), corrected: 13 }], null],
    ["corrected higher reaches it: not 'wouldn't'", [at(14, 40, "A"), { ...end(20), corrected: 30 }], null],
    ["corrected lower here, dropped out further on: no percentage", [{ ...at(14, 40, "A"), corrected: 2.6 }, { ...end(30), corrected: 30 }], null],
    ["corrected higher here reaches it: not 'wouldn't'", [{ ...at(14, 48, "A"), corrected: 21.6 }, { ...end(30), corrected: 30 }], null],
    ["corrected here, not reached by either", [{ ...at(14, 68, "A"), corrected: 10 }, end(30)], "Without charging here you wouldn't reach Fairview."],
    ["corrected the same to the point", [at(14, 40, "A"), { ...end(30), corrected: 30.4 }], "Without charging here you'd reach Fairview with 4%."],
    ["no arrival figure for the next place", [at(14, 68, "A"), end(0)], null],
    ["no charge here", [at(40, 40, "A"), end(30)], null],
  ])("%s", (_, points, line) => {
    expect(whyStopLine(points as WhyPoint[], 0)).toBe(line);
  });
});
