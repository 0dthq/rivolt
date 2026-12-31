// "13 min", "1 h 5 min", "2 h": how long the truck sat between two legs (a whole number of hours drops the "0 min", as on iOS).
export function parkedText(min: number): string {
  if (min < 60) return `${min} min`;
  if (min % 60 === 0) return `${min / 60} h`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

// legsSummary is the collapsed Legs row: "3 legs · parked 13 min, 19 min". Up to three stops are listed; more than that, "parked 4 times".
export function legsSummary(legs: { parkedMinAfter?: number | null }[]): string {
  const parked = legs.map((l) => l.parkedMinAfter).filter((m): m is number => m != null);
  const head = `${legs.length} legs`;
  if (parked.length === 0) return head;
  if (parked.length > 3) return `${head} · parked ${parked.length} times`;
  return `${head} · parked ${parked.map(parkedText).join(", ")}`;
}

// stopLabels is the drive map's parking labels: stops at one place (both at home) are one dot with one label.
export function stopLabels(stops: { lat: number; lon: number; min: number }[]): { lat: number; lon: number; label: string }[] {
  const places: { lat: number; lon: number; mins: number[] }[] = [];
  for (const { lat, lon, min } of stops) {
    const here = places.find((p) => Math.hypot((lat - p.lat) * 111_195, (lon - p.lon) * 111_195 * Math.cos((lat * Math.PI) / 180)) < 150);
    if (here) here.mins.push(min);
    else places.push({ lat, lon, mins: [min] });
  }
  return places.map(({ lat, lon, mins }) => ({ lat, lon, label: mins.length > 3 ? `Parked ${mins.length} times` : `Parked ${mins.map(parkedText).join(", ")}` }));
}
