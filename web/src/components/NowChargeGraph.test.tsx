import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NowChargeGraph } from "./NowChargeGraph";

// With no charge on record the two forms stand at one height: the temperature row's room is in both, so a reading going old moves nothing.
describe("the charge graph with no record", () => {
  afterEach(cleanup);
  it.each([
    [false, "now-charge-graph-collecting"],
    [true, "now-charge-graph-failed"],
  ])("old: %s keeps the temperature row's room", (old, testid) => {
    render(<NowChargeGraph nowMs={0} nowPct={50} targetPct={80} etaHours={1} old={old} />);
    expect(screen.getByTestId(testid).querySelector(".mt-2.h-9")).not.toBeNull();
  });
});
