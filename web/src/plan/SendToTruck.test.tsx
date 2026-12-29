import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SendToTruck } from "./SendToTruck";

const mocks = vi.hoisted(() => ({ serviceEnabled: vi.fn(), canSendTrip: vi.fn(), sendTrip: vi.fn(), demo: false }));
vi.mock("../lib/api", async (orig) => {
  const m = await orig<typeof import("../lib/api")>();
  return { ...m, backend: { ...m.backend, serviceEnabled: mocks.serviceEnabled } };
});
vi.mock("./sendTrip", async (orig) => ({ ...(await orig<typeof import("./sendTrip")>()), sendAPI: { canSendTrip: mocks.canSendTrip, sendTrip: mocks.sendTrip } }));
vi.mock("../lib/demo", async (orig) => ({ ...(await orig<typeof import("../lib/demo")>()), inDemo: () => mocks.demo }));

const trip = {
  stops: [{ name: "Home", lat: 1, lon: 1 }, { name: "Diner", lat: 2, lon: 2 }, { name: "Fast charger", place_id: "c-1", lat: 2.5, lon: 2.5, planned: true as const }, { name: "Lake", lat: 3, lon: 3 }],
  avoid_adapter_required: false,
};
const sentStops = [trip.stops[0], trip.stops[1], { name: "Fast charger", place_id: "c-1", lat: 2.5, lon: 2.5 }, trip.stops[3]];
const show = (planAgain = false) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SendToTruck vehicleID="v1" vehicleName="Rowan" trip={trip} planAgain={planAgain} />
    </QueryClientProvider>,
  );
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));

