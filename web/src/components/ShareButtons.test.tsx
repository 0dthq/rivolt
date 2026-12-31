import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Drive } from "../lib/api";

const postcard = vi.hoisted(() => vi.fn());
const paint = vi.hoisted(() => vi.fn(() => false));
const blob = vi.hoisted(() => vi.fn(async () => new Blob(["x"])));
vi.mock("../lib/config", () => ({ ensureConfig: vi.fn().mockResolvedValue({ features: {} }) }));
vi.mock("../lib/api", () => ({ backend: { drivePostcard: postcard, listOwnedVehicles: vi.fn().mockResolvedValue({ vehicles: [] }) } }));
vi.mock("../lib/demo", () => ({ inDemo: () => false }));
vi.mock("../lib/pictureFonts", () => ({ usePictureFonts: () => true, loadPictureFonts: vi.fn(), PREVIEW_CANVAS: {} }));
vi.mock("../lib/receiptCard", () => ({ MAP_BOX: { w: 1, h: 1 }, paintReceipt: paint, receiptBlob: blob }));
vi.mock("../map/shareBasemap", () => ({ renderShareBasemap: vi.fn().mockResolvedValue(null) }));

import { ShareTripButton } from "./ShareButtons";

const drive = { ID: "d1", StartedAt: "2026-10-19T14:32:00Z", EndedAt: "2026-10-19T15:00:00Z", DistanceMi: 5, EnergyUsedKWh: 2, StartSoCPct: 80, EndSoCPct: 78 } as unknown as Drive;
const ui = (d: Drive) => (
  <QueryClientProvider client={new QueryClient()}>
    <ShareTripButton drive={d} />
  </QueryClientProvider>
);
const open = () => fireEvent.click(screen.getByRole("button", { name: "Share drive" }));
const answer = { version: 1, distance_mi: 5, start: { label: "Start area" }, end: { label: "Destination area" }, route: { segments: ["abc"] } };

describe("Share drive on a drive", () => {
  afterEach(() => {
    cleanup();
    postcard.mockReset();
    paint.mockClear();
    window.localStorage.clear();
  });

  it("opens the receipt with nothing switched on, and offers the map once the trimmed route loads", async () => {
    postcard.mockResolvedValue(answer);
    render(ui(drive));
    open();
    const map = await screen.findByLabelText("Route map");
    expect((map as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole("button", { name: "Private" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByLabelText("Charging cost")).toBeNull();
    expect(postcard).toHaveBeenCalledWith("d1", false, expect.anything());
  });

  it("asks for names only once Places is on, and then puts them on the picture", async () => {
    postcard.mockImplementation((_id: string, places: boolean) => Promise.resolve(places ? { ...answer, start: { label: "Pasadena area" }, end: { label: "Azusa area" } } : answer));
    render(ui(drive));
    open();
    expect(screen.getByRole("heading", { name: "Share this drive" })).toBeTruthy();
    const places = await screen.findByLabelText("Places: towns");
    expect(postcard.mock.calls.every((c) => c[1] === false)).toBe(true);
    fireEvent.click(places);
    await waitFor(() => expect(screen.getByTestId("trip-receipt-says").textContent).toContain("start and destination areas"));
    expect(postcard).toHaveBeenLastCalledWith("d1", true, expect.anything());
  });

  it("does not carry one drive's route over to the next", async () => {
    postcard.mockResolvedValueOnce(answer);
    const { rerender } = render(ui(drive));
    open();
    await screen.findByLabelText("Route map");
    postcard.mockReturnValueOnce(new Promise(() => {}));
    rerender(ui({ ...drive, ID: "d2" } as Drive));
    await waitFor(() => expect(postcard).toHaveBeenCalledWith("d2", false, expect.anything()));
    expect(screen.queryByLabelText("Route map")).toBeNull();
  });

  it("has no map switch when the drive has no usable route", async () => {
    postcard.mockRejectedValue(new Error("no_route"));
    render(ui(drive));
    open();
    await waitFor(() => expect(postcard).toHaveBeenCalled());
    expect(screen.queryByLabelText("Route map")).toBeNull();
  });

  it.each([
    ["too_short", "This drive is too short for a map: its start and end are hidden, and little would be left, so the image leaves it out."],
    ["no_route", "This drive has no route to draw, so the image leaves the map out."],
  ])("says why a drive has no map, not that loading failed (%s)", async (code, line) => {
    postcard.mockRejectedValue(Object.assign(new Error(code), { body: { code } }));
    render(ui(drive));
    open();
    fireEvent.click(screen.getByRole("button", { name: "Full details" }));
    await waitFor(() => expect(screen.getByTestId("trip-card-missing").textContent).toBe(line));
  });

  it("draws the preview and the saved image on the paper chosen, and remembers it", async () => {
    postcard.mockResolvedValue(answer);
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    render(ui(drive));
    open();
    expect(screen.getByRole("button", { name: "Light" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    await waitFor(() => expect(paint.mock.calls.at(-1)).toContain("dark"));
    fireEvent.click(screen.getByRole("button", { name: "Save image" }));
    await waitFor(() => expect(blob).toHaveBeenCalledWith(expect.anything(), null, "dark"));
    expect(window.localStorage.getItem("rivolt.receiptTheme")).toBe("dark");
  });
});
