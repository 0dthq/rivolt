import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

// public/theme-init.js runs before first paint: on the admin hosts it never sets light.
const src = fs.readFileSync(path.join(__dirname, "../../public/theme-init.js"), "utf8");

function run(hostname: string, pathname = "/", { seen = true, phoneLight = true, choice = "light" as string | null } = {}) {
  const attrs: Record<string, string> = {};
  const meta = { setAttribute: () => {} };
  const ctx = {
    location: { hostname, pathname },
    localStorage: { getItem: (k: string) => ({ "rivolt.theme": choice, "rivolt.money_tab_enabled": seen ? "1" : null })[k] ?? null },
    window: { matchMedia: () => ({ matches: phoneLight }) },
    document: { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) }, querySelector: () => meta },
  };
  vm.runInNewContext(src, ctx);
  return attrs["data-theme"];
}

describe("theme-init.js", () => {
  it("sets light on the public app", () => expect(run("rivolt.dev")).toBe("light"));
  it("the sign-in and sign-up pages follow the device", () => {
    for (const p of ["/login", "/signup", "/signup/full", "/auth/hydra/login"]) {
      expect(run("rivolt.dev", p, { seen: false, choice: null }), p).toBe("light");
      expect(run("rivolt.dev", p, { seen: false, choice: null, phoneLight: false }), p).toBeUndefined();
      expect(run("admin.rivolt.dev", p), p).toBeUndefined();
    }
    expect(run("rivolt.dev", "/", { seen: false, choice: null })).toBeUndefined();
  });
  it("stays dark on the admin hosts", () => {
    expect(run("admin.rivolt.dev")).toBeUndefined();
    expect(run("admin-preview.rivolt.dev")).toBeUndefined();
    expect(run("admin.rivolt.dev", "/privacy")).toBeUndefined();
  });
});
