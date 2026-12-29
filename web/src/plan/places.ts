// The one-tap places under a planner search box: every saved place once, and two of the same name told apart.
import type { HomePoint } from "./plannerHelpers";
import { haversineMeters, HOME_LABEL_RADIUS_M } from "./plannerHelpers";
import type { PlannerFavorite } from "../lib/api";

export type PlaceChip = { key: string; label: string; lat: number; lon: number; home?: boolean };

export const atHome = (p: { lat: number; lon: number }, home: HomePoint | null | undefined) =>
  !!home && haversineMeters({ lat: p.lat, lon: p.lon }, { lat: home.latitude, lon: home.longitude }) <= HOME_LABEL_RADIUS_M;

export const homeChip = (home: HomePoint | null | undefined): PlaceChip[] =>
  home ? [{ key: "home", label: home.label || "Home", lat: home.latitude, lon: home.longitude, home: true }] : [];

// The street or town of the address a place was saved with: its first part that is not the name itself.
const areaOf = (f: PlannerFavorite) =>
  (f.address ?? "").split(",").map((s) => s.trim()).find((s) => s && s.toLowerCase() !== f.label.trim().toLowerCase());

/** A place saved at home is the Home chip. Places are never merged: a second "CB" says its town or street, or is "CB 2". */
export function savedPlaceChips(favorites: PlannerFavorite[], home: HomePoint | null | undefined): PlaceChip[] {
  const list = favorites.filter((f) => !atHome({ lat: f.latitude, lon: f.longitude }, home));
  const key = (s: string) => s.trim().toLowerCase();
  const count = new Map<string, number>();
  for (const f of list) count.set(key(f.label), (count.get(key(f.label)) ?? 0) + 1);
  const used = new Set(list.filter((f) => count.get(key(f.label)) === 1).map((f) => key(f.label)));
  return list.map((f) => {
    let label = f.label;
    if ((count.get(key(f.label)) ?? 0) > 1) {
      const area = areaOf(f);
      label = area ? `${f.label} · ${area}` : f.label;
      for (let n = 2; used.has(key(label)); n++) label = `${f.label} ${n}`;
      used.add(key(label));
    }
    return { key: f.id, label, lat: f.latitude, lon: f.longitude };
  });
}

/** Asks again when the name is already one of the saved places; the same name a second time saves it anyway. Null when given up. */
export function askPlaceName(favorites: PlannerFavorite[], suggested: string, prompt: (message: string, value: string) => string | null): string | null {
  let name = prompt("Save as favorite — pick a short name:", suggested)?.trim();
  while (name) {
    const taken = favorites.find((f) => f.label.trim().toLowerCase() === name!.toLowerCase());
    if (!taken) return name;
    const again: string | undefined = prompt(`You already have a place called ${taken.label}. Type another name, or press OK to save it anyway.`, name)?.trim();
    if (!again || again.toLowerCase() === name.toLowerCase()) return again || null;
    name = again;
  }
  return null;
}
