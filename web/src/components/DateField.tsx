import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type KeyboardEvent } from "react";
import { fetchVisibleActivities } from "../lib/wholeTrip";
import { Icon, nextIcon, previousIcon } from "../icons";

const day = (month: string, n: number) => `${month}-${String(n).padStart(2, "0")}`;
const addMonth = (month: string, by: number) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 1 + by, 1)).toISOString().slice(0, 7);
const text = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { ...o, timeZone: "UTC" });

type Props = { label: string; value: string; onChange: (v: string) => void; min?: string; max: string; start?: string; testId: string; className: string; onFocus?: () => void; right?: boolean };

/**
 * A day that can be typed, or chosen in a calendar that opens on a click anywhere in the field. With a mouse the calendar is this one: Chrome opens
 * its own only from the small icon, and desktop Safari never does for a field without its native look. On a touch screen a tap opens the system's.
 * start: the day whose month the calendar opens on while the field is empty.
 */
export function DateField({ label, value, onChange, min, max, start, testId, className, onFocus, right }: Props) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const own = () => !matchMedia("(pointer: coarse)").matches;
  const keys = (e: KeyboardEvent) => {
    if (e.key === " " || e.key === "F4" || (e.altKey && e.key === "ArrowDown")) { e.preventDefault(); setOpen(true); } // the browser's own calendar keys
    else if (e.key !== "Tab" && e.key !== "Shift") setOpen(false); // the day is being typed
  };
  return (
    <div className="relative min-w-0" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }} onKeyDown={(e) => { if (e.key === "Escape") { input.current?.focus(); setOpen(false); } }}>
      <label className="block text-xs text-neutral-400">
        {label}
        <input
          ref={input} type="date" value={value} min={min} max={max} data-testid={testId} className={className} onFocus={onFocus} onKeyDown={keys} onChange={(e) => onChange(e.target.value)}
          onMouseDown={(e) => { if (e.button === 0 && own()) setOpen(true); }} // the click itself is lost when onFocus changes the value under it
          onClick={(e) => { if (own()) { e.preventDefault(); setOpen(true); } }} // and never the browser's calendar as well
        />
      </label>
      {open && <Calendar label={label} value={value} min={min} max={max} start={value || start || max} right={right} onPick={(d) => { input.current?.focus(); onChange(d); setOpen(false); }} />}
    </div>
  );
}

function Calendar({ label, value, min, max, start, right, onPick }: { label: string; value: string; min?: string; max: string; start: string; right?: boolean; onPick: (d: string) => void }) {
  const [month, setMonth] = useState(() => (start > max || start < "2000" ? max : start).slice(0, 7));
  const last = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  const from = day(month, 1);
  const to = day(month, last) < max ? day(month, last) : max;
  const q = useQuery({ queryKey: ["ledger", "activities", "visible", from, to], queryFn: () => fetchVisibleActivities(from, to), staleTime: 60_000, retry: false }); // without an answer no day is marked
  const marked = new Set(q.data?.activities.map((a) => a.date));
  const arrow = "h-9 w-9 rounded-md text-neutral-300 hover:bg-neutral-800 disabled:opacity-30";
  return (
    // The press keeps the focus in the field, so a day can still be typed.
    <div role="dialog" aria-label={`${label}: calendar`} onMouseDown={(e) => e.preventDefault()} className={`absolute top-full z-20 mt-1 w-72 rounded-xl border border-neutral-700 bg-neutral-900 p-3 text-neutral-100 shadow-xl ${right ? "right-0" : "left-0"}`}>
      <div className="flex items-center justify-between text-sm">
        <button type="button" aria-label="Previous month" className={arrow} disabled={!!min && month <= min.slice(0, 7)} onClick={() => setMonth(addMonth(month, -1))}><Icon svg={previousIcon} /></button>
        <span aria-live="polite" className="font-medium">{text(from, { month: "long", year: "numeric" })}</span>
        <button type="button" aria-label="Next month" className={arrow} disabled={month >= max.slice(0, 7)} onClick={() => setMonth(addMonth(month, 1))}><Icon svg={nextIcon} /></button>
      </div>
      <div className="mt-1 grid grid-cols-7 text-center text-sm tabular-nums">
        {[4, 5, 6, 7, 8, 9, 10].map((n) => <span key={n} aria-hidden className="py-1 text-xs text-neutral-500">{text(day("2026-01", n), { weekday: "narrow" })}</span>)}
        {Array.from({ length: last }, (_, i) => day(month, i + 1)).map((d, i) => {
          const has = marked.has(d);
          return (
            <button
              key={d} type="button" data-day={d} data-marked={has || undefined} aria-pressed={d === value} aria-label={`${text(d, { weekday: "long", month: "long", day: "numeric" })}${has ? ", has drives or charges" : ""}`}
              disabled={d > max || (!!min && d < min)} onClick={() => onPick(d)} style={i === 0 ? { gridColumnStart: new Date(`${d}T00:00:00Z`).getUTCDay() + 1 } : undefined}
              className={`relative h-9 rounded-md disabled:opacity-30 ${d === value ? "bg-emerald-600 text-white" : has ? "font-medium hover:bg-neutral-800" : "text-neutral-400 hover:bg-neutral-800"}`}
            >
              {i + 1}
              {has && <span aria-hidden className={`absolute bottom-1 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full ${d === value ? "bg-white" : "bg-emerald-500"}`} />}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-neutral-400">Dots mark days with drives or charges.</p>
    </div>
  );
}
