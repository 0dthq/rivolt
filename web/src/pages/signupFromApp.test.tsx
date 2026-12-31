import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { stubFetchRoutes } from "../test/fetchRoutes";

// /signup?from=app: the page the iPhone app's sign-in sheet opens for a new person, and the page their mailed link opens in Safari.
// Everything on it must lead back to the app, never on into the website.
async function mount(path: string, opts: { signedIn?: boolean; accountSignedIn?: boolean } = {}) {
  vi.resetModules();
  const fetch = stubFetchRoutes({
    "/api/config": { body: { features: { signup_enabled: true, demo_enabled: true, design_preview: ["signup_v2"], terms_version: "2026-12-28" } } },
    "/api/auth/oidc": { body: [{ name: "google", display_name: "Google", start_url: "/auth/google" }] },
    "/api/auth/me": { body: opts.signedIn ? { user_id: "u1", username: "a@b.c", role: "user" } : { authenticated: false } },
    "/api/signup/token/T1": { body: { email: "new@example.com" } },
    "/api/signup/token": { status: 410, body: { error: "gone" } },
    "/api/signup/request": { status: 201, body: { ok: true, auto_approved: true } },
    "/api/signup": { status: 201, body: { ok: true, signed_in: opts.accountSignedIn !== false } },
    "/api/terms/accept": { body: { ok: true } },
    "/api/auth/logout": { body: {} },
  });
  const { default: SignupPage } = await import("./SignupPage");
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/signup" element={<SignupPage />} />
          <Route path="*" element={<p>left the page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return (url: string) => {
    const calls = fetch.mock.calls as unknown as [RequestInfo | URL, RequestInit | undefined][];
    return calls.filter(([u, i]) => String(u) === url && i?.method === "POST").map(([, i]) => JSON.parse(String(i?.body ?? "null")) as Record<string, unknown>);
  };
}

async function createAccount() {
  const [pw, again] = await vi.waitFor(() => {
    const f = [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    if (f.length !== 2) throw new Error("no password form");
    return f;
  });
  fireEvent.change(pw, { target: { value: "Correct-Horse-9-Battery" } });
  fireEvent.change(again, { target: { value: "Correct-Horse-9-Battery" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
}

const loginLinks = () => document.querySelectorAll('a[href^="/login"]').length;

describe("/signup?from=app", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("asks only for the email: no provider buttons, no website sign-in, no website demo", async () => {
    await mount("/signup?from=app");
    expect(await screen.findByRole("button", { name: "Email me a sign-up link" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Google/ })).toBeNull();
    expect(screen.queryByText("or with your email")).toBeNull();
    expect(screen.queryByRole("link", { name: "Try a sample truck" })).toBeNull();
    expect(loginLinks()).toBe(0);
    expect(screen.getByText(/Go back and choose how to sign in/)).toBeTruthy();
  });

  it("sends the word with the request, and the confirmation says how to come back and what no mail means", async () => {
    const posted = await mount("/signup?from=app");
    fireEvent.change(await screen.findByPlaceholderText("you@example.com"), { target: { value: "new@example.com" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Email me a sign-up link" }));
    expect(await screen.findByText("Check your inbox.")).toBeTruthy();
    expect(posted("/api/signup/request")).toEqual([{ email: "new@example.com", from: "app" }]);
    expect(screen.getByText(/After you set your password, close this page and sign in again from the app/)).toBeTruthy();
    expect(screen.getByText(/No mail\? You may already have an account/)).toBeTruthy();
    expect(loginLinks()).toBe(0);
  });

  for (const accountSignedIn of [true, false]) {
    it(`after the password: back to the app (browser ${accountSignedIn ? "" : "not "}signed in)`, async () => {
      const posted = await mount("/signup?token=T1&from=app", { accountSignedIn });
      await createAccount();
      expect(await screen.findByRole("heading", { name: "Your account is ready" })).toBeTruthy();
      expect(posted("/api/signup")).toEqual([{ signup_token: "T1", password: "Correct-Horse-9-Battery", from: "app" }]);
      expect(screen.getByText(/Open the Rivolt app and sign in there/)).toBeTruthy();
      // The app's sheet may not share this browser's sign-in: then it asks, and this is the answer.
      expect(screen.getByText(/choose Email and use this password/)).toBeTruthy();
      expect(posted("/api/auth/logout")).toHaveLength(accountSignedIn ? 0 : 1);
      expect(screen.queryAllByRole("link", { name: "carry on in this browser" })).toHaveLength(accountSignedIn ? 1 : 0);
    });
  }

  it("signed in already (the app's sheet reloads after the account was made, or the used link is opened again): the same words, not the website", async () => {
    for (const path of ["/signup?from=app", "/signup?token=USED&from=app"]) {
      await mount(path, { signedIn: true });
      expect(await screen.findByRole("heading", { name: "Your account is ready" })).toBeTruthy();
      cleanup();
    }
  });

  it("any other word is the website's own page", async () => {
    const posted = await mount("/signup?from=elsewhere");
    expect(await screen.findByRole("button", { name: /Google/ })).toBeTruthy();
    expect(loginLinks()).toBe(1);
    fireEvent.change(screen.getByPlaceholderText("you@example.com"), { target: { value: "new@example.com" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Email me a sign-up link" }));
    await screen.findByText("Check your inbox.");
    expect(posted("/api/signup/request")).toEqual([{ email: "new@example.com" }]);
    expect(loginLinks()).toBe(1);
  });
});
