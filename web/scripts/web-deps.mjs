// One install per lockfile, so a worktree never builds or tests against packages its lockfile does not name (a shared node_modules once held 112 of
// 625 packages at other versions, and size figures taken from it were wrong).
//   node web/scripts/web-deps.mjs check   one line and exit 1 when web/node_modules does not fit web/package-lock.json
//   node web/scripts/web-deps.mjs link    point web/node_modules at the install for this lockfile, making it first if there is none
// An install lives in ~/.cache/rivolt-web-deps/<hash of package-lock.json>/ (RIVOLT_WEB_DEPS overrides the root), made with `npm ci` in a folder of its
// own and moved into place when whole; only the build tools' caches are written into it after that. `link` checks it and makes a new one when it no
// longer fits (the broken one is renamed aside, not deleted). Never run `npm ci` in a linked worktree: it empties the folder every other one uses.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// The packages whose installed version is not the lockfile's, as "name installed, wanted x". npm records what it installed in node_modules/.package-lock.json.
export function mismatches(dir = web) {
  const want = json(path.join(dir, "package-lock.json")).packages;
  let have;
  try {
    have = json(path.join(dir, "node_modules", ".package-lock.json")).packages;
  } catch {
    return ["no install"];
  }
  const name = (key) => key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
  const out = [];
  for (const [key, p] of Object.entries(want)) {
    if (!key) continue;
    const got = have[key];
    if (!got) {
      if (!p.optional && !p.devOptional) out.push(`${name(key)} missing, wanted ${p.version}`);
    } else if (got.version !== p.version) out.push(`${name(key)} ${got.version}, wanted ${p.version}`);
  }
  for (const key of Object.keys(have)) if (key && !want[key]) out.push(`${name(key)} installed, not in the lockfile`);
  return out;
}

function install() {
  const hash = createHash("sha256").update(fs.readFileSync(path.join(web, "package-lock.json"))).digest("hex").slice(0, 16);
  const root = path.resolve(process.env.RIVOLT_WEB_DEPS || path.join(os.homedir(), ".cache", "rivolt-web-deps")); // absolute: it goes into a link
  const at = path.join(root, hash);
  const fits = () => fs.existsSync(at) && !mismatches(at).length;
  if (!fits()) {
    fs.mkdirSync(root, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(root, `.new-${hash}-`));
    for (const f of ["package.json", "package-lock.json", ".npmrc"]) if (fs.existsSync(path.join(web, f))) fs.copyFileSync(path.join(web, f), path.join(tmp, f));
    execFileSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: tmp, stdio: "inherit" });
    if (!fits()) {
      // another run may have made it meanwhile: then ours stays behind under its .new- name
      if (fs.existsSync(at)) fs.renameSync(at, `${tmp.replace(".new-", ".broken-")}`);
      try {
        fs.renameSync(tmp, at); // all or nothing: a half-made install never has the name
      } catch (e) {
        if (!fits()) throw e;
      }
    }
  }
  return path.join(at, "node_modules");
}

function link() {
  const here = path.join(web, "node_modules");
  const now = fs.lstatSync(here, { throwIfNoEntry: false });
  if (now && !now.isSymbolicLink()) {
    if (!mismatches().length) return 0; // its own install, and it fits
    console.error(`web-deps: ${here} is a folder of its own that does not fit the lockfile; move it aside, then run link again`);
    return 1;
  }
  const to = install();
  if (now) fs.unlinkSync(here); // the link only, never what it points at
  fs.symlinkSync(to, here);
  console.log(`web-deps: web/node_modules -> ${to}`);
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "link") process.exit(link());
  if (process.argv[2] === "check") {
    const off = mismatches();
    if (!off.length) process.exit(0);
    console.error(`web-deps: web/node_modules does not fit web/package-lock.json (${off.length}: ${off.slice(0, 3).join("; ")}). Run: node web/scripts/web-deps.mjs link`);
    process.exit(1);
  }
  console.error("usage: node web/scripts/web-deps.mjs check|link");
  process.exit(2);
}
