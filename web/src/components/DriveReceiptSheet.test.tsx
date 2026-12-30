import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError, type Drive } from "../lib/api";

const postcard = vi.hoisted(() => vi.fn());
const paint = vi.hoisted(() => vi.fn(() => false));
vi.mock("../lib/config", () => ({ ensureConfig: vi.fn().mockResolvedValue({ features: {} }) }));
vi.mock("../lib/api", async (orig) => ({ ApiError: (await orig<typeof import("../lib/api")>()).ApiError, backend: { drivePostcard: postcard, listOwnedVehicles: vi.fn().mockResolvedValue({ vehicles: [] }) } }));
vi.mock("../lib/demo", () => ({ inDemo: () => false }));
vi.mock("../lib/pictureFonts", () => ({ usePictureFonts: () => true, loadPictureFonts: vi.fn(), PREVIEW_CANVAS: {} }));
vi.mock("../lib/receiptCard", () => ({ MAP_BOX: { w: 1, h: 1 }, paintReceipt: paint, receiptBlob: vi.fn() }));
vi.mock("../map/shareBasemap", () => ({ renderShareBasemap: vi.fn().mockResolvedValue(null) }));

import { buildDriveReceiptModel, driveReceiptSays } from "../lib/driveReceipt";
import { FULL_CARD } from "../lib/shareParts";
import { ShareTripButton } from "./ShareButtons";

const drive = { ID: "d1", StartedAt: "2026-10-19T14:32:00Z", EndedAt: "2026-10-19T15:00:00Z", DistanceMi: 5, EnergyUsedKWh: 2, StartSoCPct: 80, EndSoCPct: 78, estimated_cost: 2, estimated_currency: "USD" } as unknown as Drive;
const answer = { version: 1, distance_mi: 5, start: { label: "Start area" }, end: { label: "Destination area" }, route: { segments: ["abc"] } };
const named = { ...answer, start: { label: "Pasadena area" }, end: { label: "Azusa area" } };
const open = (d: Drive, last?: object) => {
  const qc = new QueryClient();
  qc.setQueryData(["auth", "me"], { user_id: "u1" });
  if (last) window.localStorage.setItem("rivolt.driveReceipt.u1", JSON.stringify(last));
  render(
    <QueryClientProvider client={qc}>
      <ShareTripButton drive={d} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Share drive" }));
};
const says = () => screen.getByTestId("trip-receipt-says").textContent;
const canSave = () => !(screen.getByRole("button", { name: "Save image" }) as HTMLButtonElement).disabled;

afterEach(() => {
  cleanup();
  postcard.mockReset();
  paint.mockClear();
  window.localStorage.clear();
});

it("only the cost is on and the route is still loading: no time of day", () => {
  postcard.mockReturnValue(new Promise(() => {}));
  open(drive, { cost: true });
  expect(says()).not.toContain("start and end time");
});

it("only the cost is on and the route couldn't be loaded: no time of day", async () => {
  let fail: (e: Error) => void = () => {};
  postcard.mockReturnValue(new Promise((_, rej) => (fail = rej)));
  open(drive, { cost: true });
  fail(new Error("offline"));
  await new Promise((r) => setTimeout(r, 0));
  expect(says()).not.toContain("start and end time");
});

it("a mix kept from another drive never adds the time of day on a drive without a cost", async () => {
  postcard.mockImplementation((_id: string, places: boolean) => Promise.resolve(places ? named : answer));
  open({ ...drive, estimated_cost: undefined } as Drive, { places: true, map: true });
  await waitFor(() => expect(canSave()).toBe(true));
  expect(says()).not.toContain("start and end time");
});

it("names that couldn't be loaded don't take the map's switch away", async () => {
  postcard.mockImplementation((_id: string, places: boolean) => (places ? Promise.reject(new Error("offline")) : Promise.resolve(answer)));
  open(drive);
  fireEvent.click(await screen.findByLabelText("Places: towns"));
  await screen.findByTestId("trip-card-missing");
  expect(screen.queryByLabelText("Route map")).not.toBeNull();
});

it("a time written without a colon (Canadian French) is still said", () => {
  const real = Date.prototype.toLocaleTimeString;
  const spy = vi.spyOn(Date.prototype, "toLocaleTimeString").mockImplementation(function (this: Date, _l, o) {
    return real.call(this, "fr-CA", o);
  });
  const m = buildDriveReceiptModel(drive, { model: "R1T", unit: "mi", parts: FULL_CARD, segments: ["abc"], full: true, sample: false });
  spy.mockRestore();
  expect(driveReceiptSays(m)).toContain("start and end time");
});

it("Full details, chosen by the user, adds the time of day", async () => {
  postcard.mockImplementation((_id: string, places: boolean) => Promise.resolve(places ? named : answer));
  open(drive);
  await waitFor(() => expect(canSave()).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "Full details" }));
  await waitFor(() => expect(says()).toContain("start and end time"));
  expect(screen.getByRole("button", { name: "Full details" }).getAttribute("aria-pressed")).toBe("true");
});

