import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { PausedView, PlanNotice } from "./PlanSurfacesLazy";
import { surfaces, withPlanSurfaces } from "../lib/planSurfaces";

afterEach(cleanup);
vi.mock("../lib/config", async (orig) => ({ ...(await orig<typeof import("../lib/config")>()), useDesignPreview: () => false }));

function show(plan: Record<string, unknown>) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["auth", "me"], { user_id: "u1", billing_enabled: true, ...plan });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <PlanNotice />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

// The banner is loaded only for the states that have one, so a state missed here would silently lose its banner.
describe("the lazy plan banner", () => {
  it.each([
    ["trial", { plan: "pro", plan_phase: "trial", plan_trial_ends: new Date(Date.now() + 2 * 86_400_000).toISOString() }],
    ["grace after a trial", { plan: "pro", plan_phase: "grace", plan_trial_grace_ends: new Date(Date.now() + 2 * 86_400_000).toISOString() }],
    ["lapsed", { plan: "free", plan_ended_at: "2025-01-05T00:00:00Z" }],
    ["a failed payment", { plan: "pro", plan_source: "stripe", plan_grace_ends: "2027-01-05T00:00:00Z" }],
  ])("shows the banner: %s", async (_name, plan) => {
    const { container } = show(plan);
    await vi.waitFor(() => expect(container.querySelector("[data-plan-notice]")).not.toBeNull());
  });

  it.each([
    ["billing off", { billing_enabled: false, plan: "free" }],
    ["paid", { plan: "pro", plan_source: "stripe" }],
    ["free", { plan: "free" }],
  ])("asks for nothing: %s", (_name, plan) => {
    const { container } = show(plan);
    expect(container.innerHTML).toBe("");
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("the chunks arrive with whoami", () => {
  it("has the banner in the first render, so nothing moves", async () => {
    await withPlanSurfaces({ billing_enabled: true, plan: "free", plan_ended_at: "2025-01-05T00:00:00Z" } as never);
    const { container } = show({ plan: "free", plan_ended_at: "2025-01-05T00:00:00Z" });
    expect(container.querySelector("[data-plan-notice]")).not.toBeNull();
  });

  it("never shows nothing or the page in place of a paused view that did not load", async () => {
    surfaces.Paused = undefined;
    vi.resetModules();
    vi.doMock("./PausedView", () => {
      throw new Error("chunk gone");
    });
    const { PausedView: Fresh } = await import("./PlanSurfacesLazy");
    render(<Fresh state={{ kind: "paused", endedOn: null }} />);
    expect(await screen.findByText("This screen did not load. Check your connection and reload.")).toBeTruthy();
    vi.doUnmock("./PausedView");
    expect(PausedView).toBeTruthy();
  });
});
