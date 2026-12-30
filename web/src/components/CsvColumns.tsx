// The column picker for a CSV of the user's own: one select per field, started on the server's suggestion.
export type CsvAsk = { columns: string[]; fields: { name: string; required: boolean }[]; suggested: Record<string, number> };

const LABELS: Record<string, string> = {
  start: "Start time",
  end: "End time",
  distance: "Distance",
  start_soc: "Battery at start",
  end_soc: "Battery at end",
  start_odometer: "Odometer at start",
  end_odometer: "Odometer at end",
  start_lat: "Start latitude",
  start_lon: "Start longitude",
  end_lat: "End latitude",
  end_lon: "End longitude",
  max_speed: "Top speed",
  avg_speed: "Average speed",
  energy_used: "Energy used",
  energy_added: "Energy added",
  max_power: "Peak power",
  avg_power: "Average power",
  vehicle: "Vehicle",
};

export function csvReady(ask: CsvAsk | null, picks: Record<string, string>): boolean {
  return !ask || ask.fields.every((f) => !f.required || !!picks[f.name]);
}

export function CsvColumns({ ask, picks, onPick, className }: { ask: CsvAsk; picks: Record<string, string>; onPick: (p: Record<string, string>) => void; className: string }) {
  // A charge has one position, which the server names as a start.
  const charges = !ask.fields.some((f) => f.name === "distance");
  const label = (n: string) => (charges && n === "start_lat" ? "Latitude" : charges && n === "start_lon" ? "Longitude" : (LABELS[n] ?? n));
  return (
    <fieldset className="grid gap-2 sm:grid-cols-2" data-csv-columns>
      <legend className="mb-2 text-neutral-300">Say which column is which. Leave out what your file does not have.</legend>
      {ask.fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1">
          <span className="text-xs text-neutral-400">{label(f.name)}{f.required ? " (needed)" : ""}</span>
          <select value={picks[f.name] ?? ""} onChange={(e) => onPick({ ...picks, [f.name]: e.target.value })} className={`${className} w-full min-w-0`}>
            <option value="">{f.required ? "Choose" : "Not in my file"}</option>
            {/* By number: two columns may share a name. */}
            {ask.columns.map((c, i) => <option key={i} value={String(i)}>{c || `Column ${i + 1}`}</option>)}
          </select>
        </label>
      ))}
    </fieldset>
  );
}
