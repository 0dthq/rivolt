import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import PlanOfferCard from "./PlanOfferCard";
import { backend } from "../lib/api";
vi.mock("../lib/config", () => ({ useTripPlannerEnabled: () => true }));
// The cards under the offer are held until it is decided, so none of them jumps down when it arrives.
const me = { plan: "pro", plan_phase: "trial", billing_enabled: true };
let qc: QueryClient;
const ui = () => <QueryClientProvider client={qc}><MemoryRouter><PlanOfferCard><p>under</p></PlanOfferCard></MemoryRouter></QueryClientProvider>;
const tick = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const under = () => screen.queryByText("under");
const offer = () => document.querySelector("[data-plan-offer]");
beforeEach(() => {
  localStorage.clear();
  qc = new QueryClient();
  vi.spyOn(backend, "whoami").mockResolvedValue(me as never);
  vi.spyOn(backend, "savedTripsList").mockResolvedValue([]);
  vi.spyOn(backend, "listOwnedVehicles").mockResolvedValue({ vehicles: [{ rivian_vehicle_id: "v" }] } as never);
  vi.spyOn(backend, "planStart").mockResolvedValue({ position: null } as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("holds until start answers, then both", async () => {
  let go!: (v: unknown) => void;
  vi.mocked(backend.planStart).mockReturnValue(new Promise((r) => { go = r; }) as never);
  render(ui()); await tick();
  expect(under()).toBeNull(); expect(offer()).toBeNull();
  await act(async () => go({ position: null }));
  await waitFor(() => expect(under()).not.toBeNull()); expect(offer()).not.toBeNull();
});
it.each(["whoami", "savedTripsList", "listOwnedVehicles", "planStart"] as const)("releases after %s fails", async (k) => {
  vi.mocked(backend[k]).mockRejectedValue(new Error("x") as never);
  render(ui()); await tick(80);
  expect(under()).not.toBeNull();
});
it("me recovers on retry: children stay", async () => {
  vi.mocked(backend.whoami).mockRejectedValueOnce(new Error("x"));
  render(ui()); await tick(80); expect(under()).not.toBeNull();
  await tick(1500); expect(under()).not.toBeNull(); expect(offer()).not.toBeNull();
});
it("remount from cache is immediate", async () => {
  const r = render(ui()); await tick(80); r.unmount();
  render(ui()); expect(under()).not.toBeNull(); expect(offer()).not.toBeNull();
});
it("hidden: children shown", async () => {
  vi.mocked(backend.whoami).mockResolvedValue({ ...me, pro_prompts_hidden: ["plan_offer"] } as never);
  render(ui()); await tick(80); expect(under()).not.toBeNull(); expect(offer()).toBeNull();
});