it("a merged round trip offers no places: its id is the first leg's, which ends at the first stop", async () => {
  postcard.mockImplementation((_id: string, places: boolean) => Promise.resolve(places ? named : answer));
  open({ ...drive, round_trip_legs: 3 } as Drive, { places: true, map: true });
  await waitFor(() => expect(canSave()).toBe(true));
  expect(screen.queryByLabelText("Places: towns")).toBeNull();
  expect(postcard.mock.calls.some((c) => c[1] === true)).toBe(false);
  expect(says()).toContain("No places are named");
});

it("Full details, then switches turned off: no time of day when the sheet opens again and the route is still loading", async () => {
  postcard.mockImplementation((_id: string, places: boolean) => Promise.resolve(places ? named : answer));
  open(drive);
  await waitFor(() => expect(canSave()).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "Full details" }));
  await waitFor(() => expect(says()).toContain("start and end time"));
  fireEvent.click(await screen.findByLabelText("Places: towns"));
  fireEvent.click(await screen.findByLabelText("Route map"));
  expect(says()).not.toContain("start and end time");
  cleanup();
  postcard.mockReturnValue(new Promise(() => {}));
  open(drive);
  expect(says()).not.toContain("start and end time");
});

// The same thing on the next drive the sheet is opened on, where the switch that was moved is one that drive doesn't have.
const chooseFullThenTurnOff = async (...switches: string[]) => {
  postcard.mockImplementation((_id: string, places: boolean) => Promise.resolve(places ? named : answer));
  open(drive);
  await waitFor(() => expect(canSave()).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "Full details" }));
  await waitFor(() => expect(says()).toContain("start and end time"));
  for (const s of switches) fireEvent.click(await screen.findByLabelText(s));
  cleanup();
};

it.each([
  ["Places off, then a merged round trip", ["Places: towns"], { round_trip_legs: 3 }],
  ["Cost off, then a drive with no cost", ["Charging cost"], { estimated_cost: undefined }],
  ["every switch off, then a short drive with no cost and no route", ["Places: towns", "Route map", "Charging cost"], { estimated_cost: undefined }],
] as [string, string[], Partial<Drive>][])("%s: no time of day", async (name, off, next) => {
  await chooseFullThenTurnOff(...off);
  if (name.includes("no route")) postcard.mockReturnValue(new Promise(() => {}));
  open({ ...drive, ...next } as Drive);
  await new Promise((r) => setTimeout(r, 0));
  expect(says()).not.toContain("start and end time");
});

// A merged round trip: the server's route is per drive, so each leg's is asked for.
const leg = (ID: string, EndLat: number, EndLon: number) => ({ ID, StartedAt: drive.StartedAt, EndedAt: drive.EndedAt, DistanceMi: 5, EndLat, EndLon, parkedMinAfter: null });
const roundTrip = { ...drive, StartLat: 30, StartLon: -97, round_trip_legs: 3, round_trip_leg_list: [leg("d1", 30.2, -97), leg("d2", 30.5, -97), leg("d3", 30, -97)] } as Drive;
const painted = () => (paint.mock.calls.at(-1) as unknown as [unknown, { map: string[] | null; ways?: { each: string[]; there: string; back: string } }])[1];
const legAnswer = (id: string) => Promise.resolve({ ...answer, route: { segments: [`seg-${id}`] } });

it("a merged round trip maps every leg, there to the farthest stop and back from it", async () => {
  postcard.mockImplementation(legAnswer);
  open(roundTrip, { map: true });
  await waitFor(() => expect(painted().map).toEqual(["seg-d1", "seg-d2", "seg-d3"]));
  expect(painted().ways).toEqual({ each: ["out", "out", "back"], there: "There", back: "Back" });
  expect(postcard.mock.calls.map((c) => [c[0], c[1]])).toEqual([["d1", false], ["d2", false], ["d3", false]]);
});

it("a leg with nothing to show is left off the map, the others stay", async () => {
  postcard.mockImplementation((id: string) => (id === "d2" ? Promise.reject(new ApiError(409, { code: "too_short" })) : legAnswer(id)));
  open(roundTrip, { map: true });
  await waitFor(() => expect(painted().map).toEqual(["seg-d1", "seg-d3"]));
  expect(painted().ways?.each).toEqual(["out", "back"]);
});

it("a leg that couldn't be loaded leaves no half map under the whole trip's miles", async () => {
  postcard.mockImplementation((id: string) => (id === "d3" ? Promise.reject(new Error("offline")) : legAnswer(id)));
  open(roundTrip, { map: true });
  await screen.findByTestId("trip-card-missing");
  expect(painted().map).toBeNull();
});
