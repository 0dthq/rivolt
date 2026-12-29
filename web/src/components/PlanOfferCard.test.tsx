import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PlanOfferCard from "./PlanOfferCard";
import { backend } from "../lib/api";

vi.mock("../lib/config", () => ({ useTripPlannerEnabled: () => true }));

const me = (o: object = {}) => ({ plan: "pro", plan_phase: "trial", billing_enabled: true, ...o });
function show() {
  return render(
    <QueryClientProvider client={new QueryClient()}><MemoryRouter><PlanOfferCard /></MemoryRouter></QueryClientProvider>,
  );
}
const offer = () => document.querySelector("[data-plan-offer]");

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(backend, "whoami").mockResolvedValue(me() as never);
  vi.spyOn(backend, "savedTripsList").mockResolvedValue([]);
  vi.spyOn(backend, "listOwnedVehicles").mockResolvedValue({ vehicles: [{ rivian_vehicle_id: "veh-1" }, { rivian_vehicle_id: "veh-2" }] } as never);
  vi.spyOn(backend, "planStart").mockResolvedValue({ position: { lat: 41.2, lon: -100.5, at: "2026-10-12T16:00:00Z" } } as never);
  vi.spyOn(backend, "dismissProPrompt").mockResolvedValue(undefined as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Now's plan-a-trip offer", () => {
  it("starts from the truck and names the trial when both are true", async () => {
    show();
    await screen.findByText("Plan a trip from where your truck is");
    expect(offer()!.textContent).toContain("Included in your 30-day trial.");
    expect(screen.getByRole("link", { name: "Plan a trip" }).getAttribute("href")).toBe("/trips/plan");
  });
  it("promises neither without a position or a trial", async () => {
    vi.mocked(backend.planStart).mockResolvedValue({ position: null } as never);
    vi.mocked(backend.whoami).mockResolvedValue(me({ plan_phase: "pro", plan_source: "stripe" }) as never);
    show();
    await screen.findByText("Plan your first trip");
    expect(offer()!.textContent).not.toContain("trial");
  });
  it("asks about the truck the planner starts from, the first owned one", async () => {
    vi.mocked(backend.planStart).mockImplementation((id: string) => Promise.resolve({ position: id === "veh-2" ? { lat: 41.2, lon: -100.5, at: "" } : null }) as never);
    show();
    await screen.findByText("Plan your first trip");
    expect(backend.planStart).toHaveBeenCalledWith("veh-1");
    expect(backend.planStart).not.toHaveBeenCalledWith("veh-2");
  });
  it("goes for good when hidden", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Hide this" }));
    await waitFor(() => expect(offer()).toBeNull());
    expect(backend.dismissProPrompt).toHaveBeenCalledWith("plan_offer");
  });
  it.each([
    ["it was hidden on another device", () => vi.mocked(backend.whoami).mockResolvedValue(me({ pro_prompts_hidden: ["plan_offer"] }) as never)],
    ["a trip is saved", () => vi.mocked(backend.savedTripsList).mockResolvedValue([{ id: "t" }] as never)],
    ["a plan was made in this browser", () => localStorage.setItem("rivolt:trip-planner:last-trip:v1", JSON.stringify({ origin: null }))],
    ["planning is locked", () => vi.mocked(backend.whoami).mockResolvedValue(me({ planner_pro_only: true }) as never)],
    ["the account is paused", () => vi.mocked(backend.whoami).mockResolvedValue(me({ plan_phase: "paused" }) as never)],
  ])("is not shown once %s", async (_, set) => {
    set();
    show();
    await new Promise((r) => setTimeout(r, 30));
    expect(offer()).toBeNull();
  });
});
