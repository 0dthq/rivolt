import { describe, expect, it } from "vitest";
import { noteText, type FiringAlert } from "./adminAlerts";
import { checks, type HealthSummary } from "./adminHealth";
import { statusLine, statusRows } from "./adminStatus";

const ok = { status: "ok" as const };
const alert = (severity: string, extra: Partial<FiringAlert> = {}): FiringAlert => ({ name: "RivoltExample", severity, since: "2026-10-18T10:00:00Z", ...extra });
const health = (...items: FiringAlert[]): HealthSummary => ({
  generated_at: "2026-10-18T12:00:00Z",
  version: "1.0.0",
  alerts: { ...ok, items },
  kill_switch: { ...ok, paused: false },
  rivian: { ...ok, window: "24h", results: { success: 100 }, error_rate: 0, breaker_state: 0, breaker_trips: {}, rate_limited: {} },
  vehicles: { ...ok, leased: 1, streaming: 1 },
  disk: { ...ok, used_pct: 40 },
  backup: { ...ok, age_seconds: 3600 },
});
const view = (...items: FiringAlert[]) => {
  const h = health(...items);
  const rows = statusRows({ health: h });
  return { row: rows.find((r) => r.id === "alerts")!, line: statusLine(rows, { health: h }), check: checks(h).find((c) => c.id === "alerts")! };
};

describe("alert severity on the admin pages", () => {
  it.each([
    ["info", "note", "ok"],
    ["warning", "warn", "warn"],
    ["critical", "bad", "bad"],
    ["page", "bad", "bad"],
    ["", "warn", "warn"],
    ["none", "warn", "warn"],
    ["Info", "warn", "warn"],
  ])("severity %j: row %s, page status %s", (severity, rowTone, lineTone) => {
    const v = view(alert(severity));
    expect(v.row.tone).toBe(rowTone);
    expect(v.line.tone).toBe(lineTone);
    expect(v.check.tone).toBe(lineTone);
  });

  it("shows an info alert in words, with no start time", () => {
    const v = view(alert("info", { summary: "Something worth knowing." }));
    expect(v.row.text).toBe("Something worth knowing.");
    expect(v.line.text).toBe("Everything is OK");
  });

  it("keeps the note beside an actionable alert without counting it", () => {
    const v = view(alert("warning"), alert("info", { name: "RivoltQuiet" }));
    expect(v.row.text).toBe("RivoltExample (warning)");
    expect(v.row.note).toBe("RivoltQuiet");
    expect(v.check.detail).toBe("1 firing");
    expect(v.line.text).toBe("An alert is firing");
  });

  it("words the refused-access alert from its summary's count, else shows the summary", () => {
    const refused = (summary?: string) => noteText(alert("info", { name: "RivoltRivianAccessRefused", summary }));
    expect(refused("Rivian has refused the account access to 1 vehicle(s) for 30 minutes.")).toBe("1 truck: Rivian refuses access");
    expect(refused("Rivian has refused the account access to 2 vehicle(s) for 30 minutes.")).toBe("2 trucks: Rivian refuses access");
    expect(refused("Reworded.")).toBe("Reworded.");
    expect(refused()).toBe("RivoltRivianAccessRefused");
  });
});
