import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import IOSInstallBanner from "./IOSInstallBanner";
import { INSTALL_BANNER_SEEN } from "../lib/installBanner";

const status = vi.fn();
vi.mock("../lib/api", () => ({ backend: { rivianStatus: () => status() } }));

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
const bar = () => screen.queryByText(/Add to Home Screen/);
const seen = () => localStorage.getItem(INSTALL_BANNER_SEEN);

function show(path = "/") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}><IOSInstallBanner /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  status.mockReset().mockResolvedValue({ enabled: true, authenticated: true });
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows once a truck is connected, and is then marked as seen", async () => {
  show();
  expect(await screen.findByText(/Add to Home Screen/)).toBeTruthy();
  expect(seen()).toBe("1");
});

it("before a truck is connected it neither shows nor counts as seen", async () => {
  status.mockResolvedValue({ enabled: true, authenticated: false });
  show();
  await vi.waitFor(() => expect(status).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(bar()).toBeNull();
  expect(seen()).toBeNull();
});

it("already seen, or not an iPhone: nothing, and no request", async () => {
  localStorage.setItem(INSTALL_BANNER_SEEN, "1");
  show();
  cleanup();
  localStorage.clear();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
  show();
  await new Promise((r) => setTimeout(r, 20));
  expect(bar()).toBeNull();
  expect(status).not.toHaveBeenCalled();
});
