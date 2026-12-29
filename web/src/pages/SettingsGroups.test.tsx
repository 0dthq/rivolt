import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Link, MemoryRouter } from "react-router-dom";
import { stubFetchRoutes } from "../test/fetchRoutes";
import { accountInitial } from "../components/AccountAvatar";
import { rivianLine } from "./SettingsPage";

// Settings' groups: a link opens the group of its card, the reader's own choice stands after that, and a group with nothing in it is not offered.
async function mount(at: string, features: Record<string, unknown> = {}) {
  vi.resetModules();
  window.scrollTo = vi.fn() as never;
  stubFetchRoutes({
    "/api/config": { body: { features } },
    "/api/auth/me": { body: { user_id: "u", username: "a@b.c", onboarding_completed: true } },
    "/api/settings/rivian": { body: { enabled: true, authenticated: true, mfa_pending: false, session_days_left: 90 } },
    "/api/events": { body: {} },
  });
  const Settings = (await import("./SettingsPage")).default;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Link to="/settings?tab=account">Reconnect</Link>
        <Settings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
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
