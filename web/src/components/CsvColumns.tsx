// The column picker for a CSV of the user's own: one select per field, started on the server's suggestion.
export type CsvAsk = { entries?: string[] | null; columns: string[]; fields: { name: string; required: boolean }[]; suggested: Record<string, string> };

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
  cost: "Cost",
  currency: "Currency",
};

export function csvReady(ask: CsvAsk | null, picks: Record<string, string>): boolean {
  return !ask || (ask.fields.length === 0 ? !!picks[ENTRY] : ask.fields.every((f) => !f.required || !!picks[f.name]));
}

// The file picked inside a ZIP rides with the column picks under a name no field has.
export const ENTRY = "_entry";

export function CsvColumns({ ask, picks, onPick, onEntry, className }: { ask: CsvAsk; picks: Record<string, string>; onPick: (p: Record<string, string>) => void; onEntry: (name: string) => void; className: string }) {
  // A charge has one position, which the server names as a start.
  const charges = !ask.fields.some((f) => f.name === "distance");
  const label = (n: string) => (charges && n === "start_lat" ? "Latitude" : charges && n === "start_lon" ? "Longitude" : (LABELS[n] ?? n));
  return (
    <fieldset className="grid gap-2 sm:grid-cols-2" data-csv-columns>
      <legend className="sr-only">Your file</legend>
      {ask.entries && (
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className="text-xs text-neutral-400">File in the ZIP</span>
          {/* Another file has other columns: its picks start over. */}
          <select value={picks[ENTRY] ?? ""} onChange={(e) => onEntry(e.target.value)} className={`${className} w-full min-w-0`}>
            <option value="">Choose</option>
            {ask.entries.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      )}
      {ask.fields.length > 0 && <p className="text-neutral-300 sm:col-span-2">Say which column is which. Leave out what your file does not have.</p>}
      {ask.fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1">
          <span className="text-xs text-neutral-400">{label(f.name)}{f.required ? " (needed)" : ""}</span>
          <select value={picks[f.name] ?? ""} onChange={(e) => onPick({ ...picks, [f.name]: e.target.value })} className={`${className} w-full min-w-0`}>
            <option value="">{f.required ? "Choose" : "Not in my file"}</option>
            {ask.columns.filter((c, i) => c !== "" && ask.columns.indexOf(c) === i).map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
      ))}
    </fieldset>
  );
}
