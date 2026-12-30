import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Link, MemoryRouter } from "react-router-dom";
import { stubFetchRoutes } from "../test/fetchRoutes";
import { accountInitial } from "../components/AccountAvatar";
import { rivianLine } from "./SettingsPage";

// Settings' groups: a link opens the group of its card, the reader's own choice stands after that, and a group with nothing in it is not offered.
type Backend = typeof import("../lib/api").backend;
const BROWSER = "the window's own address";
const scrollTo = vi.fn();
async function mount(at: string, features: Record<string, unknown> = {}, routes: Parameters<typeof stubFetchRoutes>[0] = {}, before?: (backend: Backend) => void) {
  vi.resetModules();
  window.scrollTo = scrollTo as never;
  stubFetchRoutes({
    "/api/config": { body: { features } },
    "/api/auth/me": { body: { user_id: "u", username: "a@b.c", onboarding_completed: true } },
    "/api/settings/rivian": { body: { enabled: true, authenticated: true, mfa_pending: false, session_days_left: 90 } },
    "/api/events": { body: {} },
    ...routes,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Settings = (await import("./SettingsPage")).default;
  before?.((await import("../lib/api")).backend);
  render(
    <QueryClientProvider client={client}>
      {at === BROWSER ? (
        <BrowserRouter>
          <Settings />
        </BrowserRouter>
      ) : (
        <MemoryRouter initialEntries={[at]}>
          <Link to="/settings?tab=account">Reconnect</Link>
          <Settings />
        </MemoryRouter>
      )}
    </QueryClientProvider>,
  );
  return client;
}

const open = () => [...document.querySelectorAll("button")].filter((b) => b.className.includes("border-b-2 border-emerald-500")).map((b) => b.textContent);

describe("Settings groups", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("a link to a card opens its group, and the reader can leave it", async () => {
    await mount("/settings?tab=account#lease");
    await waitFor(() => expect(open()).toEqual(["Vehicle"]));
    fireEvent.click(screen.getByRole("button", { name: "Data" }));
    expect(open()).toEqual(["Data"]);
    expect(document.getElementById("danger")).not.toBeNull();
  });

  it("a link followed while Settings is open on another group opens its own", async () => {
    await mount("/settings?tab=account");
    fireEvent.click(screen.getByRole("button", { name: "Data" }));
    expect(open()).toEqual(["Data"]);
    fireEvent.click(screen.getByText("Reconnect"));
    await waitFor(() => expect(open()).toEqual(["Account"]));
  });

  it("a planner link where the planner is off opens Account, not an empty page", async () => {
    await mount("/settings#planner");
    await waitFor(() => expect(open()).toEqual(["Account"]));
    expect(document.getElementById("rivian")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Trip planner" })).toBeNull();
  });

  it("the same link where it is on opens the planner's group", async () => {
    await mount("/settings#planner", { trip_planner_enabled: true });
    await waitFor(() => expect(open()).toEqual(["Trip planner"]));
  });
});

describe("the reader's own choice, in the window's address", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it.each(["/settings#lease", "/settings?tab=vehicle&section=lease"])("a reload after leaving %s keeps the group that was chosen", async (link) => {
    window.history.replaceState(null, "", link);
    await mount(BROWSER);
    await waitFor(() => expect(open()).toEqual(["Vehicle"]));
    fireEvent.click(screen.getByRole("button", { name: "Data" }));
    await waitFor(() => expect(window.location.pathname + window.location.search + window.location.hash).toBe("/settings?tab=data"));
    cleanup();
    await mount(BROWSER);
    expect(open()).toEqual(["Data"]);
  });

  it("coming back to the group does not scroll to the link's card", async () => {
    // The frame the scroll waits for is run by hand, so "no scroll" is known and not only waited for.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
    const paint = () => act(() => frames.splice(0).forEach((f) => f(0)));
    window.history.replaceState(null, "", "/settings#lease");
    await mount(BROWSER);
    paint();
    expect(scrollTo).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Data" }));
    await waitFor(() => expect(window.location.hash).toBe(""));
    paint();
    scrollTo.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Vehicle" }));
    await waitFor(() => expect(window.location.search).toBe("?tab=vehicle"));
    paint();
    expect(open()).toEqual(["Vehicle"]);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe("back from Stripe", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it.each([["cancelled", "free"], ["success", "pro"]])("checkout=%s is said once, not again on coming back from another group", async (result, plan) => {
    const message = () => document.querySelector("[data-checkout-return]");
    window.history.replaceState(null, "", `/settings?checkout=${result}#plan`);
    await mount(BROWSER, {}, {
      "/api/auth/me": {
        body: { user_id: "u", username: "a@b.c", onboarding_completed: true, plan, plan_source: plan === "pro" ? "stripe" : null, plan_period_end: null, plan_trial_ends: null, plan_ended_at: null, plan_ended_source: null, billing_enabled: true, history_days: 90 },
      },
    });
    await waitFor(() => expect(message()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Data" }));
    await waitFor(() => expect(window.location.search + window.location.hash).toBe("?tab=data"));
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    await waitFor(() => expect(document.querySelector("[data-plan-card]")).not.toBeNull());
    expect(message()).toBeNull();
  });
});

describe("back from Apple", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  // The card takes ?apple= out of the address, which drops the link's #security with it: the group and the message must stay.
  it("the message stays on screen after the card has tidied the address", async () => {
    window.history.replaceState(null, "", "/settings?apple=linked#security");
    await mount(BROWSER, {}, { "/api/auth/apple-link": { body: { available: true, linked: true, has_password: true } } });
    await waitFor(() => expect(window.location.search).not.toContain("apple="));
    await waitFor(() => expect(document.querySelector("[data-apple-note]")).not.toBeNull());
    expect(open()).toEqual(["Security"]);
  });
});

describe("the App group", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("is not offered where the theme is fixed and no iPhone app is listed", async () => {
    await mount("/settings#appearance", { admin_only: true });
    await waitFor(() => expect(screen.queryByRole("button", { name: "App" })).toBeNull());
    expect(open()).toEqual(["Account"]);
  });
});

describe("the connection line of the first card", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  const line = () => document.querySelector("[data-account-identity]")?.textContent ?? "";
  const truck = {
    "/api/vehicles": { body: [{ id: "v-sample", name: "Sample", model: "R1S" }] },
    "/api/vehicles/owned": { body: { vehicles: [{ id: "o1", rivian_vehicle_id: "v-sample", display_name: "Sample", model: "R1S" }] } },
    "/api/vehicles/v-sample": { status: 404, body: "not found" },
  };

  it("says nothing until the truck has answered, then that Rivian refuses it", async () => {
    let answer = (_: unknown) => {};
    const held = new Promise((r) => (answer = r));
    const read = vi.fn(() => held);
    const client = await mount("/settings", {}, truck, (backend) => vi.spyOn(backend, "vehicleNow").mockImplementation(read as never));
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(client.getQueryData(["rivian", "status"])).toBeTruthy();
    expect(line()).not.toContain("Rivian "); // the button beside it says "Sign out of Rivolt"
    await act(async () => answer({ access: "refused" }));
    await waitFor(() => expect(line()).toContain("Rivian isn't giving access to this truck"));
  });

  it("a refusal goes away once Rivian gives access again", async () => {
    const client = await mount("/settings", {}, { ...truck, "/api/vehicles/v-sample/now": { body: { access: "refused" } } });
    await waitFor(() => expect(line()).toContain("Rivian isn't giving access to this truck"));
    const { backend } = await import("../lib/api");
    vi.spyOn(backend, "vehicleNow").mockResolvedValue({ access: "ok" } as never);
    await act(() => client.invalidateQueries({ queryKey: ["vehicle", "now"] }));
    await waitFor(() => expect(line()).toContain("Rivian connected · 90 days left"));
  });
});

describe("the first card", () => {
  it.each([
    [undefined, null, null],
    [{ enabled: false }, null, null],
    [{ enabled: true, authenticated: false }, "off", "Rivian is not connected"],
    [{ enabled: true, authenticated: false, mfa_pending: true }, "warn", "Rivian is waiting for your verification code"],
    [{ enabled: true, authenticated: true, needs_reauth: true }, "warn", "Rivian sign-in expired. Reconnect to keep recording"],
    [{ enabled: true, authenticated: true, needs_reauth: true, paused: true }, "warn", "Rivian connection paused by Rivolt"],
    [{ enabled: true, authenticated: true }, "ok", "Rivian connected"],
    [{ enabled: true, authenticated: true, session_days_left: 120 }, "ok", "Rivian connected · 120 days left"],
    [{ enabled: true, authenticated: true, session_days_left: 7 }, "warn", "Rivian connected · 7 days left"],
    [{ enabled: true, authenticated: true, session_days_left: 1 }, "warn", "Rivian connected · 1 day left"],
    [{ enabled: true, authenticated: true, session_days_left: 0 }, "warn", "Rivian connected · ends today"],
  ])("%j reads %s, %s", (status, tone, text) => {
    const line = rivianLine(status);
    expect(line?.tone ?? null).toBe(tone);
    expect(line?.text ?? null).toBe(text);
  });

  it("a refused truck is never shown as connected, and an expired sign-in still says so first", () => {
    expect(rivianLine({ enabled: true, authenticated: true, session_days_left: 120 }, true)).toEqual({ tone: "warn", text: "Rivian isn't giving access to this truck" });
    expect(rivianLine({ enabled: true, authenticated: true, needs_reauth: true }, true)?.text).toMatch(/expired/);
  });

  it("the circle's letter", () => {
    expect(accountInitial("sample@example.com")).toBe("S");
    expect(accountInitial("  élan")).toBe("É");
    expect(accountInitial("7up")).toBe("7");
    expect(accountInitial("@@")).toBeNull();
    expect(accountInitial(undefined)).toBeNull();
  });
});
