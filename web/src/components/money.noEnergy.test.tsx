import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReceiptRow } from "./money";
import type { Receipt } from "../lib/ledger";

afterEach(cleanup);

const session = (id: string, o: object = {}) => ({
  charge_id: id, started_at: "2026-10-12T16:00:00Z", ended_at: "2026-10-12T16:04:00Z", soc_start: 41, soc_end: 41, kwh: null, peak_kw: null,
  cost: null, price_per_kwh: null, cost_source: "unknown", place: "away", kind: "ac", flags: ["null_energy"], no_energy: true, no_price: true, ...o,
});
const receipt = (sessions: ReturnType<typeof session>[], o: object = {}) => ({
  receipt_id: "rcpt_1", vehicle_id: "v", kind: "ac", place: "away", km_from_home: 5, started_at: "2026-10-12T16:00:00Z", ended_at: "2026-10-12T18:00:00Z",
  local_date: "2026-10-12", spans_days: 1, soc_start: 41, soc_end: 41, kwh: 0, peak_kw: null, cost: null, cost_source: "unknown", rate: null,
  session_count: sessions.length, flags: ["null_energy"], sessions, ...o,
}) as unknown as Receipt;

function show(r: Receipt): HTMLElement {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}><MemoryRouter><ul><ReceiptRow r={r} currency="USD" /></ul></MemoryRouter></QueryClientProvider>,
  );
  const more = container.querySelector("button[aria-expanded]");
  if (more) fireEvent.click(more);
  return container;
}
const PRICE_ASK = /add price|set your rate|confirm|price unknown|estimate pending|home rate|no energy recorded|0\.0 kWh/i;

describe("a receipt for a plug-in that added nothing", () => {
  it("says so once and asks for no price", () => {
    const c = show(receipt([session("a"), session("b")], { no_energy: true, no_price: true }));
    expect(c.textContent).toContain("No energy added");
    expect(c.textContent).not.toMatch(PRICE_ASK);
  });
  it("does not ask for a price for the failed tries folded before a good charge", () => {
    const good = session("good", { no_energy: false, no_price: false, soc_end: 68, kwh: 36.4, cost: 5.1, price_per_kwh: 0.14, cost_source: "rivian" });
    const c = show(receipt([session("a"), session("b"), good], { soc_end: 68, kwh: 36.4, cost: 5.1, rate: 0.14, cost_source: "rivian", flags: ["fragments_folded"] }));
    expect(c.textContent).not.toMatch(PRICE_ASK);
    expect(c.textContent).toContain("No energy added");
    expect(c.textContent).toContain("36.4 kWh");
  });
  it.each([
    ["at home", { kind: "ac", cost_source: "home_rate" }],
    ["on a fast charger", { kind: "dcfc", cost_source: "observed_estimate", network_state: "needs_confirmation" }],
  ])("shows no estimate on a trace of energy %s", (_, o) => {
    const c = show(receipt([session("a", { kwh: 0.02, cost: 0.002, ...o })], { kwh: 0.02, cost: 0.002, no_energy: true, no_price: true, ...o }));
    expect(c.textContent).not.toMatch(PRICE_ASK);
    expect(c.textContent).not.toContain("$");
  });
  it.each([
    ["fast, from the tracker", { kind: "dcfc", cost_source: "observed_estimate", network_state: "needs_confirmation" }],
    ["at a home rate stamped away", { kind: "ac", cost_source: "home_rate", flags: ["home_rate_away"] }],
  ])("asks nothing for a trace try folded with a good charge, %s", (_, o) => {
    const trace = session("trace", { kwh: 0.03, cost: 0.01, ...o });
    const good = session("good", { no_energy: false, no_price: false, soc_end: 68, kwh: 36.4, cost: 5.1, price_per_kwh: 0.14, cost_source: "rivian" });
    const c = show(receipt([trace, good], { soc_end: 68, kwh: 36.4, cost: 5.11, rate: 0.14, cost_source: "mixed" }));
    expect(c.textContent).not.toMatch(/add price|set your rate|confirm|fix price|likely wrong/i);
  });
  it("says so once for several tries, whatever their traces add up to", () => {
    const tries = [0, 1, 2].map((i) => session(`t${i}`, { kwh: 0.02 }));
    const c = show(receipt(tries, { kwh: 0.06, no_energy: true, no_price: true }));
    expect(c.textContent).not.toMatch(PRICE_ASK);
    expect(c.textContent).toContain("No energy added");
    expect(c.textContent).not.toMatch(/[1-9]\d*\.\d kWh|0\.\d kWh/);
  });
  it("does not call a charge that is still running a failed try", () => {
    const good = session("good", { no_energy: false, no_price: false, soc_end: 68, kwh: 36.4, cost: 5.1, cost_source: "rivian" });
    const c = show(receipt([good, session("open", { flags: ["open_session"], no_energy: false, no_price: false })], { soc_end: 68, kwh: 36.4, cost: 5.1, cost_source: "rivian", flags: ["open_session"] }));
    expect(c.textContent).not.toContain("No energy added");
  });
  it("keeps what the person marked Free and what Rivian billed", () => {
    expect(show(receipt([session("a", { cost: 0, cost_source: "user", no_price: false })], { cost: 0, cost_source: "user", no_energy: true })).textContent).toContain("Free");
    cleanup();
    const c = show(receipt([session("a", { cost: 0, cost_source: "rivian", billed_cost: 0, no_price: false })], { no_energy: true, cost: 0, cost_source: "rivian", billed_cost: 0, billed_sessions: 1 }));
    expect(c.textContent).toContain("$0.00");
    expect(c.textContent).toContain("Billed by Rivian");
  });
});
