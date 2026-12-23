import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RivianReceiptsCard } from "./RivianReceiptsCard";

type Server = { optIn: boolean; available: boolean; get?: number; put?: number; savesBeforeFailing?: boolean };

function mockServer(server: Server) {
  const puts: boolean[] = [];
  const res = (status: number, body: unknown) =>
    ({ ok: status < 300, status, headers: { get: () => null }, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) }) as unknown as Response;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const optIn = JSON.parse(String(init.body)).opt_in as boolean;
        puts.push(optIn);
        if (server.put) {
          if (server.savesBeforeFailing) server.optIn = optIn;
          return res(server.put, "could not delete stored receipts");
        }
        server.optIn = optIn;
      } else if (server.get) return res(server.get, "boom");
      return res(200, { opt_in: server.optIn, available: server.available });
    }),
  );
  return puts;
}

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <RivianReceiptsCard />
    </QueryClientProvider>,
  );
}

const sw = () => screen.getByRole("switch");
const checked = (v: string) => vi.waitFor(() => expect(sw()).toHaveAttribute("aria-checked", v));
const turnOff = async () => {
  fireEvent.click(await screen.findByRole("switch"));
  fireEvent.click(screen.getByRole("button", { name: "Turn off and delete" }));
};

describe("RivianReceiptsCard", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("is off by default and turns on with one click", async () => {
    const puts = mockServer({ optIn: false, available: true });
    renderCard();
    expect(await screen.findByRole("switch")).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sw());
    await checked("true");
    expect(puts).toEqual([true]);
  });

  it("asks before turning off, and Keep on sends nothing", async () => {
    const puts = mockServer({ optIn: true, available: true });
    renderCard();
    fireEvent.click(await screen.findByRole("switch"));
    expect(screen.getByRole("alertdialog").textContent).toMatch(/deletes the receipts Rivolt stored/);
    fireEvent.click(screen.getByRole("button", { name: "Keep on" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(puts).toEqual([]);
    expect(sw()).toHaveAttribute("aria-checked", "true");
  });

  it("turns off after the confirmation", async () => {
    const puts = mockServer({ optIn: true, available: true });
    renderCard();
    await turnOff();
    await checked("false");
    expect(puts).toEqual([false]);
    expect(await screen.findByText("Off. The stored receipts are deleted.")).toBeInTheDocument();
  });

  it("stays on and says so when the server refuses to turn it off", async () => {
    mockServer({ optIn: true, available: true, put: 500 });
    renderCard();
    await turnOff();
    expect(await screen.findByText(/Couldn't turn it off, so nothing was deleted/)).toBeInTheDocument();
    expect(sw()).toHaveAttribute("aria-checked", "true");
  });

  it("says the delete failed when the choice was saved first, and can retry", async () => {
    const server: Server = { optIn: true, available: true, put: 500, savesBeforeFailing: true };
    const puts = mockServer(server);
    renderCard();
    await turnOff();
    expect(await screen.findByText(/deleting the stored receipts failed/)).toBeInTheDocument();
    expect(screen.queryByText(/stored receipts are deleted/)).toBeNull();
    server.put = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Delete them again" }));
    expect(await screen.findByText("Off. The stored receipts are deleted.")).toBeInTheDocument();
    expect(puts).toEqual([false, false]);
  });

  it("stays off and says why when turning on fails", async () => {
    mockServer({ optIn: false, available: true, put: 500 });
    renderCard();
    fireEvent.click(await screen.findByRole("switch"));
    expect(await screen.findByText(/Couldn't turn it on/)).toBeInTheDocument();
    expect(sw()).toHaveAttribute("aria-checked", "false");
  });

  it("lets an opted-in account turn it off where receipts are not available, but not back on", async () => {
    const puts = mockServer({ optIn: true, available: false });
    renderCard();
    expect(await screen.findByText(/isn't reading receipts at the moment/)).toBeInTheDocument();
    await turnOff();
    await checked("false");
    expect(sw()).toBeDisabled();
    expect(screen.getByText("Off. The stored receipts are deleted.")).toBeInTheDocument();
    expect(puts).toEqual([false]);
  });

  it("is absent where receipts are not available and the account is not opted in", async () => {
    mockServer({ optIn: false, available: false });
    const r = renderCard();
    await new Promise((done) => setTimeout(done, 50));
    expect(r.container.textContent).toBe("");
  });

  it("shows a load failure rather than an off switch", async () => {
    mockServer({ optIn: true, available: true, get: 503 });
    renderCard();
    expect(await screen.findByText(/Couldn't load this setting/)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
