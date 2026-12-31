import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { stubFetchRoutes } from "../test/fetchRoutes";
import { INSTALL_BANNER_SEEN } from "../lib/installBanner";

// /signup?from=app: the page the iPhone app's sign-in sheet opens for a new person, and the page their mailed link opens in Safari.
// Everything on it must lead back to the app, never on into the website.
async function mount(path: string, opts: { signedIn?: boolean; accountSignedIn?: boolean; requestStatus?: number; preview?: string[]; replace?: (to: string) => void } = {}) {
  vi.resetModules();
  if (opts.replace) vi.spyOn((await import("../lib/appSheet")).appNav, "replace").mockImplementation(opts.replace);
  const fetch = stubFetchRoutes({
    "/api/config": { body: { features: { signup_enabled: true, demo_enabled: true, design_preview: opts.preview ?? ["signup_v2"], terms_version: "2026-12-28" } } },
    "/api/auth/oidc": { body: [{ name: "google", display_name: "Google", start_url: "/auth/google" }] },
    "/api/auth/me": { body: opts.signedIn ? { user_id: "u1", username: "a@b.c", role: "user" } : { authenticated: false } },
    "/api/signup/token/T1": { body: { email: "new@example.com" } },
    "/api/signup/token": { status: 410, body: { error: "gone" } },
    "/api/signup/request": opts.requestStatus ? { status: opts.requestStatus, body: "error code: 1015" } : { status: 201, body: { ok: true, auto_approved: true } },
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

async function fillPasswords() {
  const [pw, again] = await vi.waitFor(() => {
    const f = [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    if (f.length !== 2) throw new Error("no password form");
    return f;
  });
  fireEvent.change(pw, { target: { value: "Correct-Horse-9-Battery" } });
  fireEvent.change(again, { target: { value: "Correct-Horse-9-Battery" } });
}
async function createAccount() {
  await fillPasswords();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
}

const loginLinks = () => document.querySelectorAll('a[href^="/login"]').length;

describe("/signup?from=app", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("follows a light phone, from the app and on the website", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("light"), addEventListener: () => {}, removeEventListener: () => {} }));
    await mount("/signup?from=app");
    await vi.waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));
    cleanup();
    await mount("/signup");
    await screen.findByRole("heading", { name: "Create your Rivolt account" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("asks only for the email: no provider buttons, no website sign-in, no website demo", async () => {
    await mount("/signup?from=app");
    expect(await screen.findByRole("button", { name: "Email me a sign-up link" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Google/ })).toBeNull();
    expect(screen.queryByText("or with your email")).toBeNull();
    expect(screen.queryByRole("link", { name: "Try a sample truck" })).toBeNull();
    expect(loginLinks()).toBe(0);
  });

  it("Create account is open first; Sign in takes this page's place with the email form and brings the typed address along", async () => {
    await mount("/signup?from=app");
    const { appNav } = await import("../lib/appSheet");
    const replace = vi.spyOn(appNav, "replace").mockImplementation(() => undefined);
    const choice = await screen.findByRole("navigation", { name: "Create account or sign in" });
    expect(within(choice).getByText("Create account").getAttribute("aria-current")).toBe("page");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "me@example.com" } });
    const signIn = within(choice).getByRole("link", { name: "Sign in" });
    fireEvent.click(signIn);
    expect(replace).toHaveBeenCalledWith("/api/auth/oidc/hydra/start?return=%2Fapi%2Fauth%2Fapp%2Ffinish");
    expect(signIn.getAttribute("aria-busy")).toBe("true");
    expect(window.sessionStorage.getItem("rivolt.signin.email")).toBe("me@example.com");
    expect(window.sessionStorage.getItem("rivolt.signin.app")).toBe("1");
  });

  // The server's first page links here where no account can be made by email (appauth_choose_test.go).
  it("open=signin goes on to the sign-in form in the app's look, with the way back", async () => {
    vi.spyOn(document, "referrer", "get").mockReturnValue(`${window.location.origin}/api/auth/app/start?code_challenge=x`);
    const replace = vi.fn();
    await mount("/signup?from=app&open=signin", { replace });
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/api/auth/oidc/hydra/start?return=%2Fapi%2Fauth%2Fapp%2Ffinish"));
    expect(window.sessionStorage.getItem("rivolt.signin.app")).toBe("1");
    expect(window.sessionStorage.getItem("rivolt.signin.app.back")).toBe("1");
    expect(screen.queryByLabelText("Email")).toBeNull();
  });

  it("the way back leads only to the app's sign-in page, never to another page that linked here", async () => {
    const own = window.location.origin;
    const start = `${own}/api/auth/app/start?code_challenge=x&code_challenge_method=S256`;
    const referrer = vi.spyOn(document, "referrer", "get");
    const offered = async () => {
      await mount("/signup?from=app");
      await screen.findByLabelText("Email");
      const n = screen.queryAllByRole("button", { name: "Back" }).length;
      cleanup();
      return n;
    };
    for (const other of ["", "https://evil.example/api/auth/app/start", `${own}/`, `${own}/auth/hydra/login`]) {
      referrer.mockReturnValue(other);
      expect(await offered(), other).toBe(0);
    }
    referrer.mockReturnValue(start);
    expect(await offered()).toBe(1);
    // Over to Sign in and back again: each took the other's place, so the first page is still the one before.
    referrer.mockReturnValue(`${own}/auth/hydra/login?login_challenge=c1`);
    expect(await offered()).toBe(1);
    // Another site opened the page later in the same tab: the page before is theirs, and stays theirs.
    referrer.mockReturnValue("https://evil.example/");
    expect(await offered()).toBe(0);
    referrer.mockReturnValue(`${own}/auth/hydra/login?login_challenge=c1`);
    expect(await offered()).toBe(0);
    referrer.mockReturnValue(start);
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    await mount("/signup?from=app");
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("a failed request says why under the field and keeps the address; the next letter clears it", async () => {
    await mount("/signup?from=app", { requestStatus: 429 });
    const email = (await screen.findByLabelText("Email")) as HTMLInputElement;
    fireEvent.change(email, { target: { value: "new@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a sign-up link" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Too many tries. Wait a minute and try again.");
    expect(email.value).toBe("new@example.com");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(email, { target: { value: "new@example.co" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a used or expired link asks for a new one, and sends someone with an account to the app, not to a sign-in in Safari", async () => {
    await mount("/signup?token=USED&from=app");
    expect(await screen.findByText(/This link was used or has expired/)).toBeTruthy();
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.getByText(/Already have an account\? Open the Rivolt app and sign in/)).toBeTruthy();
    // The same on the pages after it: this browser has no sign-in of the app waiting.
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "new@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a sign-up link" }));
    const inbox = await screen.findByRole("heading", { name: "Check your inbox" });
    await waitFor(() => expect(document.activeElement).toBe(inbox)); // a screen reader hears the new page; the focus follows the draw
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(screen.getByText(/You may already have an account: open the Rivolt app and sign in\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use another email" }));
    await screen.findByLabelText("Email");
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("the terms are asked where the account is made: no account without the tick, and the tick is recorded with its version", async () => {
    const posted = await mount("/signup?token=T1&from=app");
    await fillPasswords();
    const create = screen.getByRole("button", { name: "Create account" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.submit(create.closest("form")!);
    expect(posted("/api/signup")).toHaveLength(0);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    await screen.findByRole("heading", { name: "Your account is ready" });
    expect(posted("/api/terms/accept")).toEqual([{ version: "2026-12-28" }]);
  });

  it("where the app asks for the terms after the sign-in, this page neither asks nor records them", async () => {
    const posted = await mount("/signup?token=T1&from=app", { preview: [] });
    await fillPasswords();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await screen.findByRole("heading", { name: "Your account is ready" });
    expect(posted("/api/terms/accept")).toHaveLength(0);
  });

  it("sends the word with the request, and the confirmation says how to come back and what no mail means", async () => {
    const posted = await mount("/signup?from=app");
    fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "new@example.com" } });
    expect(screen.queryByRole("checkbox")).toBeNull(); // asked once, where the account is made
    fireEvent.click(screen.getByRole("button", { name: "Email me a sign-up link" }));
    expect(await screen.findByRole("heading", { name: "Check your inbox" })).toBeTruthy();
    expect(posted("/api/signup/request")).toEqual([{ email: "new@example.com", from: "app" }]);
    expect(screen.getByText(/After you set your password, close this page and sign in from the app/)).toBeTruthy();
    expect(screen.getByText(/No mail\?.*You may already have an account/).querySelector("a")?.getAttribute("href")).toMatch(/^\/api\/auth\/oidc\/hydra\/start/);
    fireEvent.click(screen.getByRole("button", { name: "Use another email" }));
    expect(((await screen.findByLabelText("Email")) as HTMLInputElement).value).toBe("new@example.com");
    expect(loginLinks()).toBe(0);
  });

  for (const accountSignedIn of [true, false]) {
    it(`after the password: back to the app (browser ${accountSignedIn ? "" : "not "}signed in)`, async () => {
      const posted = await mount("/signup?token=T1&from=app", { accountSignedIn });
      await createAccount();
      expect(await screen.findByRole("heading", { name: "Your account is ready" })).toBeTruthy();
      expect(posted("/api/signup")).toEqual([{ signup_token: "T1", password: "Correct-Horse-9-Battery", from: "app" }]);
      expect(screen.getByText(/Open the Rivolt app and sign in/)).toBeTruthy();
      // The app's sheet may not share this browser's sign-in: then it asks, and this is the answer.
      expect(document.body.textContent).toContain("tap “Continue with email”, then “Sign in”, and use new@example.com with the password you just set");
      expect(posted("/api/auth/logout")).toHaveLength(accountSignedIn ? 0 : 1);
      const on = screen.queryAllByRole("link", { name: "carry on in this browser" });
      expect(on.map((a) => a.getAttribute("href"))).toEqual(accountSignedIn ? ["/onboarding?ready=1"] : []);
      // They have the app: Now never offers to put the website on the home screen.
      expect(localStorage.getItem(INSTALL_BANNER_SEEN)).toBe("1");
    });
  }

  it("signed in already (the app's sheet reloads after the account was made, or the used link is opened again): whose account it is, not the website", async () => {
    for (const path of ["/signup?from=app", "/signup?token=USED&from=app"]) {
      await mount(path, { signedIn: true });
      expect(await screen.findByRole("heading", { name: "You have an account" })).toBeTruthy();
      // It may be a Google or Apple account, or another address than the link's: no word of a password or of this link's account.
      expect(screen.getByText("This browser is signed in as a@b.c.")).toBeTruthy();
      expect(screen.queryByText(/password|Your account is ready/)).toBeNull();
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
    await screen.findByText("Check your inbox");
    expect(posted("/api/signup/request")).toEqual([{ email: "new@example.com" }]);
    expect(loginLinks()).toBe(1);
  });
});
