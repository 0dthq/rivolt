import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { ParkedSeries } from "../lib/api";
import { backend } from "../lib/api";
import { ParkedGraph, ParkedGraphPlaceholder, useParkedSeries } from "./ParkedGraph";

const pts = Array.from({ length: 5 }, (_, i) => ({ t: new Date(Date.UTC(2026, 10, 20, i)).toISOString(), soc: 70 - i, seg: 0 }));
const series = (since: string) => ({ version: 1, from: pts[0].t, to: pts[4].t, parked_since: since, parked: true, change_pct: -4, points: pts, sleeps: [], wakes: [], figures: null, projection: null }) as unknown as ParkedSeries;

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(({ id, on, km, soc }: { id: string; on: boolean; km?: number; soc?: number }) => useParkedSeries(id, on, km, soc), { wrapper, initialProps: { id: "a", on: true, km: 100 } as { id: string; on: boolean; km?: number; soc?: number } });
}

afterEach(() => vi.restoreAllMocks());

describe("useParkedSeries: the chip waits for an answer asked for after it was enabled", () => {
  it("hands back the saved series at once on return while the new one is out, and the chip waits", async () => {
    let release: (s: ParkedSeries) => void = () => {};
    const spy = vi.spyOn(backend, "vehicleParkedSeries").mockResolvedValueOnce(series("2026-11-20T01:00:00Z")).mockImplementationOnce(() => new Promise((r) => (release = r)));
    const h = setup();
    expect(h.result.current).toMatchObject({ series: null, pending: true, waiting: true });
    await waitFor(() => expect(h.result.current.series?.parked_since).toBe("2026-11-20T01:00:00Z"));
    h.rerender({ id: "a", on: false, km: 100 });
    expect(h.result.current.series).toBeNull();
    h.rerender({ id: "a", on: true, km: 100 });
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(h.result.current).toMatchObject({ pending: false, waiting: true, fresh: false });
    expect(h.result.current.series?.parked_since).toBe("2026-11-20T01:00:00Z");
    await act(async () => release(series("2026-11-20T09:00:00Z")));
    await waitFor(() => expect(h.result.current.series?.parked_since).toBe("2026-11-20T09:00:00Z"));
    expect(h.result.current).toMatchObject({ waiting: false, fresh: true });
  });

  it("drops the saved series of an earlier parking when the truck has driven since", async () => {
    let fail: (e: Error) => void = () => {};
    vi.spyOn(backend, "vehicleParkedSeries").mockResolvedValueOnce(series("2026-11-20T01:00:00Z")).mockImplementationOnce(() => new Promise((_, r) => (fail = r)));
    const h = setup();
    await waitFor(() => expect(h.result.current.series).not.toBeNull());
    h.rerender({ id: "a", on: false, km: 100 });
    h.rerender({ id: "a", on: true, km: 140 });
    expect(h.result.current).toMatchObject({ series: null, pending: true });
    await act(async () => fail(new Error("down")));
    await waitFor(() => expect(h.result.current.pending).toBe(false));
    expect(h.result.current.series).toBeNull();
  });

  it("holds no room on return to a truck already known to have nothing to graph", async () => {
    vi.spyOn(backend, "vehicleParkedSeries").mockResolvedValueOnce(null).mockImplementationOnce(() => new Promise(() => {}));
    const h = setup();
    await waitFor(() => expect(h.result.current.pending).toBe(false));
    h.rerender({ id: "a", on: false, km: 100 });
    h.rerender({ id: "a", on: true, km: 100 });
    expect(h.result.current).toMatchObject({ series: null, pending: false });
  });

  it("drops the saved series from before a charge where the truck stands", async () => {
    vi.spyOn(backend, "vehicleParkedSeries").mockResolvedValueOnce(series("2026-11-20T01:00:00Z")).mockImplementationOnce(() => new Promise(() => {}));
    const h = setup();
    await waitFor(() => expect(h.result.current.series).not.toBeNull());
    h.rerender({ id: "a", on: false, km: 100 });
    h.rerender({ id: "a", on: true, km: 100, soc: 99 });
    expect(h.result.current).toMatchObject({ series: null, pending: true });
  });

  it("asks again when a truck is switched back to within the app's 30 s fresh window", async () => {
    let n = 0;
    const spy = vi.spyOn(backend, "vehicleParkedSeries").mockImplementation(async () => series(`2026-11-20T0${++n}:00:00Z`));
    const h = setup();
    await waitFor(() => expect(h.result.current.series?.parked_since).toBe("2026-11-20T01:00:00Z"));
    h.rerender({ id: "b", on: true });
    await waitFor(() => expect(h.result.current.series?.parked_since).toBe("2026-11-20T02:00:00Z"));
    h.rerender({ id: "a", on: true });
    await waitFor(() => expect(h.result.current.series?.parked_since).toBe("2026-11-20T03:00:00Z"));
    expect(spy).toHaveBeenCalledTimes(3);
    expect(h.result.current.waiting).toBe(false);
  });

  it("starts a new wait for a second truck after the first one's 3 s have passed", async () => {
    vi.spyOn(backend, "vehicleParkedSeries").mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const h = setup();
      await act(async () => void vi.advanceTimersByTime(3100));
      expect(h.result.current.waiting).toBe(false);
      h.rerender({ id: "b", on: true });
      expect(h.result.current.waiting).toBe(true);
      await act(async () => void vi.advanceTimersByTime(3100));
      expect(h.result.current.waiting).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the graph's place past 3 s, until the answer is in", async () => {
    let release: (s: ParkedSeries) => void = () => {};
    vi.spyOn(backend, "vehicleParkedSeries").mockImplementation(() => new Promise((r) => (release = r)));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const h = setup();
      await act(async () => void vi.advanceTimersByTime(30_000));
      expect(h.result.current).toMatchObject({ pending: true, waiting: false });
      await act(async () => release(series("2026-11-20T01:00:00Z")));
      await waitFor(() => expect(h.result.current.pending).toBe(false));
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting when the read fails", async () => {
    vi.spyOn(backend, "vehicleParkedSeries").mockRejectedValue(new Error("down"));
    const h = setup();
    await waitFor(() => expect(h.result.current.waiting).toBe(false));
    expect(h.result.current.series).toBeNull();
  });
});

// jsdom measures nothing: the browser case in e2e/now-skeleton.pw.ts does. This holds the two to one room.
describe("the parked graph takes its placeholder's room", () => {
  const room = (el: HTMLElement) => el.lastElementChild!.className.split(" ").filter((c) => c.includes("min-h-")).sort();
  it.each([["a reading now", null], ["an old reading", Date.UTC(2026, 10, 20, 3)]])("%s", (_, oldAt) => {
    const figures = { asleep_today_s: 3600, wake_ups: 1, wake_cost_pct: 0.4, idle_pct_per_day: null, idle_mi_per_day: null };
    const waiting = render(<ParkedGraphPlaceholder old={oldAt != null} />).container.firstElementChild as HTMLElement;
    const drawn = render(<ParkedGraph series={{ ...series("2026-11-20T01:00:00Z"), figures } as unknown as ParkedSeries} unit="mi" nowPct={66} oldAt={oldAt} />).container.firstElementChild as HTMLElement;
    expect(room(waiting).length).toBeGreaterThan(0);
    expect(room(drawn)).toEqual(room(waiting));
  });
});
