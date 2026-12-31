// The Live page of a truck plugged in and waiting to charge (design_preview "live_v2"): the parked graph and figures its Now card leaves out.
import { useEffect, useState } from "react";
import type { Vehicle, VehicleState } from "../lib/api";
import { computeNow } from "../lib/nowState";
import { useHomeLocation, useVehicleNow } from "../lib/useNowInputs";
import { useDesignPreview } from "../lib/config";
import { usePreferences } from "../lib/preferences";
import { parkedSummary } from "../lib/parkedSeries";
import { useColdRange } from "./AmbientTempLine";
import { useAmbientTemp } from "../lib/ambientTemp";
import { ParkedGraph, ParkedRows, useParkedSeries } from "./ParkedGraph";
import { parkedPlaceText } from "./NowCard";
import { formatDistanceMi } from "./useOutside";
import { Card } from "./ui";

export function LiveWaiting({ vehicle, state }: { vehicle: Vehicle; state: VehicleState }) {
  const { distanceUnit } = usePreferences();
  const server = useVehicleNow(vehicle.id).data ?? null;
  const homeQ = useHomeLocation();
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);
  const home = homeQ.data?.set ? homeQ.data : null;
  // The Now card's own rule for "plugged in and waiting".
  const view = computeNow({ state, nowMs, asleepSinceMs: null, socAtChargeStart: null, peakKw: null, server, packKwh: vehicle.pack_kwh || null, homeRate: null, home });
  const waiting = view.kind === "plugged" && !view.atLimit;
  const on = useDesignPreview("now_parked_graph") && waiting;
  const { series } = useParkedSeries(vehicle.id, on, state.odometer_km, state.battery_level_pct);
  const amb = useAmbientTemp();
  const cold = useColdRange(vehicle.id, waiting && amb.enabled && server?.ambient ? server.ambient.temp_c : null);
  if (!waiting) return null;
  const soc = view.soc > 0 ? view.soc : null;
  const lost = series ? parkedSummary(series, soc) : null;
  const full = cold && !cold.reason && cold.range_low != null && cold.range_high != null ? (cold.range_low + cold.range_high) / 2 : null;
  const lines = [
    lost ? `${lost.value} ${lost.since}` : null,
    parkedPlaceText(view, homeQ.data?.label, distanceUnit),
    full != null ? `Full charge today ${formatDistanceMi(full, distanceUnit)}` : null,
  ].filter(Boolean);
  if (!series && lines.length === 0) return null;
  return (
    <div className="lg:col-span-2">
    <Card>
      <div data-testid="live-waiting-card" className="space-y-2">
        {series && <ParkedGraph series={series} unit={distanceUnit} nowPct={soc} plugged />}
        {series && <ParkedRows series={series} unit={distanceUnit} />}
        {lines.length > 0 && <p className="text-sm text-neutral-300">{lines.join(" · ")}</p>}
      </div>
    </Card>
    </div>
  );
}
