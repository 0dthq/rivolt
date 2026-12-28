import type { ServiceTracker } from "../src/lib/serviceTracker";

// Made-up service data: a visit to come with an estimate, one that is over, an open request, two warranties and one thing due.
export const SERVICE_TRACKER: ServiceTracker = {
  fetched_at: "2026-10-20T15:00:00Z",
  requests_state: "ok",
  requests: [{ title: "Charging stops early", created_at: "2026-10-17T17:00:00Z", status: "scheduled" }],
  visits_state: "ok",
  visits: [
    { kind: "service_center", starts_at: "2026-09-05T16:00:00Z", ends_at: null, completed_at: "2026-09-06T22:00:00Z", location: "Example Service Center", status: "done", estimate_total: null },
    { kind: "service_center", starts_at: "2026-10-26T16:00:00Z", ends_at: "2026-10-26T17:00:00Z", completed_at: null, location: "Example Service Center", status: "awaiting_approval", estimate_state: "ok", estimate_total: 184.5, currency: "USD" },
  ],
  warranty_state: "ok",
  warranty: [
    { name: "Comprehensive", active: true, ends_on: "2099-01-20", miles: 60000 },
    { name: "Battery pack", active: true, ends_on: "2099-01-20", miles: 175000 },
  ],
  maintenance_state: "ok",
  maintenance: [{ description: "Replace cabin air filter" }],
  since: {
    visit_at: "2026-09-06T22:00:00Z", fast_charges: 6, other_charges: 14,
    kinds: [
      { kind: "failed", fast: true, before: 2, after: 1 },
      { kind: "power_drop", fast: true, before: 1, after: 0 },
    ],
  },
};
