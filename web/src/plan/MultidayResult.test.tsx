import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MultidayResult } from "./MultidayResult";

// The day card draws a map, which a unit test cannot: the header text is what is under test.
vi.mock("./RouteCard", () => ({ RouteCard: () => null }));
import type { TripPlanMultidayResponse } from "../lib/api";

const day = (index: number, depart_at: string) =>
  ({
    index,
    plan: {},
    depart_at,
    arrive_at: depart_at,
    departure_soc: 80,
    arrival_soc: 20,
    soc_below_limit: index === 2,
    ...(index === 1 ? { overnight: { name: "Des Moines", parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80, capped: true } } : {}),
  }) as never;

const resp = (extra: Partial<TripPlanMultidayResponse>) =>
  ({
    days: [day(1, "2026-10-20T15:00:00Z"), day(2, "2026-10-21T15:00:00Z")],
    total: { distance_meters: 1000, drive_duration_sec: 3600, charging_duration_sec: 600 },
    ...extra,
  }) as TripPlanMultidayResponse;

describe("MultidayResult", () => {
  afterEach(cleanup);

  it("shows the Simulated badge, per-day warnings and a partial-failure banner", () => {
    render(<MultidayResult response={resp({ simulated: true, failed_day: 3, error: "no route" })} originLabel="A" destLabel="B" />);
    expect(screen.getByText("Simulated")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Planned through day 2");
    expect(screen.getByText("The battery gets very low on this day.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Day 3 failed: no route. Fix day 3 and plan again; earlier days are kept.");
  });

  it("says nothing was arrived at, and no totals, for a day the truck doesn't get through", () => {
    const route = { Waypoints: [{ NotReached: true, WaypointType: "destination" }], ArrivalSoC: null, DestinationReached: false, TotalDriveDistanceMeters: 1000, TotalDriveDurationSec: null, BatteryEmptyToDestMeters: 0 };
    render(<MultidayResult response={{ ...resp({ failed_day: 2, error: "Day 1 doesn't get there" }), days: [{ ...day(1, "2026-10-20T15:00:00Z") as object, plan: { Routes: [route] }, overnight: undefined, arrive_at: null, arrival_soc: null }] } as never} originLabel="A" destLabel="B" />);
    expect(document.body.textContent).not.toContain("you arrive with about");
    expect(document.body.textContent).not.toContain("h driving");
    expect(screen.getByRole("alert").textContent).toBe("Day 1 doesn't get there, so the days after it are left out.");
    expect(document.body.textContent).toContain("Trip: A → B");
  });

  it("puts the overnight between the days with arrival, parked hours and the charge", () => {
    render(<MultidayResult response={resp({})} originLabel="A" destLabel="B" />);
    const row = document.querySelector("[data-overnight-row]")!;
    expect(row.textContent).toContain("Overnight at Des Moines");
    expect(row.textContent).toContain("Parked about 11 h");
    expect(row.textContent).toContain("Charging at 7 kW adds about 52 kWh");
    expect(row.textContent).toContain("(capped)");
  });

  it("writes each day and the night on the clock of the place, both zones named where they differ", () => {
    const own = process.env.TZ;
    process.env.TZ = "America/Chicago";
    try {
      const base = resp({});
      const [d1, d2] = base.days;
      const flat = () => document.body.textContent!.replace(/\s/g, " ");
      // Day 1 ends in Pacific time at 01:40Z, day 2 leaves there at 06:30Z: still the evening before for the place, after midnight in Chicago.
      const days = [{ ...d1, arrive_at: "2026-10-21T01:40:00Z", end_tz: "America/Los_Angeles" }, { ...d2, depart_at: "2026-10-21T06:30:00Z", arrive_at: "2026-10-21T20:00:00Z", end_tz: "America/Los_Angeles" }];
      const { unmount } = render(<MultidayResult response={{ ...base, days }} originLabel="A" destLabel="B" />);
      expect(flat()).toContain("Depart 10:00 AM CDT at 80%");
      expect(flat()).toContain("arrive about 6:40 PM PDT at 20%");
      expect(document.querySelector("[data-overnight-row]")!.textContent!.replace(/\s/g, " ")).toContain("Arrive about 6:40 PM PDT at 20%");
      expect(flat()).toContain("Depart 11:30 PM PDT at 80%");
      expect(flat()).toContain("arrive about 1:00 PM PDT at 20%");
      expect(screen.getAllByText("Tue, Oct 20")).toHaveLength(2);
      unmount();
      render(<MultidayResult response={{ ...base, days: days.map((d) => ({ ...d, end_tz: "America/Chicago" })) }} originLabel="A" destLabel="B" />);
      expect(flat()).toContain("arrive about 8:40 PM at 20%");
      expect(flat()).not.toMatch(/[CP][SD]T/);
    } finally {
      if (own === undefined) delete process.env.TZ;
      else process.env.TZ = own;
    }
  });

  it("keeps the place's clock on a day with a set start time where charging takes longer", () => {
    const own = process.env.TZ;
    process.env.TZ = "America/Chicago";
    try {
      const base = resp({});
      const route = { Waypoints: [{ ChargeLonger: true, WaypointType: "charge_station" }], ArrivalSoC: 20, DestinationReached: true };
      const days = base.days.map((d, i) => ({ ...d, plan: { Routes: i === 0 ? [route] : [] }, depart_at: "2026-10-20T13:00:00Z", arrive_at: "2026-10-21T01:40:00Z", start_tz: "America/New_York", end_tz: "America/Los_Angeles" })) as never;
      render(<MultidayResult response={{ ...base, days }} originLabel="A" destLabel="B" />);
      const text = document.body.textContent!.replace(/\s/g, " ");
      expect(text).toContain("Depart 9:00 AM EDT at 80%");
      expect(text).toContain("arrive 6:40 PM PDT or later at 20%");
    } finally {
      if (own === undefined) delete process.env.TZ;
      else process.env.TZ = own;
    }
  });

  it("gives a day one arrival time when its plan is from an earlier departure", () => {
    const route = { Waypoints: [{ WaypointType: "origin", DepartureTimeUTC: "2026-10-20T14:53:00Z" }, { WaypointType: "destination", ArrivalTimeUTC: "2026-10-20T19:53:20Z" }], DestinationReached: true, TotalTripDurationSec: 18000, TotalDriveDistanceMeters: 1000, TotalDriveDurationSec: 3600, BatteryEmptyToDestMeters: 0 };
    const d = { ...(day(1, "2026-10-20T15:00:00Z") as object), plan: { Routes: [route] }, arrive_at: "2026-10-20T19:53:20Z", start_tz: "UTC", end_tz: "UTC" };
    render(<MultidayResult response={{ ...resp({}), days: [d] } as never} originLabel="A" destLabel="B" />);
    const flat = document.body.textContent!.replace(/\s/g, " ");
    expect(flat).toMatch(/arrive about 8:00 PM/);
    expect(flat).toMatch(/Arrive about 8:00 PM/);
  });

  it("warns about a stop a day barely reaches, under that day", () => {
    const route = { Waypoints: [{ WaypointType: "origin" }, { Name: "Elm Road", WaypointType: "charge_station", ArrivalSoC: 2, PlannedArrivalSoC: 11 }, { WaypointType: "destination", ArrivalSoC: 9 }], ArrivalSoC: 9, DestinationReached: true };
    const weather_adjustment = { adjusted_arrival_soc: [2, 9], final_arrival_soc: 9, target_arrival_soc: 5, legs: [{ multiplier: 1.2 }, { multiplier: 1.1 }] };
    const base = resp({});
    render(<MultidayResult response={{ ...base, days: [{ ...base.days[0], plan: { Routes: [route] }, weather_adjustment }] } as never} originLabel="A" destLabel="B" />);
    expect(document.querySelector("[data-low-point]")!.textContent).toContain("You'd reach Elm Road with only 2%");
  });

  it("shows one arrival figure for a day saved with two", () => {
    const route = { Waypoints: [{ WaypointType: "origin" }, { Name: "Des Moines", WaypointType: "destination", ArrivalSoC: 12 }], ArrivalSoC: 12, DestinationReached: true };
    const weather_adjustment = { adjusted_arrival_soc: [0], final_arrival_soc: 0, target_arrival_soc: 5, legs: [{ multiplier: 1.3 }] };
    const base = resp({});
    const old = { ...(base.days[0] as object), arrival_soc: 12, plan: { Routes: [route] }, weather_adjustment };
    render(<MultidayResult response={{ ...base, days: [old] } as never} originLabel="A" destLabel="B" />);
    const card = document.querySelector("[data-day-card]")!.textContent!;
    expect(card).toContain("at 0%");
    expect(card).toContain("arrive with about 0%");
    expect(card).not.toMatch(/(at|about) 12%/);
  });

  it("says an overnight charge can't be confirmed, with the nearest fast charger as a backup", () => {
    const line = (backup: unknown, needsAdapter?: boolean) => {
      cleanup();
      const r = resp({});
      render(<MultidayResult response={{ ...r, days: [{ ...r.days[0], overnight_backup: backup }, r.days[1]] as never }} originLabel="A" destLabel="B" needsAdapter={needsAdapter} />);
      return document.querySelector("[data-overnight-backup]")?.textContent;
    };
    expect(line({ charger: { name: "Example Fast", distance_m: 16_093 }, within_km: 48 })).toBe("This charger isn't confirmed. Backup: Example Fast, 10 mi away.");
    expect(line({ charger: { name: "Example Fast", distance_m: 16_093, tesla_only: true }, within_km: 48 })).toBe("This charger isn't confirmed. Backup: Example Fast, 10 mi away (NACS adapter needed).");
    expect(line({ charger: { name: "Example City, NE - Mill Road - Tesla Supercharger", distance_m: 700 }, within_km: 48 })).toBe("This charger isn't confirmed. Backup: Mill Road Supercharger, under 1 mi away.");
    const far = { name: "Example City, NE - Mill Road - Tesla Supercharger", distance_m: 32_187, tesla_only: true };
    expect(line({ charger: far, within_km: 48 })).toBe("This charger isn't confirmed. Backup: Mill Road Supercharger in Example City, NE, 20 mi away (NACS adapter needed).");
    expect(line({ charger: far, within_km: 48 }, false)).toBe("This charger isn't confirmed. Backup: Mill Road Supercharger in Example City, NE, 20 mi away.");
    expect(line({ charger: { name: "Example City, NE - Tesla Supercharger", distance_m: 90 }, within_km: 48 })).toBe("This charger isn't confirmed. Backup: Example City Supercharger, right next to it.");
    expect(line({ charger: { entity_id: "x", distance_m: 16_093 }, within_km: 48 })).toBe("This charger isn't confirmed. Backup: a fast charger, 10 mi away.");
    expect(line({ charger: null, within_km: 48 })).toBe("This charger isn't confirmed. No fast charger is listed within 30 mi.");
    expect(line({ charger: null, within_km: 48, tesla_charger: true })).toBe("Tesla charger: may not work with a Rivian, even with an adapter. No fast charger is listed within 30 mi.");
    expect(line({ charger: null, within_km: 48, tesla_charger: true }, false)).toBe("Tesla charger: may not work with a Rivian. No fast charger is listed within 30 mi.");
    // The stop's own fast charger is said apart from the backup, which is another site.
    const site = { on_site: { max_power_kw: 150 }, within_km: 48 };
    expect(line({ ...site, charger: { name: "Example Fast", distance_m: 16_093 } })).toBe("This charger isn't confirmed. This place also lists a fast charger (150 kW). Backup: Example Fast, 10 mi away.");
    expect(line({ ...site, charger: null })).toBe("This charger isn't confirmed. This place also lists a fast charger (150 kW). No other fast charger is listed within 30 mi.");
    expect(line({ on_site: { tesla_only: true }, within_km: 48, charger: null })).toContain("also lists a fast charger (NACS adapter needed). No other");
    expect(line({ on_site: { tesla_only: true }, within_km: 48, charger: null }, false)).toContain("also lists a fast charger. No other");
    const reach = (r: string, more = {}) => line({ ...more, charger: { name: "Example Fast", distance_m: 16_093 }, within_km: 48, needs_soc_pct: 14, reach: r });
    expect(reach("ok")).toBe("This charger isn't confirmed. Backup: Example Fast, 10 mi away. You arrive with enough charge to reach it (about 14% needed).");
    expect(reach("added")).toContain("This plan charges more on the way so you can reach it (about 14% needed).");
    expect(reach("short")).toContain("You arrive with too little charge to reach it (about 14% needed). Charge more before this stop.");
    expect(reach("short", { corrected_soc_pct: 9 })).toContain("With weather and your truck's setup counted you arrive at about 9%, too little to reach it (about 14% needed).");
    expect(line(undefined)).toBeUndefined();
  });

  it("names the hookup the user chose for the night, with the Portable Charger note", () => {
    render(<MultidayResult response={resp({})} originLabel="A" destLabel="B" stays={{ "Des Moines": { hookup: "nema_14_50", kw: 7.2 } }} />);
    expect(document.querySelector("[data-stay-line]")!.textContent).toBe("Overnight at Des Moines, NEMA 14-50 with the Rivian Portable Charger, about 7 kW (estimate)");
    expect(document.querySelector("[data-stay-note]")!.textContent).toContain("You need to carry the Portable Charger.");
  });

  it("shows no hookup line without a choice, or with no charger", () => {
    render(<MultidayResult response={resp({})} originLabel="A" destLabel="B" stays={{ "Des Moines": { hookup: "none", kw: 0 } }} />);
    expect(document.querySelector("[data-stay-note]")).toBeNull();
    expect(document.querySelector("[data-stay-line]")!.textContent).toBe("Overnight at Des Moines");
  });

  it("shows no banner or badge for a clean plan", () => {
    render(<MultidayResult response={resp({})} originLabel="A" destLabel="B" />);
    expect(screen.queryByText("Simulated")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("MultidayResult charging stops", () => {
  const route = (types: string[]) => ({
    TotalDriveDistanceMeters: 100_000,
    TotalDriveDurationSec: 3600,
    TotalChargingDurationSec: 600,
    BatteryEmptyToDestMeters: 0,
    Waypoints: types.map((t) => ({ WaypointType: t, Name: t, Latitude: 1, Longitude: 2 })),
  });
  const withRoute = (types: string[]) =>
    ({
      days: [{ index: 1, plan: { Routes: [route(types)] }, depart_at: "2026-10-20T15:00:00Z", arrive_at: "2026-10-20T20:00:00Z", departure_soc: 90, arrival_soc: 30 }],
      total: { distance_meters: 1, drive_duration_sec: 1, charging_duration_sec: 1 },
    }) as unknown as TripPlanMultidayResponse;

  it("counts the planner's own charger type names, and only says none are needed when there are none", () => {
    const wrap = (ui: React.ReactElement) => <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>;
    const { container } = render(wrap(<MultidayResult response={withRoute(["ORIGIN", "DC_CHARGE_STATION", "DESTINATION"])} originLabel="A" destLabel="B" />));
    expect(container.textContent).toContain("1 charging stop ·");
    expect(container.textContent).not.toContain("No charging stop needed");
    cleanup();
    const none = render(wrap(<MultidayResult response={withRoute(["ORIGIN", "DESTINATION"])} originLabel="A" destLabel="B" />));
    expect(none.container.textContent).toContain("0 charging stops");
    expect(none.container.textContent).toContain("No charging stop needed on this day");
  });

  it('says "or more" when a saved day has charging stops and no costs', () => {
    const d = (index: number, costs?: unknown) => ({ index, costs, plan: { Routes: [route(["ORIGIN", "DC_CHARGE_STATION", "DESTINATION"])] }, depart_at: "2026-10-20T15:00:00Z", arrive_at: "2026-10-20T20:00:00Z", departure_soc: 90, arrival_soc: 30 });
    const response = {
      days: [d(1, [{ estimate_basis: "network", currency: "USD", priced_stops: 1, unpriced_stops: 0, dcfc_spend_low: 12, dcfc_spend_high: 12 }]), d(2)],
      total: { distance_meters: 1, drive_duration_sec: 3599, charging_duration_sec: 1 },
    } as unknown as TripPlanMultidayResponse;
    const { container } = render(<QueryClientProvider client={new QueryClient()}><MultidayResult response={response} originLabel="A" destLabel="B" /></QueryClientProvider>);
    expect(container.textContent).toContain("$12.00 or more");
    // Drive time is rounded as the stop list rounds it.
    expect(container.textContent).toContain("Drive time1h");
  });
});
