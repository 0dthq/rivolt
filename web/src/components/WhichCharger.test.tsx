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
    vi.spyOn(backend, "chargerChoices").mockResolvedValue({ choices: [], guesses: ["Springfield Motors"], earlier: 0 });
    const save = vi.spyOn(backend, "nameCharger").mockResolvedValue({ charger_id: "o1", filled: 0 });
    show({ charger_ask: true });
    await screen.findByText("Probably at Springfield Motors. Is that right?");
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Yes"));
    await waitFor(() => expect(save).toHaveBeenCalledWith("c1", { name: "Springfield Motors" }));
  });

  it("can be turned down for good", async () => {
    const skip = vi.spyOn(backend, "skipChargerQuestion").mockResolvedValue(undefined);
    show({ charger_ask: true });
    fireEvent.click(screen.getByText("Don't ask"));
    await waitFor(() => expect(skip).toHaveBeenCalledWith("c1"));
  });
});
