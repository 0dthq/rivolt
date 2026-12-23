import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NotificationsPanel } from "./SettingsPage";

// jsdom has no Web Push: the same position as a phone browser that cannot subscribe, on an account whose switches are all
// on the iPhone app.
function server(on: Record<string, boolean>) {
  const offs: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const res = (status: number, body: unknown) =>
        ({ ok: status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(body) }) as unknown as Response;
      if (url.startsWith("/api/push/status")) return res(200, { enabled: true, subscription_count: 0, on });
      if (url.startsWith("/api/push/off")) {
        const kind = JSON.parse(String(init?.body)).kind as string;
        offs.push(kind);
        on[kind] = false;
        return res(200, { ok: true, devices_changed: 1 });
      }
      return res(404, {});
    }),
  );
  return offs;
}

const renderPanel = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NotificationsPanel />
    </QueryClientProvider>,
  );

describe("notification stops for devices other than this browser", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("offers a stop for each kind another device has on, and removes it once stopped", async () => {
    const offs = server({ plug_in_reminder: true, milestones: true, left_open: false });
    renderPanel();
    expect(await screen.findByText(/On for another device on your account/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Stop plug-in reminders" }));
    expect(await screen.findByText("Turned off on all your devices.")).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Stop plug-in reminders" })).toBeNull());
    expect(screen.getByRole("button", { name: "Stop milestone notifications" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop left-open notifications" })).toBeNull();
    expect(offs).toEqual(["plug_in_reminder"]);
  });

  it("offers nothing when no device has a kind on", async () => {
    server({ plug_in_reminder: false, milestones: false, left_open: false });
    renderPanel();
    await screen.findByText(/Web Push API/);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
