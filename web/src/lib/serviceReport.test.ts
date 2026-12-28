import { describe, expect, it } from "vitest";
import { SERVICE_PROBLEMS } from "../../e2e/service-fixture";
import { paintImage, serviceImages } from "./serviceImages";
import { chartPicks, hintOf, INDEPENDENT, NOT_KNOWN, reportText, shortText, stopLines, summaryOf, workedText, type ProblemStop } from "./serviceReport";

const by = (id: string) => SERVICE_PROBLEMS.stops.find((s) => s.id === id)!;
const [a, b, home, restart] = [by("p-a"), by("p-b"), by("p-home"), by("p-home-restart")];
const truck = { software: "2099.1.0", odometer: "12,345 mi" };

// Every text the pictures draw.
function drawnText(stops: ProblemStop[]): string[] {
  const out: string[] = [];
  const g = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => {
      if (k === "fillText") return (s: string) => out.push(s);
      if (k === "measureText") return () => ({ width: 0 });
      return t[k] ?? (() => undefined);
    },
  }) as unknown as CanvasRenderingContext2D;
  const canvas = { getContext: () => g } as unknown as HTMLCanvasElement;
  for (const img of serviceImages(stops)) {
    out.push(img.name, img.alt);
    expect(paintImage(canvas, img)).toBe(true);
  }
  expect(out).toContain("Charging problems");
  expect(out.some((s) => s.startsWith("From the owner's own records"))).toBe(true);
  return out;
}

