import { useAmbientTemp } from "../lib/ambientTemp";
import { fieldHidden } from "../lib/fieldSupport";
import { formatTemperature, usePreferences, type DistanceUnit } from "../lib/preferences";
import type { Vehicle, VehicleState } from "../lib/api";
import { useVehicleNow } from "../lib/useNowInputs";
import { conditionItems } from "./NowSlot";

export function formatDistanceMi(mi: number, unit: DistanceUnit): string {
  return `${Math.round(unit === "km" ? mi * 1.609344 : mi)} ${unit}`;
}

// The temperature outside as the Live page says it: the weather lookup with its sky word, the truck's own sensor without one.
export function useOutside(vehicle: Vehicle, state: VehicleState): string | null {
  const { temperatureUnit, distanceUnit } = usePreferences();
  const amb = useAmbientTemp();
  const weather = useVehicleNow(vehicle.id).data?.ambient;
  if (amb.enabled && weather) {
    const item = conditionItems({ weather, tempUnit: temperatureUnit, unit: distanceUnit, nowMs: Date.now(), cabin: null, asleepTodayS: null, detail: false })[0];
    return [item.v, item.note].filter(Boolean).join(" · ");
  }
  return !fieldHidden(vehicle, "outside_temp") && state.outside_temp_c ? formatTemperature(state.outside_temp_c, temperatureUnit, 0) : null;
}
