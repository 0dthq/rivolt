import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQueries, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useSettled } from "./useSettled";

const wrap = () => {
  const client = new QueryClient();
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};
const never = () => new Promise<number>(() => {});

describe("useSettled", () => {
  it("waits for a read that starts on another's answer", async () => {
    let answer!: (n: number) => void;
    const { result } = renderHook(
      () => {
        const first = useQuery({ queryKey: ["a"], queryFn: async () => 1 });
        useQuery({ queryKey: ["b"], enabled: !!first.data, queryFn: () => new Promise<number>((r) => (answer = r)) });
        return { first: first.data, settled: useSettled() };
      },
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.first).toBe(1));
    expect(result.current.settled).toBe(false);
    await act(async () => answer(2));
    await waitFor(() => expect(result.current.settled).toBe(true));
  });

  it("does not wait for the retries of a failed read", async () => {
    const { result } = renderHook(
      () => {
        useQuery({ queryKey: ["x"], retry: 3, retryDelay: 60_000, queryFn: () => Promise.reject(new Error("404")) });
        return useSettled(60_000);
      },
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current).toBe(true));
  });

  const after = (ms: number) => () => new Promise<number>((r) => setTimeout(() => r(ms), ms));
  // Settled or not at each time, with one read that never answers and others that answer at `answers`.
  const settledAt = async (answers: number[], times: number[]) => {
    vi.useFakeTimers();
    try {
      const { result, unmount } = renderHook(
        () => {
          useQuery({ queryKey: ["h"], queryFn: never });
          useQueries({ queries: answers.map((ms) => ({ queryKey: ["a", ms], queryFn: after(ms) })) });
          return useSettled(4000, 10_000);
        },
        { wrapper: wrap() },
      );
      const seen: boolean[] = [];
      let now = 0;
      for (const t of times) {
        await act(() => vi.advanceTimersByTimeAsync(t - now));
        now = t;
        seen.push(result.current);
      }
      unmount();
      return seen;
    } finally {
      vi.useRealTimers();
    }
  };

  it("counts the wait from the last read that came back", async () => {
    expect(await settledAt([3000], [6900, 7100])).toEqual([false, true]);
  });

  it("ends at the hard limit however long reads keep coming", async () => {
    expect(await settledAt([3000, 6000, 9000], [9900, 10_100])).toEqual([false, true]);
  });

  it("gives up on a read that hangs", async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(
        () => {
          useQuery({ queryKey: ["h"], queryFn: never });
          return useSettled(8000, 20_000);
        },
        { wrapper: wrap() },
      );
      expect(result.current).toBe(false);
      expect(document.documentElement.hasAttribute("data-settling")).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(8000));
      expect(result.current).toBe(true);
      expect(document.documentElement.hasAttribute("data-settling")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
