import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, backend } from "../lib/api";
import { NoTruckError, orNoTruck } from "./noTruck";
import { retryOnceAfterReconnect } from "./plannerHelpers";

const reconnecting = () => Object.assign(new ApiError(503, { error: "the vehicle's owner did not answer", class: "outage" }), { retryAfter: 5 });
const noVehicle = () => new ApiError(400, { error: "vehicle_id required (no vehicle linked to this user)" });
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
    for (const e of [new ApiError(400, { error: "at most 10 days" }), new ApiError(429, { error: "slow down" }), new ApiError(402, { error: "pro_required" })]) {
      expect(await refusal(e)).toBe(e);
    }
    expect(status).not.toHaveBeenCalled();
  });

  it("without a truck there is no waiting and no second try; a truck that is reconnecting still gets both", async () => {
    const wait = vi.fn(() => Promise.resolve());
    const run = vi.fn(() => Promise.reject(reconnecting()));
    const go = () => retryOnceAfterReconnect(() => orNoTruck(new QueryClient(), run), wait).catch(() => undefined);
    account({ authenticated: false });
    await go();
    expect(run).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    account({ authenticated: true });
    await go();
    expect(run).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(1);
  });
});
