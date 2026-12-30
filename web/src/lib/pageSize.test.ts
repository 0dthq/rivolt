import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a build-time script written as plain ESM
import { PAGES, run } from "../../scripts/page-size.mjs";

// Random text does not compress, so a chunk of n KB is about n KB gzipped, base64 and all.
const filler = (kb: number) => `//${randomBytes(kb * 1024).toString("base64")}\n`;

// A build of every page, each a chunk of its own over one shared chunk, with the given extra files.
function build(extra: Record<string, string> = {}, home = "") {
  const dist = mkdtempSync(join(tmpdir(), "pages-"));
  mkdirSync(join(dist, "assets"));
  const files: Record<string, string> = { "index-AAAAAAAA.js": "const r=()=>import('./HomePage-BBBBBBBB.js');", "shared-CCCCCCCC.js": "export const a=1;" };
  for (const root of new Set(Object.values(PAGES as Record<string, string[]>).flat())) files[`${root}-BBBBBBBB.js`] = 'import{a}from"./shared-CCCCCCCC.js";export{a};';
  files["HomePage-BBBBBBBB.js"] = home + files["HomePage-BBBBBBBB.js"];
  Object.assign(files, extra);
  for (const [name, src] of Object.entries(files)) writeFileSync(join(dist, "assets", name), src);
  writeFileSync(join(dist, "index.html"), '<script src="/assets/index-AAAAAAAA.js"></script>');
  return dist;
}

const check = (now: string, base: string) => {
  const errors: string[] = [];
  const code = run([now, "--base", base, "--step", "10"], () => {}, (l: string) => errors.push(l));
  return { code, errors };
};

describe("the size of each page's first visit", () => {
  it("passes a small growth", () => {
    expect(check(build({}, filler(8)), build()).code).toBe(0);
  });
  it("fails a page that loads a big new chunk, and names both", () => {
    const now = build({ "chart-DDDDDDDD.js": filler(30) }, 'import"./chart-DDDDDDDD.js";');
    const { code, errors } = check(now, build());
    expect(code).toBe(1);
    expect(errors).toEqual([expect.stringMatching(/^Now grew by 30\.\d KB \(the step is 10 KB\); biggest new file: chart\.js/), expect.stringMatching(/^Demo grew by/)]);
  });
  it("names the file that grew when there is no new one", () => {
    const { errors } = check(build({}, filler(20)), build());
    expect(errors[0]).toContain("the one that grew most: HomePage.js");
  });
  it("is not misled by a tiny new file beside a grown one", () => {
    const now = build({ "tiny-GGGGGGGG.js": "export const t=1;" }, `import"./tiny-GGGGGGGG.js";${filler(30)}`);
    expect(check(now, build()).errors[0]).toContain("the one that grew most: HomePage.js");
  });
  it("counts a chunk's stylesheet, and leaves out what is only asked for later", () => {
    const now = build({ "HomePage-EEEEEEEE.css": filler(20), "map-FFFFFFFF.js": filler(50) }, 'const m=()=>import("./map-FFFFFFFF.js");');
    const { errors } = check(now, build());
    expect(errors[0]).toMatch(/^Now grew by 20\.\d KB .*HomePage\.css/);
  });
  it("fails when a page's chunk can no longer be found", () => {
    const base = build();
    const renamed = mkdtempSync(join(tmpdir(), "pages-"));
    mkdirSync(join(renamed, "assets"));
    writeFileSync(join(renamed, "index.html"), "");
    expect(check(renamed, base).code).toBe(1);
  });
});
