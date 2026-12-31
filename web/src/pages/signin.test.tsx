import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import LoginPage from "./LoginPage";
import HydraLoginPage from "./HydraLoginPage";
import { stubFetchRoutes } from "../test/fetchRoutes";
import { SESSION_EXPIRED_TEXT, readSigninEmail, rememberSigninEmail, rememberSigninProvider } from "../lib/signinDraft";

const assign = vi.fn();
const originalLocation = window.location;

beforeEach(() => {
  assign.mockReset();
  Object.defineProperty(window, "location", { configurable: true, value: { ...originalLocation, origin: "https://rivolt.test", pathname: "/login", search: "", assign } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

const providers = [
  { name: "hydra", display_name: "Email", start_url: "/api/auth/oidc/hydra/start" },
  { name: "google", display_name: "Google", start_url: "/api/auth/oidc/google/start" },
];

function login(url: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <LoginPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("a sign-in that could not be finished", () => {
  const routes = () =>
    stubFetchRoutes({
      "/api/auth/oidc": { body: providers },
      "/api/auth/me": { status: 401, body: { error: "unauthorized" } },
      "/api/config": { body: {} },
    });

  it("says what happened and offers to start again", async () => {
    routes();
    login("/login?error=session_expired");
    expect(await screen.findByText(SESSION_EXPIRED_TEXT)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start sign-in again" })).toBeInTheDocument();
  });

  it("starts the provider chosen last again", async () => {
    routes();
    rememberSigninProvider("hydra");
    login("/login?error=session_expired");
    await screen.findByRole("button", { name: "Continue with Email" });
    fireEvent.click(screen.getByRole("button", { name: "Start sign-in again" }));
    expect(assign).toHaveBeenCalledTimes(1);
    expect(String(assign.mock.calls[0][0])).toContain("/api/auth/oidc/hydra/start");
  });

  it("with no provider to repeat, goes back to the page without the error", async () => {
    routes();
    login("/login?error=session_expired");
    await screen.findByRole("button", { name: "Continue with Email" });
    fireEvent.click(screen.getByRole("button", { name: "Start sign-in again" }));
    expect(assign).not.toHaveBeenCalled();
    expect(screen.queryByText(SESSION_EXPIRED_TEXT)).not.toBeInTheDocument();
  });

  it("does not offer a restart for other errors", async () => {
    routes();
    login("/login?error=account_disabled");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start sign-in again" })).not.toBeInTheDocument();
  });

  it("remembers the provider when one is chosen", async () => {
    routes();
    login("/login");
    fireEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(window.sessionStorage.getItem("rivolt.signin.provider")).toBe("google");
  });
});

describe("the email form across a restart or reload", () => {
  const challenge = { challenge: "c1", client_id: "rivolt", client_name: "Rivolt", requested_scope: [], passkeys: false };
  const form = (over: Record<string, unknown> = {}, signup = true) => {
    stubFetchRoutes({ "/api/auth/hydra/login": { body: { ...challenge, ...over } }, "/api/config": { body: { features: { signup_enabled: signup } } } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/auth/hydra/login?login_challenge=c1"]}>
          <HydraLoginPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };

  it("fills the email back in and never the password", async () => {
    rememberSigninEmail("me@example.com");
    form();
    const email = (await screen.findByLabelText(/email/i)) as HTMLInputElement;
    expect(email.value).toBe("me@example.com");
    expect((screen.getByLabelText(/password/i) as HTMLInputElement).value).toBe("");
  });

  it("keeps what is typed for a reload, and stores no password", async () => {
    form();
    const email = await screen.findByLabelText(/email/i);
    fireEvent.change(email, { target: { value: "typed@example.com" } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: "hunter2" } });
    expect(readSigninEmail()).toBe("typed@example.com");
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain("hunter2");
  });

  it("offers Forgot password? where the server can mail the link, and not in a sign-in that confirms an action", async () => {
    const link = () => screen.queryByRole("link", { name: "Forgot password?" })?.getAttribute("href");
    for (const [app, over, want] of [
      ["", { password_reset: true }, "/reset-password"],
      ["1", { password_reset: true }, "/reset-password?from=app"],
      ["", {}, undefined],
      ["", { password_reset: true, fresh: true }, undefined],
    ] as const) {
      window.sessionStorage.setItem("rivolt.signin.app", app);
      form(over);
      await screen.findByLabelText(/password/i);
      expect(link()).toBe(want);
      cleanup();
    }
  });

  it("has the app's look for everyone, with the ways back to the app only from the app", async () => {
    for (const over of [{ password_reset: true }, { client_name: "Grafana" }, { fresh: true }]) {
      form(over);
      await screen.findByLabelText("Password");
      expect(document.querySelector(".as")).not.toBeNull();
      expect(screen.queryByRole("navigation")).toBeNull();
      cleanup();
    }
  });

  it("says who asks for access only when it is not Rivolt itself", async () => {
    for (const [over, title, asks] of [
      [{}, "Sign in to Rivolt", false],
      [{ client_name: "Rivolt (preview)" }, "Sign in to Rivolt", false],
      [{ fresh: true }, "Sign in to continue", false],
      [{ client_name: "Grafana" }, "Sign in to continue", true],
      [{ client_name: "Rivolt admin" }, "Sign in to continue", true],
    ] as const) {
      form({ requested_scope: ["openid"], ...over });
      await screen.findByLabelText(/password/i);
      expect(screen.getByRole("heading").textContent).toBe(title);
      expect(screen.queryAllByText(/requesting access to your Rivolt account|Scopes: openid/)).toHaveLength(asks ? 2 : 0);
      cleanup();
    }
  });

  it("opened from the app's email page it is that page's Sign in side, for Rivolt's own sign-in only", async () => {
    form();
    await screen.findByLabelText(/password/i);
    expect(screen.queryByRole("navigation")).toBeNull(); // not from the app: the usual form
    cleanup();
    window.sessionStorage.setItem("rivolt.signin.app", "1");
    form();
    const choice = await screen.findByRole("navigation", { name: "Create account or sign in" });
    expect(within(choice).getByText("Sign in").getAttribute("aria-current")).toBe("page");
    expect(within(choice).getByRole("link", { name: "Create account" }).getAttribute("href")).toBe("/signup?from=app");
    expect(await screen.findByLabelText("Password")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull(); // not from the app's first page
    expect(screen.queryByText(/requesting access|Scopes:/)).toBeNull();
    // The redirects through the sign-in server leave only this site's address of the page before. From another site: no Back.
    const referrer = vi.spyOn(document, "referrer", "get");
    window.sessionStorage.setItem("rivolt.signin.app.back", "1");
    for (const [from, n] of [[`${window.location.origin}/`, 1], ["https://evil.example/", 0], ["", 0]] as const) {
      cleanup();
      referrer.mockReturnValue(from);
      form();
      await screen.findByLabelText("Password");
      expect(screen.queryAllByRole("button", { name: "Back" }), from).toHaveLength(n);
    }
    referrer.mockRestore();
    for (const other of [{ client_name: "Grafana" }, { client_name: "Rivolt admin" }, { client_name: "Rivolt", fresh: true }]) {
      cleanup();
      form({ client_id: "x", ...other });
      expect(await screen.findByRole("heading", { name: "Sign in to continue" })).toBeTruthy();
      expect(screen.queryByRole("navigation")).toBeNull();
    }
  });

  it("in the app's sheet, a sign-in that cannot be loaded says it may have expired: the server answers 502 for that and for its own trouble", async () => {
    window.sessionStorage.setItem("rivolt.signin.app", "1");
    for (const offline of [false, true]) {
      stubFetchRoutes({ "/api/config": { body: {} }, "/api/auth/hydra/login": { status: 502, body: "login challenge unavailable" } });
      if (offline) vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={["/auth/hydra/login?login_challenge=c1"]}><HydraLoginPage /></MemoryRouter>
        </QueryClientProvider>,
      );
      expect((await screen.findByRole("alert")).textContent).toBe("This sign-in couldn't be loaded. It may have expired. Close this page and start again in the app.");
      cleanup();
    }
  });
});

describe("the website's sign-in page", () => {
  const all = ["hydra:Email", "apple:Apple", "google:Google", "github:GitHub"].map((s) => {
    const [name, display_name] = s.split(":");
    return { name, display_name, start_url: `/api/auth/oidc/${name}/start` };
  });
  const open = async (list: unknown[], features: Record<string, unknown>) => {
    vi.resetModules(); // config.ts keeps /api/config per module graph
    stubFetchRoutes({ "/api/auth/oidc": { body: list }, "/api/auth/me": { status: 401, body: {} }, "/api/config": { body: { features } } });
    const Page = (await import("./LoginPage")).default;
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={["/login"]}><Page /></MemoryRouter></QueryClientProvider>,
    );
    await screen.findAllByRole("button", { name: /^Continue with/ });
    return container;
  };

  it("has the app's look: every provider with its mark, email last, in plain words", async () => {
    const page = await open(all, { signup_enabled: true });
    expect(await screen.findByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/signup");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sign in to Rivolt");
    expect(page.querySelector(".as")).not.toBeNull();
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Continue with Apple", "Continue with Google", "Continue with GitHub", "Continue with Email"]);
    for (const b of buttons) expect(b.querySelector("svg, img"), b.textContent!).not.toBeNull();
    expect(page.textContent).not.toMatch(/identity provider|keyed by/i);
  });

  it("with email only: no 'or'", async () => {
    const page = await open([all[0]], {});
    expect(page.querySelector(".as-or")).toBeNull();
  });

  it("on an admin host the plain card is there from the start, before the server has said which site this is", async () => {
    vi.resetModules();
    stubFetchRoutes({ "/api/auth/oidc": { body: all }, "/api/auth/me": { status: 401, body: {} } });
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", (u: string) => (String(u).includes("/api/config") ? new Promise(() => {}) : answer(u)));
    Object.assign(window.location, { hostname: "admin.rivolt.dev" });
    const Page = (await import("./LoginPage")).default;
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={["/login"]}><Page /></MemoryRouter></QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "Continue with Google" });
    expect(container.querySelector(".as")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("the admin site keeps its plain card", async () => {
    const page = await open(all, { signup_enabled: true, admin_only: true });
    expect(await screen.findByRole("heading", { name: "Sign in to Rivolt Admin" })).toBeTruthy();
    expect(page.querySelector(".as")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("the note under Continue with Apple", () => {
  const withApple = () =>
    stubFetchRoutes({
      "/api/auth/oidc": { body: [...providers, { name: "apple", display_name: "Apple", start_url: "/api/auth/oidc/apple/start" }] },
      "/api/auth/me": { status: 401, body: { error: "unauthorized" } },
      "/api/config": { body: {} },
    });

  it("warns a person who hides their email, once, under the buttons", async () => {
    withApple();
    login("/login");
    expect(await screen.findByText("Continue with Apple")).toBeTruthy();
    const notes = screen.getAllByText(/Signing in with Apple here, with your email hidden, would make a new, empty account/);
    expect(notes).toHaveLength(1);
  });

  it("is not shown where Apple is not a provider", async () => {
    stubFetchRoutes({
      "/api/auth/oidc": { body: providers },
      "/api/auth/me": { status: 401, body: { error: "unauthorized" } },
      "/api/config": { body: {} },
    });
    login("/login");
    expect(await screen.findByText("Continue with Google")).toBeTruthy();
    expect(screen.queryByText(/with your email hidden/)).toBeNull();
  });
});
