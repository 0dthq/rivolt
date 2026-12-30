import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backend } from "../lib/api";
import { NextStopSwitch } from "./NextStopSwitch";

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextStopSwitch tripId="t1" />
    </QueryClientProvider>,
  );

describe("NextStopSwitch", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("is off until turned on, and saves the choice", async () => {
    vi.spyOn(backend, "nextStopSwitch").mockResolvedValue({ on: false, stops: 2 });
    const set = vi.spyOn(backend, "setNextStopSwitch").mockResolvedValue({ on: true, stops: 2 });
    show();
    const box = (await screen.findByRole("checkbox", { name: /Tell me when I can drive on/ })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(box.checked).toBe(true));
    expect(set).toHaveBeenCalledWith("t1", true);
  });

  it("says notifications are needed only while this browser is not subscribed", async () => {
    vi.spyOn(backend, "nextStopSwitch").mockResolvedValue({ on: false, stops: 2 });
    show();
    await screen.findByText(/Needs notifications on/);
    cleanup();
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal("Notification", { permission: "granted" });
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { ready: Promise.resolve({ pushManager: { getSubscription: async () => ({}) } }) } });
    show();
    await screen.findByRole("checkbox");
    await waitFor(() => expect(screen.queryByText(/Needs notifications on/)).toBeNull());
    Reflect.deleteProperty(navigator, "serviceWorker");
    vi.unstubAllGlobals();
  });

  it("is absent for a plan with no charge stop", async () => {
    const get = vi.spyOn(backend, "nextStopSwitch").mockResolvedValue({ on: false, stops: 0 });
    show();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
