import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Charge } from "../lib/api";
import { ToConfirmList } from "./MoneyPage";

describe("Money's to-confirm list", () => {
  afterEach(cleanup);
  it.each(["needs_confirmation", "auto"])("marks an estimated price (%s)", (state) => {
    const c = { ID: "c1", StartedAt: "2026-05-01T10:00:00Z", EndedAt: "2026-05-01T11:00:00Z", Cost: 20, PricePerKWh: 0.5, Currency: "USD", network_state: state, cost_source_effective: "network_estimate" } as unknown as Charge;
    render(<MemoryRouter><ToConfirmList charges={[c]} /></MemoryRouter>);
    expect(screen.getByText("~$20.00")).toBeTruthy();
  });
});
