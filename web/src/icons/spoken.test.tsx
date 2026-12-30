// Where an icon is the only thing that says a state, it has a name: a typed sign was read aloud, a hidden icon is not.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ledgerMonthFixture } from "../lib/ledger";
import { stubFetchRoutes } from "../test/fetchRoutes";

vi.mock("../lib/config", async (orig) => ({ ...(await orig<typeof import("../lib/config")>()), useDesignPreview: () => true }));

const at = async (path: string, Page: () => React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Page />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("states that only an icon shows", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("says which password rules are met", async () => {
    stubFetchRoutes({
      "/api/config": { body: { features: { signup_enabled: true, design_preview: [] } } },
      "/api/auth/oidc": { body: [] },
      "/api/auth/me": { status: 401, body: {} },
      "/api/signup/token/abc": { body: { email: "a@b.c" } },
    });
    const { default: SignupPage } = await import("../pages/SignupPage");
    const { container } = await at("/signup?token=abc", SignupPage);
    await screen.findByDisplayValue("a@b.c");
    fireEvent.change(container.querySelector('input[type="password"]')!, { target: { value: "abcdefghijkl" } });
    expect(screen.getAllByRole("img", { name: "Met:" })).toHaveLength(2); // length and lowercase
    expect(screen.getAllByRole("img", { name: "Not met:" })).toHaveLength(3);
  });

  it("says which way spending went against the month before", async () => {
    const m = { ...ledgerMonthFixture("2026-10"), is_current_month: false };
    const before = { period: "2026-09", spend: { ...m.spend, total: 1 }, range: m.range, first_activity_at: null };
    stubFetchRoutes({
      "/api/vehicles": { body: [] },
      "/api/ledger/monthly": { body: m },
      "/api/ledger/summary": { body: { version: 1, tz: m.tz, currency: "USD", months: [before] } },
    });
    const { default: MoneyPage } = await import("../pages/MoneyPage");
    await at("/money", MoneyPage);
    expect(await screen.findByRole("img", { name: "Up" })).toBeInTheDocument();
  });
});
