import { describe, expect, it } from "vitest";

// The browser tests' quiet() (e2e/settle.ts) takes a page with a data-suspense element for one that is still loading.
// A placeholder without the mark is taken for the finished page.
const sources = import.meta.glob(["./**/*.tsx", "!./**/*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("every lazy placeholder is marked", () => {
  it("has data-suspense on each Suspense fallback", () => {
    const unmarked: string[] = [];
    let seen = 0;
    for (const [file, text] of Object.entries(sources)) {
      for (const at of text.matchAll(/<Suspense\b/g)) {
        seen++;
        const opening = text.slice(at.index, at.index + 300);
        if (!/fallback=\{[\s\S]*?(data-suspense|<Pending )/.test(opening)) unmarked.push(`${file}: ${opening.split("\n")[0]}`);
      }
    }
    expect(seen).toBeGreaterThan(5);
    expect(unmarked).toEqual([]);
  });
});
