import type { ChargeProblems, PowerTrace, ProblemStop } from "../src/lib/serviceReport";

// Made-up charging trouble: two fast chargers away, a restart at home that isn't suggested, and a fault at home.
const trace = (id: string, start: string, minutes: number, kw: (m: number) => number): PowerTrace => ({
  charge_id: id,
  started_at: start,
  points: Array.from({ length: minutes * 2 + 1 }, (_, i) => ({ s: i * 30, kw: Math.round(kw(i / 2) * 10) / 10, soc: Math.min(90, 20 + i) })),
});
const stop = (s: Partial<ProblemStop> & Pick<ProblemStop, "id" | "started_at">): ProblemStop => ({
  place: "away", fast: true, network: "", area: "", tz: "America/Denver", site: 0, site_worked: 0, ended_at: s.started_at, failed_at_least: 0,
  events: [], worked: null, suggested: true, power: [], ...s,
});

export const SERVICE_PROBLEMS: ChargeProblems = {
  version: 1, from: "2025-10-20T00:00:00Z", to: "2026-10-20T00:00:00Z", fast_sessions: 21, power_checked: 21,
  stops: [
    stop({
      id: "p-home-restart", started_at: "2026-10-12T03:00:00Z", place: "home", fast: false, site: 3, site_worked: 40, suggested: false,
      events: [{ charge_id: "h2", kind: "cut_off", at: "2026-10-12T04:10:00Z", state: "charging_user_stopped", text: "Recorded as stopped, which a failing charger can also cause", soc: 52, kwh: 11, minutes: 70 }],
      worked: { started_at: "2026-10-12T04:15:00Z", kwh: 30, peak_kw: 11, minutes: 180, same_stop: true, network: "", tz: "America/Denver" },
    }),
    stop({
      id: "p-home", started_at: "2026-10-09T02:00:00Z", place: "home", fast: false, site: 3, site_worked: 40,
      events: [{ charge_id: "h1", kind: "cut_off", at: "2026-10-09T03:02:00Z", state: "charging_station_error", text: "The charger reported an error", soc: 48, kwh: 10, minutes: 62 }],
      worked: { started_at: "2026-10-09T13:20:00Z", kwh: 34, peak_kw: 11, minutes: 200, same_stop: false, network: "", tz: "America/Denver" },
    }),
    stop({
      id: "p-b", started_at: "2026-10-05T18:30:00Z", network: "Example Fast", area: "Sampleville area", site: 2, site_worked: 1,
      events: [{ charge_id: "b1", kind: "power_drop", at: "2026-10-05T18:41:00Z", text: "Power dropped sharply while charging", kw_before: 172, kw_after: 31, soc: 42, minutes: 19 }],
      worked: { started_at: "2026-10-06T16:00:00Z", kwh: 55, peak_kw: 205, minutes: 34, same_stop: false, network: "Example Charging", tz: "America/Denver" },
      power: [trace("b1", "2026-10-05T18:30:00Z", 30, (m) => (m < 1 ? m * 172 : m < 11 ? 172 : 31))],
    }),
    stop({
      id: "p-a", started_at: "2026-10-03T16:05:00Z", network: "Example Charging", area: "Exampleton area", site: 1, site_worked: 3, failed_at_least: 2,
      events: [
        { charge_id: "a1", kind: "failed", at: "2026-10-03T16:05:00Z", state: "charging_station_error", text: "The charger reported an error", soc: 24 },
        { charge_id: "a2", kind: "failed", at: "2026-10-03T16:09:00Z", state: "charging_station_error", text: "The charger reported an error", soc: 24 },
        { charge_id: "a3", kind: "cut_off", at: "2026-10-03T16:26:00Z", state: "charging_station_error", text: "The charger reported an error", soc: 51, kwh: 33, minutes: 13, kw_before: 148 },
      ],
      worked: { started_at: "2026-10-03T16:35:00Z", kwh: 41, peak_kw: 180, minutes: 25, same_stop: true, network: "Example Charging", tz: "America/Denver" },
      power: [trace("a3", "2026-10-03T16:13:00Z", 13, (m) => (m < 1 ? m * 190 : 190 - m * 3.2))],
    }),
  ],
};
