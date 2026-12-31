import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

// public/theme-init.js runs before first paint: on the admin hosts it never sets light.
const src = fs.readFileSync(path.join(__dirname, "../../public/theme-init.js"), "utf8");

function run(hostname: string, pathname = "/", { search = "", seen = true, phoneLight = true, choice = "light" as string | null, sheet = false } = {}) {
  const attrs: Record<string, string> = {};
  const meta = { setAttribute: () => {} };
  const ctx = {
    location: { hostname, pathname, search },
    localStorage: { getItem: (k: string) => ({ "rivolt.theme": choice, "rivolt.money_tab_enabled": seen ? "1" : null })[k] ?? null },
    sessionStorage: { getItem: (k: string) => (k === "rivolt.signin.app" && sheet ? "1" : null) },
    window: { matchMedia: () => ({ matches: phoneLight }) },
    document: { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) }, querySelector: () => meta },
  };
  vm.runInNewContext(src, ctx);
  return attrs["data-theme"];
}

describe("theme-init.js", () => {
  it("sets light on the public app", () => expect(run("rivolt.dev")).toBe("light"));
  it("the sign-up page follows the phone only when it is opened from the app", () => {
    const phone = { seen: false, choice: null };
    expect(run("rivolt.dev", "/signup", { ...phone, search: "?from=app" })).toBe("light");
    expect(run("rivolt.dev", "/signup", { ...phone, search: "?token=T1&from=app" })).toBe("light");
    expect(run("rivolt.dev", "/signup", { ...phone, search: "?from=app", phoneLight: false })).toBeUndefined();
    expect(run("rivolt.dev", "/signup", phone)).toBeUndefined();
    expect(run("rivolt.dev", "/signup", { ...phone, search: "?from=apple" })).toBeUndefined();
    expect(run("rivolt.dev", "/", { ...phone, search: "?from=app" })).toBeUndefined();
  });
  it("the email sign-in form follows the phone only after the app's email page", () => {
    const phone = { seen: false, choice: null };
    expect(run("rivolt.dev", "/auth/hydra/login", { ...phone, sheet: true })).toBe("light");
    expect(run("rivolt.dev", "/auth/hydra/login", phone)).toBeUndefined();
  });
  it("the sign-in page follows the device", () => {
    expect(run("rivolt.dev", "/login", { seen: false, choice: null })).toBe("light");
    expect(run("rivolt.dev", "/login", { seen: false, choice: null, phoneLight: false })).toBeUndefined();
    expect(run("admin.rivolt.dev", "/login")).toBeUndefined();
  });
  it("stays dark on the admin hosts", () => {
    expect(run("admin.rivolt.dev")).toBeUndefined();
    expect(run("admin-preview.rivolt.dev")).toBeUndefined();
    expect(run("admin.rivolt.dev", "/privacy")).toBeUndefined();
  });
});
