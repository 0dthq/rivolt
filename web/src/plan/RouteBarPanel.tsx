import type { StartCharge } from "./startCharge";
import "../styles/next-plan.css";
import { useId, useState, type ReactNode } from "react";
import { useDesignPreview } from "../lib/config";
import { Icon, swapEndsIcon } from "../icons";

// The map-first planner's route bar. Always visible: From and
// To with a swap button, the departure chip, the starting SoC slider, and the
// Plan action. Everything else sits under a "More options" disclosure,
// collapsed by default, with a badge counting the options that are not at
// their defaults.
//
// The fields themselves (location search, departure picker, via stops, ...)
// are passed in as nodes, so this component owns the structure and behaviour
// and the page keeps owning the data. Styling hooks are data attributes on
// plain elements: data-plan-endpoints, data-plan-swap, data-plan-when,
// data-plan-soc, data-plan-more, data-plan-more-toggle, data-plan-more-body.
export function RouteBar({
  from,
  to,
  overnights,
  onSwap,
  when,
  soc,
  more,
  moreCount,
  submit,
}: {
  from: ReactNode;
  to: ReactNode;
  // The nights of the trip, right under From and To: the hint, each overnight, and the add button.
  overnights?: ReactNode;
  onSwap: () => void;
  // The departure chip ("Now" or the picked time) and its popovers.
  when: ReactNode;
  soc: {
    // The typed value; "" means "use the live state".
    value: string;
    // The vehicle's live SoC, shown when value is empty (null: unknown).
    live: number | null;
    // The charge limit set in the truck (null: unknown), and what is assumed while nothing is chosen.
    limit?: number | null;
    auto?: StartCharge | null;
    onChange: (v: string) => void;
  };
  // The disclosure body: via stops, overnight limits, target SoC, drive mode,
  // adapter, the charging tip.
  more: ReactNode;
  // How many of those are not at their defaults.
  moreCount: number;
  // The Plan action (data-plan-submit block with button and spinner).
  submit: ReactNode;
}) {
  // plan_v2: the badge says what the number is ("2 changed").
  const v2 = useDesignPreview("plan_v2");
  const [open, setOpen] = useState(false);
  const moreId = useId();
  const typed = soc.value.trim() !== "" && Number.isFinite(Number(soc.value)) ? Number(soc.value) : null;
  const shown = typed ?? soc.auto?.soc ?? soc.live;
  // The slider's figure is the truck's own only while nothing else is chosen or assumed.
  const live = typed == null && (soc.auto == null || soc.auto.is === "now");
  const now = soc.live == null ? null : Math.round(soc.live);
  const limit = soc.limit ?? null;
  const choices = [
    now == null ? null : { key: "now", label: `Now ${now}%`, value: now },
    limit == null ? null : { key: "limit", label: `Charge limit ${limit}%`, value: limit },
    now == null && limit == null ? null : { key: "full", label: "100%", value: 100 },
  ].filter((c) => c != null);
  // "Now" while leaving now is what the plan takes by itself, so it types nothing and goes on following the truck.
  const pick = (c: { key: string; value: number }) => soc.onChange(c.key === "now" && soc.auto && !soc.auto.line ? "" : String(c.value));
  // One button at a time, also when two stand for the same charge.
  const pressed = typed == null ? soc.auto?.is || undefined : choices.find((c) => c.value === typed)?.key;
  // No truck: there is no live charge to fall back on (and the server needs a charge to plan), so the slider says to set one, with no "Use live".
  return (
    <>
      <div data-plan-endpoints>
        {from}
        <button type="button" data-plan-swap aria-label="Swap From and To" onClick={onSwap}>
          <Icon svg={swapEndsIcon} />
        </button>
        {to}
      </div>
      {overnights && <div data-plan-nights>{overnights}</div>}
      <div data-plan-when>{when}</div>
      <div data-plan-soc>
        <div data-plan-soc-head>
          <span id={`${moreId}-soc`}>Charge at start</span>
          <output aria-live="polite" htmlFor={`${moreId}-soc-range`}>
            {shown == null ? "set a charge" : `${Math.round(shown)}%`}
          </output>
          {typed != null && soc.live == null && (
            <button type="button" data-plan-soc-reset onClick={() => soc.onChange("")}>
              Clear
            </button>
          )}
        </div>
        {choices.length > 0 && (
          <div data-plan-soc-choices role="group" aria-label="Charge at start" className="mb-1 mt-1.5 flex flex-wrap gap-1.5">
            {choices.map((c) => (
              <button key={c.key} type="button" data-plan-chip aria-pressed={pressed === c.key} onClick={() => pick(c)}>
                {c.label}
              </button>
            ))}
          </div>
        )}
        <input
          id={`${moreId}-soc-range`}
          type="range"
          min={5}
          max={100}
          step={1}
          aria-label="Charge at start"
          aria-valuetext={shown == null ? "not set" : `${Math.round(shown)} percent${live ? ", live" : ""}`}
          value={shown ?? 5}
          data-unset={shown == null ? "true" : undefined}
          onChange={(e) => soc.onChange(e.target.value)}
          className="ui-range"
          style={{ "--fill": `${Math.max(0, Math.min(100, (((shown ?? 5) - 5) / 95) * 100))}%` } as React.CSSProperties}
        />
        {typed == null && soc.auto?.line && <p data-plan-soc-assumed className="mt-1 text-xs text-neutral-400">{soc.auto.line}</p>}
      </div>
      <div data-plan-more data-open={open ? "true" : undefined}>
        <button
          type="button"
          data-plan-more-toggle
          aria-expanded={open}
          aria-controls={moreId}
          onClick={() => setOpen((v) => !v)}
        >
          <span>More options</span>
          {moreCount > 0 && (
            <span data-plan-more-count aria-label={`${moreCount} changed`}>
              {v2 ? `${moreCount} changed` : moreCount}
            </span>
          )}
        </button>
        <div id={moreId} data-plan-more-body hidden={!open}>
          {more}
        </div>
      </div>
      {submit}
    </>
  );
}
