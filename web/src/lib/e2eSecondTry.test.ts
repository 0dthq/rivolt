import { describe, expect, it } from "vitest";
// @ts-expect-error: a CI script written as plain ESM
import { added, check } from "../../scripts/e2e-second-try.mjs";

const entry = { file: "a.pw.ts", title: "known", cause: "cause not known yet" };
const report = (...tests: [string, string][]) => ({
  suites: [{ file: "a.pw.ts", suites: [{ specs: tests.map(([title, status]) => ({ title, tests: [{ status }] })) }] }],
});

describe("a pass on the second try", () => {
  it("is refused for a test that is not on the list, and named for one that is", () => {
    expect(check([report(["known", "flaky"], ["new", "flaky"], ["fine", "expected"])], [entry])).toEqual({
      unlisted: ["a.pw.ts › new"],
      listed: ["a.pw.ts › known"],
    });
  });
  it("tells apart two tests that differ only in their describe block", () => {
    const test = { title: "same", tests: [{ status: "flaky" }] };
    const two = { suites: [{ file: "a.pw.ts", suites: [{ title: "phone", specs: [test] }, { title: "desktop", specs: [test] }] }] };
    expect(check([two], [{ file: "a.pw.ts", title: "phone › same" }])).toEqual({ unlisted: ["a.pw.ts › desktop › same"], listed: ["a.pw.ts › phone › same"] });
  });
  it("lets the list only get shorter", () => {
    expect(added([entry], [])).toEqual([]);
    expect(added([entry], [entry, { ...entry, title: "new" }])).toEqual(["a.pw.ts › new"]);
  });
});
