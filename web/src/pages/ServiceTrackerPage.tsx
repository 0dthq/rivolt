import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ServiceShell } from "../components/ServiceShell";
import { Card, ErrorBox, Spinner } from "../components/ui";
import { ApiError, backend } from "../lib/api";
import { displayTimeZone } from "../lib/format";
import { MI_PER_KM, usePreferences } from "../lib/preferences";
import { clockText, dayText } from "../lib/serviceReport";
import { isDone, keptText, partNote, requestLine, sinceLines, sortVisits, trackerError, visitLines, visitTitle, warrantyText, type PartState, type TrackerPart } from "../lib/serviceTracker";

const MAX_PAST = 5;

// Truck > Service visits: what Rivian returns about the truck's service. It is read when the page is opened or Refresh is tapped, at no other
// time, and nothing here can book, change or cancel anything.
export default function ServiceTrackerPage() {
  return (
    <ServiceShell part="tracker" title="Service visits" subtitle="What Rivian shares about your truck's service" connect="Connect your Rivian to see its service visits here.">
      {(vehicleID) => <Tracker key={vehicleID} vehicleID={vehicleID} />}
    </ServiceShell>
  );
}

const errorText = (e: unknown) => (e instanceof ApiError ? trackerError(e.status, (e.body as { error?: unknown } | null)?.error) : trackerError(0, null));