describe("SendToTruck", () => {
  beforeEach(() => {
    mocks.demo = false;
    mocks.serviceEnabled.mockReset().mockResolvedValue({ prep: false, tracker: false, sendToTruck: true });
    mocks.canSendTrip.mockReset().mockResolvedValue(true);
    mocks.sendTrip.mockReset().mockResolvedValue({ result: "sent" });
  });
  afterEach(cleanup);

  it("says to plan again where a plan was made without the truck list, only to those who have the button", async () => {
    show(true);
    expect(await screen.findByText("Your trucks couldn't be loaded when this was planned. Plan again to send it to your truck.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    mocks.serviceEnabled.mockResolvedValue({ prep: false, tracker: false, sendToTruck: false });
    show(true);
    await settle();
    expect(screen.queryByText(/Plan again/)).toBeNull();
  });

  it("is absent in the demo, without the flag, and when the account may not send", async () => {
    mocks.demo = true;
    show();
    await settle();
    expect(screen.queryByText("Send to truck")).toBeNull();
    expect(mocks.serviceEnabled).not.toHaveBeenCalled();
    cleanup();

    mocks.demo = false;
    mocks.serviceEnabled.mockResolvedValue({ prep: true, tracker: true, sendToTruck: false });
    show();
    await settle();
    expect(screen.queryByText("Send to truck")).toBeNull();
    expect(mocks.canSendTrip).not.toHaveBeenCalled();
    cleanup();

    mocks.serviceEnabled.mockResolvedValue({ prep: false, tracker: false, sendToTruck: true });
    for (const answer of [() => Promise.resolve(false), () => Promise.reject(new Error("x"))]) {
      mocks.canSendTrip.mockImplementation(answer);
      show();
      await settle();
      expect(screen.queryByText("Send to truck")).toBeNull();
      cleanup();
    }
  });

  it("is off while a plan is being worked out, also with the confirmation open", async () => {
    const at = (planning: boolean) => (
      <QueryClientProvider client={client}>
        <SendToTruck vehicleID="v1" vehicleName="Rowan" trip={trip} planning={planning} />
      </QueryClientProvider>
    );
    const client = new QueryClient();
    const { rerender } = render(at(true));
    expect(((await screen.findByRole("button", { name: "Send to truck" })) as HTMLButtonElement).disabled).toBe(true);
    rerender(at(false));
    fireEvent.click(screen.getByRole("button", { name: "Send to truck" }));
    rerender(at(true));
    const go = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.click(go);
    await settle();
    expect(mocks.sendTrip).not.toHaveBeenCalled();
  });

  it("shows what goes and sends nothing until Send is pressed", async () => {
    show();
    fireEvent.click(await screen.findByText("Send to truck"));
    expect(screen.getByText("Send this trip to Rowan?")).toBeTruthy();
    expect(screen.getByText("2: Diner, Fast charger")).toBeTruthy();
    expect(screen.getByText("Lake")).toBeTruthy();
    expect(screen.getByText(/^Rivolt's charging stops go along as charging stops\. The truck may add or change/)).toBeTruthy();
    fireEvent.click(screen.getByText("Cancel"));
    expect(mocks.sendTrip).not.toHaveBeenCalled();
  });

  it("sends once for two quick presses, and says what Rivian answered", async () => {
    show();
    fireEvent.click(await screen.findByText("Send to truck"));
    const send = screen.getByText("Send");
    act(() => {
      send.click();
      send.click();
    });
    expect((await screen.findByRole("status")).textContent).toMatch(/^Rivian accepted the trip\./);
    fireEvent.click(screen.getByText("Send to truck"));
    expect(screen.queryByText(/no clear answer/)).toBeNull();
    expect(mocks.sendTrip).toHaveBeenCalledTimes(1);
    expect(mocks.sendTrip).toHaveBeenCalledWith("v1", { ...trip, stops: sentStops, send_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });

  it.each([["not_sent", "limit"], ["refused", undefined], ["sent", undefined]] as const)("says an earlier send is unclear until one went through: then %s %s", async (result, reason) => {
    mocks.sendTrip.mockResolvedValueOnce({ result: "unknown" }).mockResolvedValue({ result, reason });
    show();
    for (const answer of [/may or may not/, result === "sent" ? /accepted/ : result === "refused" ? /refused/ : /not sent/]) {
      fireEvent.click(await screen.findByText("Send to truck"));
      fireEvent.click(screen.getByText("Send"));
      await screen.findByText(answer);
    }
    fireEvent.click(screen.getByText("Send to truck"));
    expect(!!screen.queryByText(/^An earlier send got no clear answer/)).toBe(result !== "sent");
  });

  it("leaves Rivolt's charging stops out when the switch is off", async () => {
    show();
    fireEvent.click(await screen.findByText("Send to truck"));
    const box = screen.getByLabelText<HTMLInputElement>("Include Rivolt's charging stops");
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(screen.getByText("1: Diner")).toBeTruthy();
    fireEvent.click(screen.getByText("Send"));
    await screen.findByRole("status");
    expect(mocks.sendTrip.mock.calls[0][1].stops.map((s: { name: string }) => s.name)).toEqual(["Home", "Diner", "Lake"]);
  });

  it("does not try again when the answer is lost; a new press is a new send", async () => {
    mocks.sendTrip.mockRejectedValue(new TypeError("Failed to fetch"));
    show();
    fireEvent.click(await screen.findByText("Send to truck"));
    fireEvent.click(screen.getByText("Send"));
    expect((await screen.findByRole("status")).textContent).toMatch(/may or may not/);
    await settle();
    expect(mocks.sendTrip).toHaveBeenCalledTimes(1);
    const check = "An earlier send got no clear answer. Check the truck's screen first.";
    fireEvent.click(screen.getByText("Send to truck"));
    expect(screen.getByText(check)).toBeTruthy();
    fireEvent.click(screen.getByText("Cancel")); // looked at and left: still said the next time
    fireEvent.click(screen.getByText("Send to truck"));
    expect(screen.getByText(check)).toBeTruthy();
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() => expect(mocks.sendTrip).toHaveBeenCalledTimes(2));
    expect(mocks.sendTrip.mock.calls[0][1].send_id).not.toBe(mocks.sendTrip.mock.calls[1][1].send_id);
  });
});
