import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { backend, type Charge } from "../lib/api";
import { WhichCharger } from "./WhichCharger";

const show = (charge: Partial<Charge>) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WhichCharger charge={{ ID: "c1", ...charge } as Charge} />
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("WhichCharger", () => {
  it("says nothing unless there is a name or a question", () => {
    const { container } = show({});
    expect(container.innerHTML).toBe("");
  });

  it("saves a typed name, saying how many earlier charges it would fill and filling them only when ticked", async () => {
    vi.spyOn(backend, "chargerChoices").mockResolvedValue({ choices: [{ name: "Mall lot" }], earlier: 3 });
    const save = vi.spyOn(backend, "nameCharger").mockResolvedValue({ charger_id: "o1", filled: 0 });
    show({ charger_ask: true });
    fireEvent.click(screen.getByText("Which charger was this?"));
    await screen.findByText(/Also name 3 earlier charges/);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Springfield Motors" } });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(save).toHaveBeenCalledWith("c1", { name: "Springfield Motors", network: "", fill_earlier: false }));
  });

  it("offers the guess as a question and saves it only on yes", async () => {
    vi.spyOn(backend, "chargerChoices").mockResolvedValue({ choices: [], guesses: ["Springfield Motors"], likely: true, earlier: 0 });
    const save = vi.spyOn(backend, "nameCharger").mockResolvedValue({ charger_id: "o1", filled: 0 });
    show({ charger_ask: true });
    await screen.findByText("Probably at Springfield Motors. Is that right?");
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Yes"));
    await waitFor(() => expect(save).toHaveBeenCalledWith("c1", { name: "Springfield Motors" }));
  });

  it("says how many earlier charges it can name, names them on a second tap and can undo", async () => {
    vi.spyOn(backend, "chargerChoices").mockResolvedValue({ choices: [], guesses: ["Springfield Motors"], likely: true, earlier: 2 });
    const save = vi.spyOn(backend, "nameCharger").mockResolvedValueOnce({ charger_id: "o1", filled: 0 }).mockResolvedValueOnce({ charger_id: "o1", filled: 2 });
    const unfill = vi.spyOn(backend, "unfillOwnCharger").mockResolvedValue({ removed: 2 });
    const client = new QueryClient();
    const at = (c: Partial<Charge>) => (
      <QueryClientProvider client={client}>
        <WhichCharger charge={{ ID: "c1", ...c } as Charge} />
      </QueryClientProvider>
    );
    const view = render(at({ charger_ask: true }));
    fireEvent.click(await screen.findByText("Yes"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    view.rerender(at({ charger_name: "Springfield Motors" }));
    fireEvent.click(await screen.findByText("Name them"));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith("c1", { own_id: "o1", fill_earlier: true }));
    fireEvent.click(await screen.findByText("Undo"));
    await waitFor(() => expect(unfill).toHaveBeenCalledWith("o1"));
  });

  it("offers the other guesses after Somewhere else, not the one turned down", async () => {
    vi.spyOn(backend, "chargerChoices").mockResolvedValue({ choices: [], guesses: ["Springfield Motors", "Fuel Stop", "Mall"], likely: true, earlier: 0 });
    show({ charger_ask: true });
    fireEvent.click(await screen.findByText("Somewhere else"));
    expect(screen.queryByRole("button", { name: "Springfield Motors" })).toBeNull();
    screen.getByRole("button", { name: "Fuel Stop" });
    screen.getByRole("button", { name: "Mall" });
    screen.getByRole("textbox", { name: "Name" });
  });

  it("asks openly with up to three names when none is probable, and a tap saves", async () => {
    vi.spyOn(backend, "chargerChoices").mockResolvedValue({ choices: [], guesses: ["Springfield Motors", "Fuel Stop", "Mall"], likely: false, earlier: 0 });
    const save = vi.spyOn(backend, "nameCharger").mockResolvedValue({ charger_id: "o1", filled: 0 });
    show({ charger_ask: true });
    fireEvent.click(await screen.findByRole("button", { name: "Fuel Stop" }));
    expect(screen.queryByText(/Probably/)).toBeNull();
    await waitFor(() => expect(save).toHaveBeenCalledWith("c1", { name: "Fuel Stop" }));
  });

  it("puts a settled network of the charge in the form, and not a guessed one", () => {
    vi.spyOn(backend, "chargerChoices").mockResolvedValue({ choices: [], earlier: 0 });
    show({ charger_offer: "network", network: "EVgo", cost_source: "user" });
    fireEvent.click(screen.getByRole("button", { name: "Name the charger" }));
    expect((screen.getByRole("textbox", { name: /Network/ }) as HTMLInputElement).value).toBe("EVgo");
    cleanup();
    show({ charger_offer: "network", network: "EVgo", network_state: "estimated" });
    fireEvent.click(screen.getByRole("button", { name: "Name the charger" }));
    expect((screen.getByRole("textbox", { name: /Network/ }) as HTMLInputElement).value).toBe("");
  });

  it("only offers a quiet link where a network or a billed charger is known", () => {
    show({ charger_offer: "network" });
    expect(screen.getByRole("button", { name: "Name the charger" })).toBeTruthy();
    expect(screen.queryByText("Which charger was this?")).toBeNull();
    cleanup();
    show({ charger_offer: "billed" });
    expect(screen.getByRole("button", { name: "Not this one?" })).toBeTruthy();
  });

  it("shows the listed charger at the spot instead of asking", () => {
    show({ charger_listed: "Mall lot" });
    expect(screen.getByText("Mall lot")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not this one?" })).toBeTruthy();
  });

  it("still lets a turned-down charge be named", () => {
    show({ charger_skipped: true });
    fireEvent.click(screen.getByText("Name the charger"));
    screen.getByRole("textbox", { name: "Name" });
  });

  it("can be turned down for this charge", async () => {
    const skip = vi.spyOn(backend, "skipChargerQuestion").mockResolvedValue(undefined);
    show({ charger_ask: true });
    fireEvent.click(screen.getByText("Don't ask for this charge"));
    await waitFor(() => expect(skip).toHaveBeenCalledWith("c1"));
  });
});
