import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { stubFetchRoutes } from "../test/fetchRoutes";

// The finish page (an approved sign-up link, ?token=) and its "What's next" box.
async function mount(keys: string[], path = "/signup?token=t0k3n") {
  vi.resetModules();
  stubFetchRoutes({
    "/api/config": { body: { features: { signup_enabled: true, demo_enabled: false, design_preview: keys } } },
    "/api/auth/oidc": { body: [] },
    "/api/auth/me": { status: 401, body: { error: "no" } },
    "/api/signup/token": { status: 410, body: { error: "gone" } },
    "/api/signup/request": { body: { ok: true, auto_approved: true } },
    "/api/signup/token/t0k3n": { body: { email: "a@b.c" } },
    "/api/events": { body: {} },
  });
  const { default: Page } = await import("./SignupPage");
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Page />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("finish page: What's next", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("key on: no 'same login' line and no GitHub walkthrough; a separate driver account is the safer way", async () => {
    await mount(["signup_v2"]);
    const box = await vi.waitFor(() => {
      const el = document.querySelector("[data-signup-next]");
      if (!el) throw new Error("no box");
      return el as HTMLElement;
    });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Set your password"); // the mail's button says the same
    expect(box.textContent).toContain("a separate driver account is safer");
    expect(document.body.textContent).not.toMatch(/same login you use/);
    expect(document.querySelector('a[href*="github.com"]')).toBeNull();
    expect(screen.getByRole("link", { name: "how" }).getAttribute("href")).toBe("/driver-account");
  });

  it("a second password that stops short says so once the field is left, not while typing", async () => {
    await mount(["signup_v2"]);
    const again = await screen.findByLabelText("Password again");
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "Correct-Horse-9" } });
    fireEvent.change(again, { target: { value: "Correct-Horse-" } });
    expect(screen.queryByText("The two passwords don't match.")).toBeNull();
    fireEvent.blur(again);
    expect(screen.getByText("The two passwords don't match.")).toBeTruthy();
    fireEvent.change(again, { target: { value: "Correct-Horse-9" } });
    expect(screen.queryByText("The two passwords don't match.")).toBeNull();
  });

  it("an expired link's message goes once a new link is sent", async () => {
    await mount(["signup_v2"], "/signup?token=used");
    await screen.findByText(/invalid or has expired/);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.co" } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a sign-up link" }));
    await screen.findByRole("heading", { name: "Check your inbox" });
    expect(screen.queryByText(/invalid or has expired/)).toBeNull();
  });

  it("at capacity: asks for the email to tell when a seat opens, promises no link and no next step", async () => {
    await mount(["signup_v2"], "/signup/full?email=new%40example.com&provider=google");
    await screen.findByRole("heading", { name: "We're at capacity" });
    expect(screen.getByText("All seats are taken right now. Leave your email and we'll tell you when one opens up.")).toBeTruthy();
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("new@example.com");
    expect((screen.getByRole("button", { name: "Tell me when there's a seat" }) as HTMLButtonElement).disabled).toBe(false);
    expect(document.body.textContent).not.toMatch(/What's next|sign-?up link/);
  });

  it("key off: today's box, unchanged", async () => {
    await mount([]);
    await screen.findByText(/same login you use in the Rivian/);
    expect(document.querySelector("[data-signup-next]")).toBeNull();
  });
});
