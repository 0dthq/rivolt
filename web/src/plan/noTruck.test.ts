import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, backend } from "../lib/api";
import { NoTruckError, orNoTruck } from "./noTruck";
import { retryAfterReconnect } from "./plannerHelpers";

const reconnecting = () => Object.assign(new ApiError(503, { error: "the vehicle's owner did not answer", class: "outage" }), { retryAfter: 5 });
const noVehicle = () => new ApiError(400, { error: "vehicle_id required (no vehicle linked to this user)" });
const signInAgain = () => new ApiError(401, { error: "re-authentication required", class: "user_action" });
const noDay = (error_class?: string) => ({ days: [], total: {}, failed_day: 1, error: "day 1 could not be planned", ...(error_class ? { error_class } : {}) });
const truck = { vehicles: [{ rivian_vehicle_id: "sample" }] } as Awaited<ReturnType<typeof backend.listOwnedVehicles>>;
const none = { vehicles: [] };

function account(status: { enabled?: boolean; authenticated: boolean; needs_reauth?: boolean }, owned = truck) {
  const s = vi.spyOn(backend, "rivianStatus").mockResolvedValue({ enabled: true, mfa_pending: false, ...status });
  vi.spyOn(backend, "listOwnedVehicles").mockResolvedValue(owned);
  return s;
}
const refusal = (err: unknown) => orNoTruck(new QueryClient(), () => Promise.reject(err)).then(() => null, (e: unknown) => e);
const reasonOf = async (err: unknown) => { const e = await refusal(err); return e instanceof NoTruckError ? e.reason : e; };

describe("orNoTruck", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names each way an account has no usable truck", async () => {
    account({ authenticated: false }, none);
    expect(await reasonOf(noVehicle())).toBe("unlinked");
    account({ authenticated: false });
    expect(await reasonOf(reconnecting())).toBe("disconnected");
    account({ authenticated: true, needs_reauth: true });
    expect(await reasonOf(signInAgain())).toBe("reauth");
    expect(await reasonOf(reconnecting())).toBe("reauth");
    account({ authenticated: true }, none);
    expect(await reasonOf(noVehicle())).toBe("no_truck");
  });

  it("leaves the refusal alone for a connected truck, a server without Rivian, and when the account cannot be read", async () => {
    const err = reconnecting();
    account({ authenticated: true });
    expect(await refusal(err)).toBe(err);
    account({ enabled: false, authenticated: false }, none);
    expect(await refusal(err)).toBe(err);
    account({ authenticated: false }).mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await refusal(err)).toBe(err);
  });

  it("does not ask about the account when Rivolt itself was the reason", async () => {
    const asked = account({ authenticated: false }, none);
    for (const cls of ["route_service", "busy"]) {
      const err = new ApiError(503, { error: "x", class: cls });
      expect(await refusal(err)).toBe(err);
    }
    expect(asked).not.toHaveBeenCalled();
  });

  it("reads the same refusals from a plan by days, which answers 200 with no day planned", async () => {
    const byDays = (a: unknown) => orNoTruck(new QueryClient(), () => Promise.resolve(a)).catch((e: unknown) => (e instanceof NoTruckError ? e.reason : e));
    account({ authenticated: false });
    expect(await byDays(noDay("outage"))).toBe("disconnected");
    expect(await byDays(noDay())).toBe("disconnected");
    account({ authenticated: true, needs_reauth: true });
    expect(await byDays(noDay("user_action"))).toBe("reauth");
    // A connected truck keeps the answer, and so does a trip whose first days were planned or whose failure is about something else.
    const connected = account({ authenticated: true });
    const a = noDay("outage");
    expect(await byDays(a)).toBe(a);
    connected.mockClear();
    for (const other of [{ ...noDay("outage"), failed_day: 2, days: [{}] }, noDay("rate_limited"), { days: [{}], total: {} }]) expect(await byDays(other)).toBe(other);
    expect(connected).not.toHaveBeenCalled();
  });

  it("does not hold the refusal back when the account's answer never comes", async () => {
    vi.useFakeTimers();
    try {
      account({ authenticated: false }).mockReturnValue(new Promise(() => {}));
      const err = reconnecting();
      const got = refusal(err);
      await vi.advanceTimersByTimeAsync(4000);
      expect(await got).toBe(err);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not look at the account for a plan that works or a refusal about the trip itself", async () => {
    const status = account({ authenticated: false }, none);
    expect(await orNoTruck(new QueryClient(), () => Promise.resolve("plan"))).toBe("plan");
    for (const e of [new ApiError(400, { error: "at most 10 days" }), new ApiError(401, { error: "sign in" }), new ApiError(429, { error: "slow down" }), new ApiError(402, { error: "pro_required" })]) {
      expect(await refusal(e)).toBe(e);
    }
    expect(status).not.toHaveBeenCalled();
  });

  it("without a truck there is no waiting and no second try; a truck that is reconnecting still waits and is asked again", async () => {
    const wait = vi.fn(() => Promise.resolve());
    const run = vi.fn(() => Promise.reject(reconnecting()));
    const go = () => retryAfterReconnect(() => orNoTruck(new QueryClient(), run), wait).catch(() => undefined);
    account({ authenticated: false });
    await go();
    expect(run).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    account({ authenticated: true });
    await go();
    expect(run).toHaveBeenCalledTimes(5); // once without a truck, then the try and three more
    expect(wait).toHaveBeenCalledTimes(3);
  });
});