describe("service report", () => {
  it("says what happened at each stop in its own time zone", () => {
    expect(stopLines(a)).toEqual([
      "10:05 AM: at least 2 plug-ins added nothing. The charger reported an error.",
      "10:26 AM: charging ended after 13 minutes at 51%, running at 148 kW. The charger reported an error.",
    ]);
    expect(stopLines(b)).toEqual(["12:41 PM: power fell from 172 to 31 kW at 42% and was still low 19 minutes later."]);
    const drop = b.events[0];
    expect(stopLines({ ...b, events: [{ ...drop, minutes: 5, resumed: true }] })).toEqual(["12:41 PM: power fell from 172 to 31 kW at 42% for 5 minutes."]);
    const err = { ...drop, kind: "error" as const, text: "The charger reported an error" };
    expect(stopLines({ ...b, events: [err] })).toEqual(["12:41 PM: the charger reported an error at 42%."]);
    expect(stopLines({ ...b, events: [{ ...err, resumed: true }] })).toEqual(["12:41 PM: the charger reported an error at 42%, and charging went on."]);
    // In the order they happened, a cut-off before the failed plug-ins too.
    const [f1, f2, cut] = a.events;
    expect(stopLines({ ...a, events: [{ ...cut, at: a.started_at }, { ...f1, at: "2026-10-03T16:30:00Z" }, f2] })[0]).toContain("charging ended");
    expect(workedText(a)).toBe("Worked next: 10:35 AM, at the same place, 41 kWh, up to 180 kW.");
    expect(workedText(b)).toBe("Worked next: Oct 6, 2026, 10:00 AM, at another stop (Example Charging), 55 kWh, up to 205 kW.");
    expect(workedText({ ...b, worked: null })).toBe("No later session that worked is recorded.");
    // A session that worked in another zone is in its own time, and says so.
    expect(workedText({ ...b, worked: { ...b.worked!, tz: "America/Chicago" } })).toContain("Oct 6, 2026, 11:00 AM CDT, at another stop");
  });

  it("hints at the truck or the charger, never more", () => {
    const cutAtB: ProblemStop = { ...b, events: [{ ...a.events[2], charge_id: "b1" }] };
    expect(hintOf([a, cutAtB])).toMatchObject({
      code: "several_sites",
      text: "The same kind of problem (charging that ended early) was recorded at 2 different places, so it may be the truck.",
    });
    expect(hintOf([a, cutAtB, home]).text).toContain("at 3 different places, home included");
    expect(hintOf([a, { ...a, id: "x" }])).toMatchObject({
      code: "one_site",
      text: "These stops were all at one place, so it may be that charger. 3 other sessions there went through.",
    });
    expect(hintOf([a]).code).toBe("one_stop");
    expect(hintOf([]).code).toBe("none");
    // Different problems at different places are no pattern.
    expect(hintOf([home, b]).code).toBe("mixed");
    // A home session that was only stopped counts for nothing, and the text says so.
    const plain = hintOf([{ ...a, events: [a.events[2]] }, restart]);
    expect(plain.code).toBe("one_stop");
    expect(plain.text).toContain("1 home stop with no error isn't counted");
    // Neither does a stop with no place: one place and one unknown is not "one place".
    expect(hintOf([a, cutAtB, { ...a, site: 0 }]).text).toContain("1 stop had no place recorded and isn't counted.");
    expect(hintOf([a, { ...b, site: 0 }]).code).toBe("unclear");
    expect(hintOf([{ ...a, site: 0 }, { ...b, site: 0 }]).code).toBe("unclear");
    // Nor a failed payment.
    const paid: ProblemStop = { ...b, events: [{ ...b.events[0], state: "charging_payment_error" }] };
    expect(hintOf([a, paid]).code).toBe("one_stop");
    expect(hintOf([paid]).code).toBe("none");
  });

  it("opens with what the picked stops had, and nothing else", () => {
    expect(summaryOf([b])).toBe("Charging my Rivian had problems at 1 stop: sharp drops in power.");
    expect(summaryOf([a, b])).toBe("Charging my Rivian had problems at 2 stops: plug-ins that added nothing, charging that ended early, sharp drops in power.");
    expect(summaryOf([{ ...b, events: [{ ...b.events[0], kind: "failed", state: "charging_payment_error" }] }])).toBe("Charging my Rivian had problems at 1 stop: failed payments.");
  });

  it("writes only the picked stops, oldest first, with what isn't known", () => {
    const t = reportText([home, a], truck);
    expect(t.indexOf("Example Charging, Exampleton area")).toBeLessThan(t.indexOf(", Home"));
    expect(t).not.toContain("Sampleville");
    expect(t).not.toContain("VIN");
    expect(t).toContain("Software now: 2099.1.0");
    expect(t).toContain(NOT_KNOWN);
    expect(t).toContain(INDEPENDENT);
  });

  it("writes a short first message from the picked stops only", () => {
    expect(shortText([home, b, a], "R1S")).toBe(
      "Charging my R1S has had problems at 3 stops since Oct 3, 2026, at different places, including home. Plug-ins added nothing, charging ended early and power dropped sharply. Please find and fix the cause; I have dates, times and pictures.",
    );
    expect(shortText([b])).toBe("Charging my Rivian had a problem on Oct 5, 2026. Power dropped sharply. Please find and fix the cause; I have dates, times and pictures.");
    expect(shortText([home], "R2")).toContain("Charging my R2 had a problem on Oct 8, 2026, at home. Charging ended early.");
    expect(shortText([a, { ...a, id: "x" }])).toContain("since Oct 3, 2026, at the same place.");
    expect(shortText([a, { ...a, id: "x", site: 0 }])).toContain("since Oct 3, 2026. ");
    expect(shortText([home, { ...home, id: "x", site: 0, place: "unknown" }])).toContain(", including at home. ");
    expect(shortText([])).toBe("");
    // Every kind at once still fits a chat box, and no cause is guessed.
    const all: ProblemStop = {
      ...a,
      events: [...a.events, b.events[0], { ...b.events[0], kind: "error" }, { ...b.events[0], kind: "cut_off", state: "charging_payment_error" }],
    };
    const long = shortText([all, home, b, ...Array.from({ length: 20 }, () => home)], "R1T");
    expect(long).toContain("errors came up and payments failed.");
    expect(long.length).toBeLessThan(300);
    expect(long).not.toMatch(/may be|can also|failing|hint|diagnosis|pattern/i);
  });

  it("says what the picked problems cost and asks for them to be fixed", () => {
    const part = (stops: ProblemStop[]) => {
      const t = reportText(stops, truck);
      return t.slice(t.indexOf("WHAT THIS MEANS FOR ME"), t.indexOf("\n\nWHAT ISN'T KNOWN")).split("\n");
    };
    expect(part([a, b, home])).toEqual([
      "WHAT THIS MEANS FOR ME",
      "- When a plug-in adds nothing, I have to plug in again or move to another charger.",
      "- When charging ends early, I have to start it again and it takes longer.",
      "- When the power drops, charging slows down and I wait longer.",
      "- With problems at home, I can't count on the truck being charged in the morning.",
      "",
      "WHAT I'M ASKING FOR",
      "- Find the cause and fix it, so charging starts the first time, doesn't drop sharply in power and runs until I stop it or it reaches my limit.",
      "- Tell me what you fixed.",
    ]);
    // Only what is left switched on.
    expect(part([b])).toEqual([
      "WHAT THIS MEANS FOR ME",
      "- When the power drops, charging slows down and I wait longer.",
      "",
      "WHAT I'M ASKING FOR",
      "- Find the cause and fix it, so charging doesn't drop sharply in power.",
      "- Tell me what you fixed.",
    ]);
    const err: ProblemStop = { ...b, events: [{ ...b.events[0], kind: "error" }] };
    expect(part([err]).join("\n")).toContain("so charging goes on without errors.");
    // A failed payment is no fault of the truck's charging, at home too.
    const paid: ProblemStop = { ...home, events: [{ ...home.events[0], state: "charging_payment_error" }] };
    expect(part([paid])).toEqual([
      "WHAT THIS MEANS FOR ME",
      "- When a payment doesn't go through, I have to try again or use another charger.",
      "",
      "WHAT I'M ASKING FOR",
      "- Find out why payments didn't go through and fix that.",
      "- Tell me what you fixed.",
    ]);
  });

  it("joins two reasons as one sentence, on the page, in the description and in the picture", () => {
    const [f1, f2] = a.events;
    const two: ProblemStop = { ...a, events: [{ ...f1, text: "The charger isn't compatible" }, f2] };
    const line = "The charger isn't compatible; the charger reported an error.";
    expect(stopLines(two)[0]).toContain(line);
    expect(reportText([two], truck)).toContain(line);
    expect(drawnText([two]).join("\n")).toContain(line);
  });

  it("keeps the hint about the cause out of the description and the pictures", () => {
    const cutAtB: ProblemStop = { ...b, events: [{ ...a.events[2], charge_id: "b1" }] };
    const paid: ProblemStop = { ...b, events: [{ ...b.events[0], state: "charging_payment_error" }] };
    // Recorded as stopped, at home and away: the page's text for it also says what else can cause it.
    expect(stopLines(restart)[0]).toContain("Recorded as stopped, which a failing charger can also cause.");
    const away: ProblemStop = { ...b, events: [{ ...a.events[2], charge_id: "b1", state: "charging_user_stopped", text: restart.events[0].text }] };
    expect(reportText([restart, away], truck).match(/Recorded as stopped\./g)).toHaveLength(2);
    expect(drawnText([away]).filter((s) => s.includes("Recorded as stopped"))).toHaveLength(2);
    const cases: Record<string, ProblemStop[]> = {
      several_sites: [a, cutAtB, home, restart],
      one_site: [away, { ...away, id: "x" }],
      one_stop: [a],
      mixed: [home, b],
      unclear: [a, { ...b, site: 0 }],
      none: [paid],
    };
    for (const [code, stops] of Object.entries(cases)) {
      const hint = hintOf(stops);
      expect(hint.code).toBe(code);
      // The ask names "the cause" to be found, and guesses none.
      const sent = [reportText(stops, truck).replace("Find the cause and fix it", ""), ...drawnText(stops)].join("\n");
      expect(sent).not.toContain(hint.text);
      expect(sent).not.toMatch(/may be|can also|cause\b|failing|hint|diagnosis|pattern/i);
    }
  });

  it("makes at most three pictures: the list, then the clearest charts", () => {
    expect(serviceImages([a, b, home]).map((i) => i.name)).toEqual(["charging-1-list.jpg", "charging-2-power.jpg", "charging-3-power.jpg"]);
    expect(chartPicks([a, b], 2).map((c) => c.trace.charge_id)).toEqual(["b1", "a3"]);
    expect(serviceImages([restart])).toHaveLength(1);
    expect(serviceImages(Array.from({ length: 9 }, () => b))).toHaveLength(3);
    expect(serviceImages([])).toEqual([]);
  });
});
