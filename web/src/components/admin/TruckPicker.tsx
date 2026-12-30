import { useState } from "react";
import type { TruckChoice } from "../../lib/adminTrucks";

// Picks trucks for a setting. A picked id with no truck any more stays listed, so it can be taken out.
export function TruckPicker({
  label, trucks, isLoading, isError, picked, onChange,
}: {
  label: string; // names the search box: "Search trucks for <label>"
  trucks: TruckChoice[];
  isLoading: boolean;
  isError: boolean;
  picked: string[];
  onChange: (next: string[]) => void;
}) {
  const [q, setQ] = useState("");
  if (isError) return <p role="alert" className="text-xs text-rose-300">Couldn't load the trucks. Close and open the setting again.</p>;
  if (isLoading) return <p className="text-xs text-neutral-400">Loading trucks…</p>;
  const known = new Set(trucks.map((t) => t.id));
  const gone = picked.filter((id) => !known.has(id)).map((id) => ({ id, label: `A truck no longer here (${id})` }));
  const t = q.trim().toLowerCase();
  const shown = [...gone, ...trucks].filter((c) => !t || c.label.toLowerCase().includes(t));
  return (
    <div className="space-y-2">
      <input type="search" aria-label={`Search trucks for ${label}`} placeholder="Search name or model" value={q} onChange={(e) => setQ(e.target.value)} className="input !w-full sm:!w-64" />
      <ul className="max-h-48 divide-y divide-neutral-800 overflow-y-auto rounded-md border border-neutral-800 text-sm">
        {shown.map((c) => (
          <li key={c.id}>
            <label className="flex items-center gap-2 px-3 py-1.5">
              <input type="checkbox" checked={picked.includes(c.id)} onChange={(e) => onChange(e.target.checked ? [...picked, c.id] : picked.filter((x) => x !== c.id))} />
              <span className="text-neutral-100">{c.label}</span>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li className="px-3 py-2 text-xs text-neutral-400">No trucks match.</li>}
      </ul>
      <p className="text-xs text-neutral-400">{picked.length} selected</p>
    </div>
  );
}