function Tracker({ vehicleID }: { vehicleID: string }) {
  const tz = displayTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const { distanceUnit } = usePreferences();
  const client = useQueryClient();
  const key = ["service", "tracker", vehicleID];
  // No retry, no refetch on reconnect: each read is several Rivian calls, made only because the owner asked.
  const q = useQuery({ queryKey: key, queryFn: () => backend.serviceTracker(vehicleID), staleTime: 10 * 60_000, retry: false, refetchOnReconnect: false });
  // The same query as the Truck page: the stored state, for the odometer.
  const state = useQuery({ queryKey: ["rivian", "state", vehicleID], queryFn: () => backend.vehicleState(vehicleID), staleTime: 60_000, retry: 0 });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const refresh = async () => {
    setBusy(true);
    setFailed("");
    try {
      client.setQueryData(key, await backend.serviceTracker(vehicleID, true));
    } catch (e) {
      setFailed(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const button = (
    <button
      type="button"
      onClick={refresh}
      disabled={busy || q.isFetching}
      className="rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:border-neutral-500 disabled:opacity-50"
    >
      {busy ? "Refreshing…" : "Refresh"}
    </button>
  );

  if (q.isLoading) return <Spinner />;
  if (!q.data) {
    return (
      <>
        <ErrorBox title="Couldn't read your service visits" detail={failed || errorText(q.error)} />
        {button}
      </>
    );
  }
  const d = q.data;
  const visits = sortVisits(d.visits);
  const open = visits.filter((v) => !isDone(v));
  const past = visits.filter(isDone);
  // With both lists empty, say which account was read: Rivian lists visits by account.
  const noneListed = d.visits_state === "ok" && d.requests_state === "ok" && d.visits.length === 0 && d.requests.length === 0;
  const forWhom = noneListed ? ` for ${d.account_email || "the connected Rivian account"}` : "";
  // Rivian lists visits by the account that booked them, so a driver account never gets the main account's: say so where the visits would be.
  const driverNone = d.account_role === "driver" && d.visits_state === "ok" && d.visits.length === 0;
  const noVisits = driverNone
    ? "Rivolt is connected with a driver account, as we recommend. Rivian lists visits only for the account that booked them, so look in the Rivian app for visits booked with the main account."
    : `Rivian lists no open visits${forWhom}.${noneListed ? " If you see one in the Rivian app, check that it's signed in with the same account." : ""}`;
  const kept = (part: TrackerPart) => (d.kept?.[part] ? keptText(d.kept[part], tz) : "");
  const odometerMi = (state.data?.odometer_km ?? 0) * MI_PER_KM;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-neutral-400">
          Read from Rivian {dayText(d.fetched_at, tz)}, {clockText(d.fetched_at, tz)}
        </p>
        {button}
      </div>
      {failed && (
        <p role="alert" className="text-sm text-rose-300">
          Couldn't refresh. {failed}
        </p>
      )}

      <Part title="Appointments" part="visits" what="your appointments" state={d.visits_state} kept={kept("visits")} count={open.length} empty={noVisits}>
        {open.map((v, i) => (
          <Row key={i} title={visitTitle(v)} lines={visitLines(v, tz)} />
        ))}
      </Part>
      <Part title="Open requests" part="requests" what="your open requests" state={d.requests_state} kept={kept("requests")} count={d.requests.length} empty={`Rivian lists no open requests${forWhom}.`}>
        {d.requests.map((r, i) => (
          <Row key={i} title={r.title || "Service request"} lines={[requestLine(r, tz)]} />
        ))}
      </Part>

      {(d.since || d.since_failed) && (
        <Card title={d.since ? `Charging since the visit on ${dayText(d.since.visit_at, tz)}` : "Charging since your last visit"}>
          <div data-service-since className="space-y-1 text-sm text-neutral-300">
            {d.since ? sinceLines(d.since).map((l) => <p key={l}>{l}</p>) : <p>Your charging history didn't load, so there is nothing to compare.</p>}
          </div>
          {d.since && <p className="mt-2 text-xs text-neutral-400">From the charges Rivolt recorded. It doesn't show what was repaired or whether a repair worked.</p>}
        </Card>
      )}

      <Part title="Warranty" part="warranty" what="your warranty" state={d.warranty_state} kept={kept("warranty")} count={d.warranty.length} empty="Rivian listed no warranties.">
        {d.warranty.map((w, i) => {
          const t = warrantyText(w, odometerMi, distanceUnit, new Date());
          return <Row key={i} title={w.name} lines={[t.left, t.ends]} />;
        })}
      </Part>
      <Part title="Maintenance due" part="maintenance" what="maintenance" state={d.maintenance_state} kept={kept("maintenance")} count={d.maintenance.length} empty="Rivian lists nothing as due.">
        {d.maintenance.map((m, i) => (
          <Row key={i} title={m.description} lines={[]} />
        ))}
      </Part>
      {past.length > 0 && (
        <Part title="Past visits" part="past" what="past visits" state="ok" count={past.length} empty="">
          {past.slice(0, MAX_PAST).map((v, i) => (
            <Row key={i} title={visitTitle(v)} lines={visitLines(v, tz)} />
          ))}
          {past.length > MAX_PAST && <li className="pt-3 text-xs text-neutral-400">{past.length - MAX_PAST} older not shown.</li>}
        </Part>
      )}
      <p className="text-xs text-neutral-400">
        To book, change or cancel a visit, use the Rivian app. Rivolt only reads this, doesn't save it, and is not connected to Rivian.
      </p>
    </>
  );
}

type PartProps = { title: string; part: string; what: string; state: PartState; kept?: string; count: number; empty: string; children: ReactNode };
function Part({ title, part, what, state, kept, count, empty, children }: PartProps) {
  const note = partNote(state, count, empty, what);
  return (
    <Card title={title}>
      <div data-service-part={part}>
        {note ? <p className="text-sm text-neutral-400">{note}</p> : <ul className="divide-y divide-neutral-800">{children}</ul>}
        {kept && <p className="mt-3 text-xs text-amber-300">{kept}</p>}
      </div>
    </Card>
  );
}

function Row({ title, lines }: { title: string; lines: string[] }) {
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <p className="text-sm font-medium text-neutral-100">{title}</p>
      {lines.filter(Boolean).map((l) => (
        <p key={l} className="mt-0.5 text-sm text-neutral-300">
          {l}
        </p>
      ))}
    </li>
  );
}
