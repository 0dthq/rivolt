// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error a plain script, no types
import { staleBuild } from "../../scripts/stale-build.mjs";

const at = (root: string, file: string, seconds: number) => {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, "x");
  fs.utimesSync(full, seconds, seconds);
};
const tree = () => {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stale-build-")), "web");
  at(root, "src/lib/a.ts", 1000);
  at(root, "public/icon.svg", 1000);
  at(root, "vite.config.ts", 1000);
  at(root, "../internal/web/dist/index.html", 2000);
  return root;
};

test("a build newer than its sources is used", () => {
  const root = tree();
  at(root, "src/lib/a.test.ts", 3000); // a unit test is not built
  expect(staleBuild(root)).toBeNull();
});

test("a source or build config newer than the build stops the run and names the command", () => {
  for (const file of ["src/lib/a.ts", "public/icon.svg", "vite.config.ts"]) {
    const root = tree();
    at(root, file, 3000);
    expect(staleBuild(root)).toMatch(new RegExp(`older than ${file}.*npm run build`));
  }
});
