import { describe, expect, it } from "vitest";
// @ts-expect-error a build script, no types
import { growth } from "../../scripts/chunk-growth.mjs";

describe("chunk growth list", () => {
  it("lists the biggest changes first, with new and gone chunks named", () => {
    const text = growth({ "a.js": 12, "b.js": 3, "same.js": 1 }, { "a.js": 10, "old.js": 5, "same.js": 1.05 }, "v1.0.0", 2);
    expect(text).toContain("since v1.0.0: -0.1 KB gzip");
    expect(text.split("\n").filter((l: string) => l.startsWith("- "))).toEqual(["- -5.0 KB old.js (gone)", "- +3.0 KB b.js (new)", "- and 1 smaller changes"]);
  });
});
