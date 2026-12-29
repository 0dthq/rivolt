import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RouteChooser } from "./RouteChooser";
import type { TripCostEstimate, TripRoute } from "../lib/api";

const route = (extra: object = {}) => ({ TotalTripDurationSec: 3600, TotalDriveDistanceMeters: 100_000, Waypoints: [], ...extra }) as unknown as TripRoute;
const cost = (unpriced_stops: number) => ({ estimate_basis: "network", currency: "USD", priced_stops: 1, unpriced_stops, dcfc_spend_low: 14, dcfc_spend_high: 14 }) as unknown as TripCostEstimate;

describe("RouteChooser cost", () => {
  afterEach(cleanup);

  it('says "or more" when a stop has no price or a charge takes longer', () => {
    const chips = (costs: TripCostEstimate[], routes: TripRoute[]) => {
      cleanup();
      return render(<RouteChooser routes={routes} costs={costs} active={0} onChange={() => {}} />).container.textContent ?? "";
    };
    expect(chips([cost(0), cost(0)], [route(), route()])).not.toContain("or more");
    expect(chips([cost(1), cost(0)], [route(), route()]).match(/\$14 or more/g)).toHaveLength(1);
    expect(chips([cost(0), cost(0)], [route({ Waypoints: [{ WaypointType: "DC_CHARGE_STATION", ChargeLonger: "cold" }] }), route()]).match(/\$14 or more/g)).toHaveLength(1);
  });
});
