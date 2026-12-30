// @vitest-environment node
// web-deps.mjs run as a developer runs it, on a made-up web folder with a stand-in `npm` that "installs" what the lockfile names.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/web-deps.mjs", import.meta.url));
const lock = { lockfileVersion: 3, packages: { "": {}, "node_modules/a": { version: "1.0.0" }, "node_modules/b": { version: "2.0.0", optional: true } } };
let tmp: string, web: string, store: string;

function worktree(name: string) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.copyFileSync(script, path.join(dir, "scripts", "web-deps.mjs"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(path.join(dir, "package-lock.json"), JSON.stringify(lock));
  return dir;
}
function record(dir: string, packages: object) {
  fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules", ".package-lock.json"), JSON.stringify({ packages }));
}
const run = (dir: string, cmd: string, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [path.join(dir, "scripts", "web-deps.mjs"), cmd], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${path.join(tmp, "bin")}${path.delimiter}${process.env.PATH}`, RIVOLT_WEB_DEPS: store, ...env },
  });

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "web-deps-")));
  store = path.join(tmp, "store");
  fs.mkdirSync(path.join(tmp, "bin"));
  fs.writeFileSync(path.join(tmp, "bin", "npm"), "#!/bin/sh\nmkdir -p node_modules && cp package-lock.json node_modules/.package-lock.json\n", { mode: 0o755 });
  web = worktree("one");
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("web-deps check", () => {
  const check = (packages: object) => {
    record(web, packages);
    return run(web, "check");
  };
  const a = { version: "1.0.0" };
  it("passes when the install fits, an optional package absent", () => expect(check({ "node_modules/a": a }).status).toBe(0));
  it.each([
    ["another version", { "node_modules/a": { version: "1.0.1" } }, "a 1.0.1, wanted 1.0.0"],
    ["a missing package", {}, "a missing, wanted 1.0.0"],
    ["a package the lockfile does not name", { "node_modules/a": a, "node_modules/c": a }, "c installed, not in the lockfile"],
  ] as [string, object, string][])("stops on %s", (_, packages, says) => {
    const r = check(packages);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(says);
  });
});

describe("web-deps link", () => {
  const installed = (dir: string) => path.join(dir, "node_modules");
  it("makes one install that two worktrees share", () => {
    const two = worktree("two");
    expect(run(web, "link").status).toBe(0);
    expect(run(two, "link").status).toBe(0);
    expect(fs.readlinkSync(installed(two))).toBe(fs.readlinkSync(installed(web)));
    expect(run(two, "check").status).toBe(0);
  });
  it("repairs an install that was emptied through another worktree's link, and keeps the broken one", () => {
    const two = worktree("two");
    run(web, "link");
    run(two, "link");
    fs.unlinkSync(path.join(installed(web), ".package-lock.json")); // what `npm ci` in a linked worktree leaves
    expect(run(two, "check").status).toBe(1);
    expect(run(two, "link").status).toBe(0);
    expect(run(two, "check").status).toBe(0);
    expect(run(web, "check").status).toBe(0);
    expect(fs.readdirSync(store).filter((n) => n.startsWith(".broken-"))).toHaveLength(1);
  });
  it("makes an absolute link from a relative root", () => {
    expect(run(web, "link", { RIVOLT_WEB_DEPS: "../store" }).status).toBe(0);
    expect(path.isAbsolute(fs.readlinkSync(installed(web)))).toBe(true);
    expect(run(web, "check").status).toBe(0);
  });
  it("replaces a link and leaves what it pointed at", () => {
    const shared = worktree("shared");
    record(shared, {});
    fs.symlinkSync(installed(shared), installed(web));
    expect(run(web, "link").status).toBe(0);
    expect(fs.existsSync(path.join(installed(shared), ".package-lock.json"))).toBe(true);
    expect(run(web, "check").status).toBe(0);
  });
  it("leaves a folder of the worktree's own that does not fit", () => {
    record(web, {});
    expect(run(web, "link").status).toBe(1);
    expect(fs.lstatSync(installed(web)).isDirectory()).toBe(true);
  });
});
