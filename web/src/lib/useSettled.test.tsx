import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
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

  it("ends after four seconds with a read still out, however late another one came back", async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(
        () => {
          useQuery({ queryKey: ["h"], queryFn: never });
          useQuery({ queryKey: ["late"], queryFn: () => new Promise<number>((r) => setTimeout(() => r(1), 3000)) });
          return useSettled();
        },
        { wrapper: wrap() },
      );
      expect(result.current).toBe(false);
      expect(document.documentElement.hasAttribute("data-settling")).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(3900));
      expect(result.current).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(result.current).toBe(true);
      expect(document.documentElement.hasAttribute("data-settling")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
