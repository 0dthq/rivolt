// The browser tests serve whatever is in dist/ (vite preview), so a build older than the sources tests code that is gone.
import fs from "node:fs";
import path from "node:path";

const CONFIG = ["index.html", "vite.config.ts", "tsconfig.json", "tailwind.config.js", "postcss.config.js", "package-lock.json"];
const UNIT = /\.(test|spec)\.tsx?$/;

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

// staleBuild says what to do when dist/ is missing or older than a file it was built from; null when it is current.
export function staleBuild(root) {
  const built = path.join(root, "..", "internal", "web", "dist", "index.html"); // vite.config.ts outDir
  const rebuild = "Run `npm run build` in web/ first (or `npm run e2e`, which builds).";
  if (!fs.existsSync(built)) return `There is no build. ${rebuild}`;
  const at = fs.statSync(built).mtimeMs;
  const inputs = [...files(path.join(root, "src")).filter((f) => !UNIT.test(f)), ...files(path.join(root, "public")), ...CONFIG.map((f) => path.join(root, f)).filter((f) => fs.existsSync(f))];
  const newer = inputs.find((f) => fs.statSync(f).mtimeMs > at);
  return newer ? `The build is older than ${path.relative(root, newer)}. ${rebuild}` : null;
}
