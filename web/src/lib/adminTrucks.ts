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
  const q = useQuery({ queryKey: ["admin", "fleet", "vehicles", "all"], queryFn: allVehicles, enabled, staleTime: 60_000, retry: 0 });
  const rows = q.data ?? [];
  const owners = useUsersByIds(rows.map((v) => v.user_id));
  const plain = rows.map((v) => {
    const u = owners.byId.get(v.user_id);
    return { id: v.rivian_id, label: `${u ? displayName(u) : "Unknown owner"} · ${vehicleName(v)}` };
  });
  const seen = new Map<string, number>();
  for (const t of plain) seen.set(t.label, (seen.get(t.label) ?? 0) + 1);
  const trucks: TruckChoice[] = plain
    .map((t) => (seen.get(t.label)! > 1 ? { ...t, label: `${t.label} (…${t.id.slice(-4)})` } : t))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { trucks, isLoading: enabled && (q.isLoading || owners.isLoading), isError: q.isError };
}
