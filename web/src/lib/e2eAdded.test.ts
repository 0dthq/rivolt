import { describe, expect, it } from "vitest";
// @ts-expect-error: a CI script written as plain ESM
import { addedLines, seconds, words } from "../../scripts/e2e-added.mjs";

const diff = `diff --git a/web/e2e/a.pw.ts b/web/e2e/a.pw.ts
--- a/web/e2e/a.pw.ts
+++ b/web/e2e/a.pw.ts
@@ -3,0 +4,2 @@
+test("new", async () => {});
+
@@ -9 +12 @@
+changed
diff --git a/web/e2e/stub.ts b/web/e2e/stub.ts
+++ b/web/e2e/stub.ts
@@ -1,0 +2 @@
+x
`;
const spec = (line: number, ms: number) => ({ line, tests: [{ results: [{ duration: ms }] }] });

describe("the seconds of browser tests a PR adds", () => {
  it("counts the tests that start on an added line, every run of a loop, in every report", () => {
    const report = (...specs: object[]) => ({ suites: [{ file: "a.pw.ts", suites: [{ specs }] }] });
    const rows = seconds([report(spec(4, 20_000), spec(30, 90_000)), report(spec(4, 15_000))], addedLines(diff));
    expect(rows).toEqual([{ file: "a.pw.ts", tests: 2, seconds: 35 }]);
    expect(words(rows)[0]).toBe("Browser tests this pull request adds: 2, 35 s of test time. Over 30 s: say in the PR why a component or unit test is not enough.");
  });
  it("asks for nothing at 30 s or less", () => {
    expect(words([{ file: "a.pw.ts", tests: 1, seconds: 30 }])[0]).not.toContain("say in the PR");
  });
});
