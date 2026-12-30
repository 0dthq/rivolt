import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import TruckPage from "./TruckPage";

// While data is in flight the Truck tab must not show final-state
// copy ("No sleep data yet") or a bordered placeholder that never fills.
function stubFetch(handlers: Record<string, () => Promise<{ status: number; body: unknown }>>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split("?")[0];
      const key = Object.keys(handlers).sort((a, b) => b.length - a.length).find((k) => path.startsWith(k));
      const { status, body } = key ? await handlers[key]() : { status: 404, body: "nf" };
      return {
        ok: status < 300,
        status,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(body),
        json: async () => body,
      } as unknown as Response;
    }),
  );
}
const never = () => new Promise<never>(() => {});
const ok = (body: unknown) => async () => ({ status: 200, body });

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <TruckPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("TruckPage loading states", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  for (const [name, handlers] of [
    ["the sign-in state", { "/api/settings/rivian": never }],
    ["the truck list", { "/api/settings/rivian": ok({ enabled: true, authenticated: true, mfa_pending: false }), "/api/vehicles": never }],
  ] as const) {
    it(`does not tell a connected user to connect while ${name} is loading`, async () => {
      stubFetch(handlers);
      renderPage();
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.queryByText(/Connect your Rivian/)).toBeNull();
      expect(screen.getByRole("status", { name: "Loading your truck" })).toBeInTheDocument();
    });
  }

  it("says the truck could not be loaded, not 'connect', when the list fails", async () => {
    stubFetch({
      "/api/settings/rivian": ok({ enabled: true, authenticated: true, mfa_pending: false }),
      "/api/vehicles": async () => ({ status: 500, body: "boom" }),
    });
    renderPage();
    // The query retries once, a second later, before it gives up.
    expect(await screen.findByText(/Couldn't load your truck/, undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.queryByText(/Connect your Rivian/)).toBeNull();
  });

  it("tells a connected account with no truck so, not to connect", async () => {
    stubFetch({ "/api/settings/rivian": ok({ enabled: true, authenticated: true, mfa_pending: false }), "/api/vehicles": ok([]) });
    renderPage();
    expect(await screen.findByText(/No truck found on your Rivian account yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Connect your Rivian/)).toBeNull();
  });

  it("asks for a new sign-in, not another try, when Rivian ended the old one", async () => {
    stubFetch({
      "/api/settings/rivian": ok({ enabled: true, authenticated: true, mfa_pending: false, needs_reauth: true }),
      "/api/vehicles": async () => ({ status: 401, body: { error: "sign in again", class: "user_action" } }),
    });
    renderPage();
    expect(await screen.findByRole("link", { name: "Reconnect your Rivian" }, { timeout: 4000 })).toHaveAttribute("href", "/settings?tab=account");
    expect(screen.queryByText(/Try again/)).toBeNull();
  });

  it("asks an account with no Rivian sign-in to connect", async () => {
    stubFetch({ "/api/settings/rivian": ok({ enabled: true, authenticated: false, mfa_pending: false }) });
    renderPage();
    expect(await screen.findByText(/Connect your Rivian/)).toBeInTheDocument();
  });

  it("shows skeletons, not 'No sleep data yet' or a missing drain card, while they load", async () => {
    stubFetch({
      "/api/settings/rivian": ok({ enabled: true, authenticated: true, mfa_pending: false }),
      "/api/vehicles/v1/drain": never,
      "/api/vehicles/v1/sleep-health": never,
      "/api/vehicles/v1/state": ok({}),
      "/api/vehicles/v1/pack-health": ok({ samples: [], headline: {} }),
      "/api/sleep-activity": never,
      "/api/vehicles/v1/lease": async () => ({ status: 404, body: "no lease" }), // else the next key answers it with the vehicle list
      "/api/vehicles": ok([{ id: "v1", name: "Tank" }]),
      "/api/state": ok({}),
    });
    renderPage();
    await waitFor(() => expect(screen.getByText("Sleep and idle-awake")).toBeInTheDocument());
    expect(screen.queryByText(/No sleep data yet/)).toBeNull();
    expect(screen.getByLabelText("Loading sleep data")).toBeInTheDocument();
    // The drain slot shows a titled skeleton while it loads (never an empty
    // bordered box), and it is not the real card yet.
    const skel = screen.getByTestId("drain-skeleton");
    expect(skel).toHaveTextContent("Parked drain");
    expect(screen.queryByLabelText("Parked drain")).toBeNull();
  });

  it("removes the drain skeleton when the endpoint is absent (404): no card, no empty box", async () => {
    stubFetch({
      "/api/settings/rivian": ok({ enabled: true, authenticated: true, mfa_pending: false }),
      "/api/vehicles/v1/drain": async () => ({ status: 404, body: "not found" }),
      "/api/vehicles/v1/state": ok({}),
      "/api/vehicles/v1/pack-health": ok({ samples: [], headline: {} }),
      "/api/sleep-activity": ok([]),
      "/api/vehicles/v1/lease": async () => ({ status: 404, body: "no lease" }), // else the next key answers it with the vehicle list
      "/api/vehicles": ok([{ id: "v1", name: "Tank" }]),
      "/api/state": ok({}),
    });
    renderPage();
    await waitFor(() => expect(screen.getByText("Sleep and idle-awake")).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByTestId("drain-skeleton")).toBeNull());
    expect(screen.queryByLabelText("Parked drain")).toBeNull();
  });
});

describe("TruckPage period", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("has its picker in the sleep card, not in the page header, and loads the period picked there", async () => {
    stubFetch({
      "/api/settings/rivian": ok({ enabled: true, authenticated: true, mfa_pending: false }),
      // The other cards have no data here.
      "/api/vehicles/v1/": async () => ({ status: 404, body: "not found" }),
      "/api/vehicles/v1/state": ok({}),
      "/api/vehicles/v1/pack-health": ok({ samples: [], headline: {} }),
      "/api/sleep-activity": ok([]),
      "/api/vehicles/v1/lease": async () => ({ status: 404, body: "no lease" }), // else the next key answers it with the vehicle list
      "/api/vehicles": ok([{ id: "v1", name: "Tank" }]),
      "/api/state": ok({}),
    });
    const { container } = renderPage();
    const card = (await screen.findByText("Sleep and idle-awake")).closest("section")!;
    const picker = within(card).getByRole("group", { name: "Time scope" });
    expect(screen.getAllByRole("group", { name: "Time scope" })).toEqual([picker]);
    expect(container.querySelector("[data-ui-header]")!.querySelector(".ui-period")).toBeNull();

    const asked = () =>
      vi.mocked(fetch).mock.calls.map(([u]) => new URL(String(u), "http://x")).filter((u) => u.pathname === "/api/sleep-activity");
    await waitFor(() => expect(asked()).toHaveLength(1));
    fireEvent.click(within(picker).getByRole("button", { name: "Previous period" }));
    await waitFor(() => expect(asked()).toHaveLength(2));
    const [now, before] = asked().map((u) => u.searchParams.get("since")!);
    expect(Date.parse(before)).toBeLessThan(Date.parse(now));
    expect(asked()[1].searchParams.get("until")).toBeTruthy();
  });
});
