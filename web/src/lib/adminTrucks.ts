import { useQuery } from "@tanstack/react-query";
import { fleet, vehicleName, type AdminVehicleRow } from "./adminFleet";
import { displayName, useUsersByIds } from "./adminUsersQuery";

export type TruckChoice = { id: string; label: string };

async function allVehicles(): Promise<AdminVehicleRow[]> {
  const rows: AdminVehicleRow[] = [];
  let after: string | undefined;
  do {
    const page = await fleet.vehicles("all", after);
    rows.push(...page.vehicles);
    after = page.next;
  } while (after);
  return rows;
}

// Trucks by name, for picking them: the owner's name and the model, by the Rivian id a setting stores. Two trucks that would
// read the same also carry the end of their id.
export function useTruckChoices(enabled: boolean) {
  // Its own key: the Vehicles page keeps pages of another shape under ["admin", "fleet", "vehicles", …].
  const q = useQuery({ queryKey: ["admin", "trucks"], queryFn: allVehicles, enabled, staleTime: 60_000, retry: 0 });
  const rows = q.data ?? [];
  const owners = useUsersByIds(rows.map((v) => v.user_id));
  // A truck two accounts share is one truck to a setting: one row, naming both.
  const byTruck = new Map<string, { row: AdminVehicleRow; names: Set<string> }>();
  for (const v of rows) {
    const u = owners.byId.get(v.user_id);
    const t = byTruck.get(v.rivian_id) ?? { row: v, names: new Set<string>() };
    t.names.add(u ? displayName(u) : "Unknown owner");
    byTruck.set(v.rivian_id, t);
  }
  const plain = [...byTruck].map(([id, t]) => ({ id, label: `${[...t.names].sort().join(", ")} · ${vehicleName(t.row)}` }));
  const seen = new Map<string, number>();
  for (const t of plain) seen.set(t.label, (seen.get(t.label) ?? 0) + 1);
  const trucks: TruckChoice[] = plain
    .map((t) => (seen.get(t.label)! > 1 ? { ...t, label: `${t.label} (…${t.id.slice(-4)})` } : t))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { trucks, isLoading: enabled && (q.isLoading || owners.isLoading), isError: q.isError };
}
