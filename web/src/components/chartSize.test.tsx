import type { ReactElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArcGauge } from "./ArcGauge";
import { CapacityDots } from "./BatteryCapacityCard";
import { BarChart, LineChart } from "./charts";
import { DriveTimeline } from "./DriveTimeline";
import { SocTrendChart } from "./SocTrendChart";

// A chart that reads a size from the page while it handles a size report makes WebKit lay out whatever has just been added elsewhere on the
// page, which ends in "ResizeObserver loop completed with undelivered notifications". The report carries the size.
const reports: ResizeObserverCallback[] = [];
let handling = false;
let reads: string[] = [];
beforeEach(() => {
  reports.length = 0;
  reads = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(cb: ResizeObserverCallback) { reports.push(cb); }
    observe() {}
    disconnect() {}
  });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => { if (handling) reads.push("clientWidth"); return 300; });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => { if (handling) reads.push("rect"); return new DOMRect(0, 0, 300, 100); });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const T = Date.UTC(2026, 10, 17, 18);
const at = (min: number) => new Date(T + min * 60_000).toISOString();
const samples = [0, 1, 2, 3].map((m) => ({ At: at(m), SpeedMph: 30, BatteryLevelPct: 70 - m, ShiftState: "D", Lat: 40, Lon: -100 }));
const charts: Record<string, ReactElement> = {
  "battery level": <SocTrendChart trend={[{ x: T, y: 70 }, { x: T + 9e6, y: 60 }]} charges={[]} domain={[T, T + 9e7]} limit={80} />,
  "battery capacity": <CapacityDots samples={[{ at: at(0), kwh_effective: 130 }]} median={130} spec={135} />,
  gauge: <ArcGauge value={64} label="64%" />,
  line: <LineChart series={[{ points: [{ x: 0, y: 1 }, { x: 1, y: 2 }] } as never]} />,
  bars: <BarChart data={[{ label: "a", value: 1 }]} />,
  "drive timeline": (
    <DriveTimeline
      drive={{ ID: "d", StartedAt: at(0), EndedAt: at(3), MaxSpeedMph: 30, AvgSpeedMph: 30, DistanceMi: 2, StartSoCPct: 70, EndSoCPct: 67 } as never} samples={samples as never} weatherPts={[]} cursorMs={null}
      onCursorChange={() => {}} viewWindow={null} onViewWindowChange={() => {}} tempUnit="f"
    />
  ),
};

it.each(Object.keys(charts))("the %s chart takes its size from the report", (name) => {
  const { container } = render(charts[name]);
  expect(reports.length).toBeGreaterThan(0);
  const before = container.innerHTML;
  act(() => {
    handling = true;
    for (const report of reports) report([{ contentRect: new DOMRect(0, 0, 90, 80) } as ResizeObserverEntry], {} as ResizeObserver);
    handling = false;
  });
  expect(reads).toEqual([]);
  expect(container.innerHTML).not.toBe(before); // the new size is drawn
});
