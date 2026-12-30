import { Link } from "react-router-dom";
import { useDemoEnabled } from "../lib/config";
import type { NoTruckError } from "./noTruck";
import { KEEP_EVENT } from "./plannerDraft";

const DEMO_HOST = "https://demo.rivolt.dev";
const link = "font-medium text-emerald-300 underline hover:text-emerald-200";

// NoTruckNotice: a plan that cannot work without a truck, with the two ways on: connecting it, and a sample trip, which visitors have too.
export function NoTruckNotice({ error }: { error: NoTruckError }) {
  const demoEnabled = useDemoEnabled();
  const hosted = /(^|\.)rivolt\.dev$/.test(window.location.hostname);
  const { title, before, action } = error.copy;
  return (
    <div role="alert" data-no-truck={error.reason} className="rounded-lg border border-neutral-700 bg-neutral-900/60 px-4 py-3 text-sm text-neutral-300">
      <div className="font-semibold text-neutral-100">{title}</div>
      <p className="mt-1">
        {before}
        <Link to="/settings?tab=account#rivian" className={link} onClick={() => window.dispatchEvent(new Event(KEEP_EVENT))}>{action}</Link>
        {demoEnabled ? (
          <>, or <Link to="/demo/trips/plan" className={link}>try a sample trip</Link>.</>
        ) : hosted ? (
          <>, or <a href={`${DEMO_HOST}/demo/trips/plan`} className={link}>try a sample trip</a>.</>
        ) : (
          "."
        )}
      </p>
    </div>
  );
}
