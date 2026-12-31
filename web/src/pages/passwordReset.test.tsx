import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { stubFetchRoutes } from "../test/fetchRoutes";
import PasswordResetPage from "./PasswordResetPage";

const signup = vi.hoisted(() => ({ enabled: true }));
vi.mock("../lib/config", async (real) => ({ ...(await real<object>()), useSignupEnabled: () => signup.enabled }));

// "Forgot password?": /reset-password asks for the mail, /reset-password#<token> is what the mail opens.
type Stub = { status?: number; body: unknown };
function mount(path: string, opts: { check?: Stub; reset?: Stub; request?: Stub } = {}) {
  const answers = { check: opts.check ?? { body: { email: "me@example.com" } }, reset: opts.reset ?? { body: { ok: true } }, request: opts.request ?? { body: { ok: true } } };
  const fetch = stubFetchRoutes({
    "/api/auth/password-reset/check": answers.check,
    "/api/auth/password-reset/request": answers.request,
    "/api/auth/password-reset": answers.reset,
  });
  render(
    <MemoryRouter initialEntries={[path]}>
      <Link to="/reset-password#T2">the mailed link</Link>
      <Routes>
        <Route path="/reset-password" element={<PasswordResetPage />} />
      </Routes>
    </MemoryRouter>,
  );
  return (url: string) => {
    const calls = fetch.mock.calls as unknown as [RequestInfo | URL, RequestInit | undefined][];
    return calls.filter(([u]) => String(u) === url).map(([, i]) => JSON.parse(String(i?.body ?? "null")) as Record<string, unknown>);
  };
}
const NEW = "Correct-Horse-9-Battery";
async function setPassword() {
  await screen.findByRole("heading", { name: "Set a new password" });
  for (const f of document.querySelectorAll<HTMLInputElement>('input[type="password"]')) fireEvent.change(f, { target: { value: NEW } });
  fireEvent.click(screen.getByRole("button", { name: "Set new password" }));
}

describe("/reset-password", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it("asks for the address and never says whether it has an account", async () => {
    window.sessionStorage.setItem("rivolt.signin.email", "typed@example.com");
    const sent = mount("/reset-password?from=app");
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    fireEvent.change(email, { target: { value: " me@example.com " } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a link" }));
    await screen.findByRole("heading", { name: "Check your inbox" });
    expect(sent("/api/auth/password-reset/request")).toEqual([{ email: "me@example.com", from: "app" }]);
    expect(document.body.textContent).toContain("If me@example.com has a Rivolt account");
  });

  it("sets the password from the mailed link and leads back to where the person came from", async () => {
    const sent = mount("/reset-password?from=app#T1");
    await setPassword();
    await screen.findByRole("heading", { name: "Your new password is set" });
    expect(sent("/api/auth/password-reset/check")).toEqual([{ token: "T1" }]);
    expect(sent("/api/auth/password-reset")).toEqual([{ token: "T1", new: NEW }]);
    expect(document.body.textContent).toContain("Open the Rivolt app and sign in");
    expect(document.querySelector('a[href="/login"]')).toBeNull();
    expect(document.body.textContent).toContain("then “Sign in”, and use me@example.com with the new password");
    cleanup();
    signup.enabled = false; // no Create account beside it, so nothing to choose
    mount("/reset-password?from=app#T1");
    await setPassword();
    await screen.findByText(/^Use/);
    expect(document.body.textContent).toContain("Use me@example.com with the new password");
    expect(document.body.textContent).not.toContain("then “Sign in”");
    signup.enabled = true;
    cleanup();
    mount("/reset-password#T1");
    await setPassword();
    expect((await screen.findByRole("link", { name: "Sign in" })).getAttribute("href")).toBe("/login");
  });

  it("follows the mailed link in the tab that asked for it", async () => {
    const sent = mount("/reset-password");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "me@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a link" }));
    await screen.findByRole("heading", { name: "Check your inbox" });
    fireEvent.click(screen.getByText("the mailed link"));
    await screen.findByRole("heading", { name: "Set a new password" });
    expect(sent("/api/auth/password-reset/check")).toEqual([{ token: "T2" }]);
  });

  it("offers a new link when this one was used or has expired, also when that shows only on saving", async () => {
    const gone = { status: 410, body: { error: "link_invalid" } };
    mount("/reset-password#OLD", { check: gone });
    await screen.findByRole("heading", { name: "Get a new link" });
    cleanup();
    mount("/reset-password#T1", { reset: gone });
    await setPassword();
    await screen.findByRole("heading", { name: "Get a new link" });
    expect(screen.getByLabelText("Email")).toBeTruthy();
  });

  it("does not call a good link used when only the connection failed", async () => {
    mount("/reset-password#T1", { check: { status: 502, body: "bad gateway" } });
    await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("heading", { name: "Get a new link" })).toBeNull();
  });

  it.each([
    ["the password is refused", { status: 422, body: { error: "password_rejected", reason_code: "too_similar" } }, /too close to your email/],
    ["the other devices stayed signed in", { status: 502, body: { error: "sign_out_incomplete", password_changed: true } }, /new password is set, but signing out your devices didn't finish/],
    ["the server is away", { status: 502, body: { error: "unavailable" } }, /didn't work/],
    ["the edge says slow down", { status: 429, body: "error code: 1015" }, /Too many tries/],
  ])("says so when %s, and the button works again", async (_, reset, text) => {
    mount("/reset-password#T1", { reset });
    await setPassword();
    expect((await screen.findByRole("alert")).textContent).toMatch(text);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Set new password" }).disabled).toBe(false);
  });
});
