import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AuthUser } from "../lib/api";
import { FULL_CARD, isFullDetails, PRIVATE_CARD, rememberedParts, rememberParts, type ShareCard, type TripCardParts } from "../lib/shareParts";

const LABEL: Record<keyof TripCardParts, string> = {
  name: "Trip name",
  places: "Places: towns and chargers",
  map: "Route map",
  exact: "Exact distances and times",
  cost: "Charging cost",
};

/** The parts the user last chose for this card, on this device and account. */
export function useShareParts(card: ShareCard) {
  const userID = useQueryClient().getQueryData<AuthUser | null>(["auth", "me"])?.user_id;
  const [parts, setParts] = useState(() => rememberedParts(card, userID));
  const choose = (p: TripCardParts) => {
    setParts(p);
    rememberParts(card, userID, p);
  };
  return [parts, choose] as const;
}

// What a shared trip image shows: Private, Full details, or any mix of the parts this trip has something for (`has`). `missing` names the parts that
// are on but can't be on the image, `failed` says that is because they couldn't be loaded, and `why` says it in its own words.
export function ShareChoices({ parts, has, missing, failed = false, why, what = "trip", onChoose }: { parts: TripCardParts; has: TripCardParts; missing: string; failed?: boolean; why?: string; what?: "trip" | "drive"; onChoose: (p: TripCardParts) => void }) {
  const keys = (Object.keys(LABEL) as (keyof TripCardParts)[]).filter((k) => has[k]);
  // Private means nothing is on, a part this trip has no switch for included: it would show on the next trip that has one.
  const isPrivate = Object.values(parts).every((on) => !on), isFull = isFullDetails(parts, what === "drive" ? { ...has, exact: true } : has);
  // On a drive, moving any switch leaves Full details for good: the time of day comes only from that button.
  const turn = (k: keyof TripCardParts, on: boolean) => onChoose({ ...parts, name: parts.name && has.name, cost: parts.cost && has.cost, exact: what !== "drive" && parts.exact, [k]: on });
  const them = missing === "map" ? "it" : "them";
  return (
    <>
      <div role="group" aria-label="What the image shows" className="grid grid-cols-2 gap-2">
        {([["Private", PRIVATE_CARD, isPrivate], ["Full details", FULL_CARD, isFull]] as const).map(([label, p, on]) => (
          <button
            key={label}
            type="button"
            aria-pressed={on}
            onClick={() => onChoose(p)}
            className={`min-h-11 rounded-lg border px-4 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 ${on ? "border-emerald-500 font-semibold text-neutral-50" : "border-neutral-700 text-neutral-300 hover:border-neutral-500"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div>
        {keys.map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-3 text-sm text-neutral-200">
            <input type="checkbox" className="size-5 accent-emerald-500" checked={parts[k]} onChange={(e) => turn(k, e.target.checked)} data-testid={`trip-card-${k}`} />
            {what === "drive" && k === "places" ? "Places: towns" : LABEL[k]}
          </label>
        ))}
      </div>
      {missing && (
        <p role="status" className={`text-xs ${why ? "text-neutral-400" : "text-amber-300"}`} data-testid="trip-card-missing">
          {why ?? (failed ? `The ${missing} couldn't be loaded, so the image leaves ${them} out.` : `This ${what} has no ${missing} that can be shared, so the image leaves ${them} out.`)}
        </p>
      )}
    </>
  );
}
