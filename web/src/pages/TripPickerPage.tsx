import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { DateField } from "../components/DateField";
import { ProLimitNotice } from "../components/ProLimitNotice";
import { Card, ErrorBox, PageHeader, Spinner } from "../components/ui";
import { ApiError, backend } from "../lib/api";
import { displayTimeZone, durationSeconds } from "../lib/format";
import { planDate } from "../lib/plan";
import { usePreferences, type DistanceUnit } from "../lib/preferences";
import { proLimitOf, retryUnlessLimit } from "../lib/proLimit";
import { usePinnedBar } from "../lib/usePinnedBar";
import { activityKey, isPicked, pickDays, pickedText, rowLabel, takenBy, type Before, type PickRow } from "../lib/tripPicker";
import {
  editTripPath, fetchLatestDrive, fetchTripActivities, fetchVisibleActivities, fetchWholeTrip, minutesText, refName, ROAD_TRIPS_PATH, saveOwnTrip, TRIP_MAX_ACTIVITIES, TRIP_MAX_DAYS, TRIP_NAME_MAX, tripDates, tripDayLabel, tripDistance, wholeTripPath,
  type OwnTripRef, type TripActivity, type WholeTrip,
} from "../lib/wholeTrip";

const FIELD = "mt-1 block min-h-11 w-full rounded-md border border-neutral-700 bg-neutral-900 px-3 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-emerald-600 focus:outline-none";
// iPhone Safari draws a date field at a size of its own, wider than its column and too low, unless its native look is off. The date is
// then at the top of the box: the padding puts it in the middle.
const DATE_FIELD = `${FIELD} min-w-0 appearance-none py-[9px] [&::-webkit-date-and-time-value]:text-left`;
const BUTTON = "min-h-11 rounded-md px-4 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:opacity-50";

const zone = () => displayTimeZone();
const ymd = (d: Date) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: zone() }).format(d);
const plusDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const RECENT_DAYS = 14; // how far back from the latest drive the list goes before any days are chosen

// Makes a road trip from drives and charges the user picks, or changes one: /activity/trips/new and /activity/trips/:id/edit. Changing an automatic
// trip saves the user's own version of it.
export default function TripPickerPage() {
  const { id } = useParams();
  const { state } = useLocation();
  const q = useQuery({ queryKey: ["ledger", "trip", id], queryFn: () => fetchWholeTrip(id!), enabled: !!id, staleTime: 60_000, retry: retryUnlessLimit(1) });
  if (!id) return <Picker trip={null} />;
  if (q.isPending) return <Spinner />;
  if (q.isError) {
    const limit = proLimitOf(q.error);
    const missing = q.error instanceof ApiError && q.error.status === 404;
    return (
      <div className="space-y-4">
        <PageHeader title="Edit activities" actions={<Link to="/activity" className="text-sm text-neutral-400 hover:text-neutral-200">Back to Activity</Link>} />
        {limit ? <ProLimitNotice limit={limit} /> : <ErrorBox title={missing ? "This trip can't be found" : "Couldn't load this trip"} detail={missing ? "Its drives may have been merged, edited or deleted." : "Try again in a moment."} />}
      </div>
    );
  }
  if (q.data.replaced_by) return <Navigate to={editTripPath(q.data.replaced_by.trip_id)} state={state} replace />;
  return <Picker key={q.data.trip.trip_id} trip={q.data} />;
}

function beforeOf(t: WholeTrip): Before {
  const days = t.days.map((d) => d.date);
  return {
    tripID: t.trip.trip_id, first: days[0] ?? ymd(new Date(t.trip.started_at)), last: days[days.length - 1] ?? ymd(new Date(t.trip.ended_at)),
    keys: new Set([...t.trip.drive_ids.map((id) => activityKey({ kind: "drive", id })), ...t.trip.charge_ids.map((id) => activityKey({ kind: "charge", id }))]),
  };
}

function Picker({ trip }: { trip: WholeTrip | null }) {
  const { distanceUnit } = usePreferences();
  const navigate = useNavigate();
  const location = useLocation();
  // The trip's page leads back to where the trip was opened from; a new one is made from the Trips list.
  const state = trip ? location.state : { roadTrips: true };
  const qc = useQueryClient();
  const before = useMemo(() => trip && beforeOf(trip), [trip]);
  const bar = usePinnedBar<HTMLDivElement>();
  const [title, setTitle] = useState(trip?.trip.name ?? "");
  const [first, setFirst] = useState(before?.first ?? "");
  const [last, setLast] = useState(before?.last ?? "");
  const [touched, setTouched] = useState<ReadonlyMap<string, boolean>>(new Map());
  const today = ymd(new Date());
  const tooLong = !!first && !!last && (Date.parse(last) - Date.parse(first)) / 86_400_000 + 1 > TRIP_MAX_DAYS;
  const backwards = !!first && !!last && last < first;
  const ready = !!first && !!last && first >= "2000" && !backwards && !tooLong; // a year being typed passes through 0002
  // Until both days are chosen a new trip lists the latest days that have drives, with nothing ticked.
  const recent = !trip && !ready && !backwards && !tooLong;
  const latestQ = useQuery({ queryKey: ["drives", "latest"], queryFn: fetchLatestDrive, enabled: !trip, staleTime: 60_000 });
  const latest = latestQ.data?.at && ymd(new Date(latestQ.data.at));
  const until = latest && plusDays(latest, RECENT_DAYS - 1);
  const [from, to] = !recent ? [first, last] : latest && until ? [plusDays(latest, 1 - RECENT_DAYS), until < today ? until : today] : ["", ""];
  const listed = ready || (recent && !!latest);
  const q = useQuery({ queryKey: ["ledger", "activities", ...(recent ? ["visible"] : []), from, to], queryFn: () => (recent ? fetchVisibleActivities : fetchTripActivities)(from, to), enabled: listed, staleTime: 60_000, retry: retryUnlessLimit(1) });

  const vehiclesQ = useQuery({ queryKey: ["vehicles", "owned"], queryFn: () => backend.listOwnedVehicles(), staleTime: 5 * 60_000 });
  const vehicles = vehiclesQ.data?.vehicles;
  const [chosen, setChosen] = useState<string | null>(null);
  const all = useMemo(() => q.data?.activities ?? [], [q.data]);
  const count = (v: string) => all.filter((a) => a.vehicle_id === v).length;
  const present = [...new Set(all.map((a) => a.vehicle_id))].sort((a, b) => count(b) - count(a));
  // One truck per trip: the trip's own, the one chosen here, or the one with the most in these days.
  const truck = trip?.trip.vehicle_id ?? (chosen && present.includes(chosen) ? chosen : present[0]);
  const truckName = (v: string) => { const x = vehicles?.find((o) => o.rivian_vehicle_id === v); return x?.display_name || x?.model || "Another vehicle"; };

  const list = useMemo(() => all.filter((a) => a.vehicle_id === truck), [all, truck]);
  const days = useMemo(() => (recent ? pickDays(list).reverse() : pickDays(list)), [list, recent]);
  const ticked = (a: TripActivity) => isPicked(a, touched, before, !recent);
  const picked = list.filter(ticked);
  const drives = picked.filter((a) => a.kind === "drive");
  const charges = picked.filter((a) => a.kind === "charge");
  const shown = listed && q.isSuccess; // only what can be seen is saved
  const tooMany = picked.length > TRIP_MAX_ACTIVITIES;
  const set = (as: TripActivity[], on: boolean) => setTouched((m) => {
    const next = new Map(m);
    for (const a of as) if (recent && !on) next.delete(activityKey(a)); else next.set(activityKey(a), on); // nothing is ticked there to begin with, so nothing is left out
    return next;
  });

  const save = useMutation({
    mutationFn: () => saveOwnTrip(trip?.own ? trip.trip.trip_id : null, { title, drive_ids: drives.map((a) => a.id), charge_ids: charges.map((a) => a.id) }),
    onSuccess: async (r) => {
      // Not read again here: this page would follow an automatic trip to the version just saved. The trip's page is read before it opens.
      await qc.invalidateQueries({ queryKey: ["ledger"], refetchType: "none" });
      await qc.fetchQuery({ queryKey: ["ledger", "trip", r.trip_id], queryFn: () => fetchWholeTrip(r.trip_id) }).catch(() => undefined); // its page says what is wrong
      navigate(wholeTripPath(r.trip_id), { replace: true, state });
      window.scrollTo(0, 0); // Save is under a long list; the trip opens at its top
    },
    onError: (e) => { if (e instanceof ApiError && e.status === 409) void q.refetch(); },
  });
  const cancel = trip ? wholeTripPath(trip.trip.trip_id) : ROAD_TRIPS_PATH;
  const limit = q.isError ? proLimitOf(q.error) : null;
  const missing = (trip?.own?.missing_drives ?? 0) + (trip?.own?.missing_charges ?? 0);
  return (
    <form className="space-y-4" data-testid="trip-picker" onSubmit={(e) => { e.preventDefault(); if (shown && !save.isPending && drives.length > 0 && !tooMany) save.mutate(); }}>
      <PageHeader title={trip ? "Edit activities" : "New trip"} wrap subtitle={trip ? trip.trip.name || tripDates(trip.trip.started_at, trip.trip.ended_at) : undefined} />
      {trip && !trip.own && <p className="text-sm text-neutral-400">Rivolt found this trip by itself. Saving makes your own version, which is listed instead.</p>}
      <Card title="Trip">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:max-w-xl">
          <label className="col-span-2 text-xs text-neutral-400">
            Title
            <input value={title} maxLength={TRIP_NAME_MAX} autoComplete="off" enterKeyHint="done" placeholder="The dates, if left empty" onChange={(e) => setTitle(e.target.value)} data-testid="trip-title" className={FIELD} />
          </label>
          <DateField label="First day" value={first} max={today} start={latest} testId="trip-first" className={DATE_FIELD} onChange={setFirst} />
          <DateField label="Last day" value={last} min={first || undefined} max={today} start={first || latest} testId="trip-last" className={DATE_FIELD} onChange={setLast} onFocus={() => { if (first && !last) setLast(first); }} right />
          {!trip && present.length > 1 && (
            <label className="col-span-2 text-xs text-neutral-400">
              Vehicle
              <select value={truck} onChange={(e) => setChosen(e.target.value)} data-testid="trip-truck" className={FIELD}>
                {present.map((v) => <option key={v} value={v}>{truckName(v)}</option>)}
              </select>
            </label>
          )}
        </div>
        <p className="mt-3 text-sm text-neutral-400">{backwards ? "The last day is before the first day." : tooLong ? `A trip can cover at most ${TRIP_MAX_DAYS} days. Choose a later first day or an earlier last day.` : ready ? (trip ? "Tick what belongs to the trip. Days you add come ticked." : "Everything in these days is ticked. Untick what doesn't belong to the trip.") : recent && latest ? "Tick what belongs to the trip below, or choose the first and last day to tick everything between them." : "Choose the first and last day to see your drives and charges."}</p>
        {missing > 0 && <p className="mt-2 text-sm text-amber-300">{`${missing} ${missing === 1 ? "activity" : "activities"}`} of this trip {missing === 1 ? "is" : "are"} no longer in your history. Saving takes {missing === 1 ? "it" : "them"} out of the trip.</p>}
      </Card>
      {recent && latestQ.isSuccess && !latest ? (
        <Card><p className="text-sm text-neutral-400" data-testid="trip-no-drives">{latestQ.data.since
          ? `There are no drives to pick since ${planDate(latestQ.data.since)}, as far back as the free plan shows. Any older ones are kept, and Pro shows them.`
          : "There are no drives to pick yet. A trip is made from drives that Rivolt recorded or that you imported."}</p></Card>
      ) : recent && latestQ.isError ? (
        <div className="space-y-2">
          <ErrorBox title="Couldn't load your drives and charges" detail="Try again in a moment." />
          <button type="button" onClick={() => void latestQ.refetch()} disabled={latestQ.isFetching} className={`${BUTTON} border border-neutral-700 text-neutral-200 hover:border-neutral-500`}>Try again</button>
        </div>
      ) : !listed && !recent ? null : q.isPending ? <Spinner /> : limit ? <ProLimitNotice limit={limit} /> : q.isError ? (
        <div className="space-y-2">
          <ErrorBox title="Couldn't load your drives and charges" detail={q.error instanceof ApiError && q.error.status === 400 ? q.error.message : "What you ticked is kept."} />
          <button type="button" onClick={() => void q.refetch()} disabled={q.isFetching} className={`${BUTTON} border border-neutral-700 text-neutral-200 hover:border-neutral-500`}>Try again</button>
        </div>
      ) : days.length === 0 ? (
        <Card><p className="text-sm text-neutral-400">No drives or charges in these days.</p></Card>
      ) : days.map((d) => {
        const free = d.rows.flatMap((r) => r.activities).filter((a) => !takenBy(a, before));
        const on = free.filter(ticked).length;
        return (
          <Card key={d.date} title={free.length === 0 ? tripDayLabel(d.date) : <DayTick label={tripDayLabel(d.date)} on={on} of={free.length} onChange={(v) => set(free, v)} />}>
            <ul className="-my-2 divide-y divide-neutral-800" data-pick-day={d.date}>
              {d.rows.map((r) => <Row key={r.key} r={r} dim={!recent} unit={distanceUnit} taken={takenBy(r.activities[0], before)} on={r.activities.some(ticked)} onChange={(v) => set(r.activities, v)} />)}
            </ul>
          </Card>
        );
      })}
      <div ref={bar} className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 -mx-1 rounded-lg border border-neutral-800 bg-neutral-950 p-3 md:bottom-0">
        {save.isError && <SaveError error={save.error} />}
        <div className="flex items-center justify-between gap-x-3">
          <p role="status" className="min-w-0 text-sm tabular-nums text-neutral-300" data-testid="trip-picked">
            {q.isError ? "The list isn't loaded" : !shown || picked.length === 0 ? "Nothing ticked" : <>{pickedText(picked)}<span className="max-sm:hidden"> · </span><span className="max-sm:block">{tripDistance(drives.reduce((s, a) => s + (a.miles ?? 0), 0), distanceUnit)}</span></>}
            {shown && charges.length > 0 && drives.length === 0 && <span className="block text-xs text-amber-300">Tick at least one drive.</span>}
            {tooMany && <span className="block text-xs text-amber-300">A trip can hold at most {TRIP_MAX_ACTIVITIES} drives and charges. Untick some, or choose fewer days.</span>}
          </p>
          <span className="flex shrink-0 gap-2">
            <Link to={cancel} state={state} className={`${BUTTON} inline-flex items-center text-neutral-300 hover:text-neutral-100`}>Cancel</Link>
            <button type="submit" disabled={!shown || drives.length === 0 || tooMany || save.isPending} data-testid="trip-save" className={`${BUTTON} bg-emerald-600 font-medium text-white hover:bg-emerald-500`}>{save.isPending ? "Saving" : "Save trip"}</button>
          </span>
        </div>
      </div>
    </form>
  );
}

function SaveError({ error }: { error: Error }) {
  const limit = proLimitOf(error);
  if (limit) return <div className="mb-3"><ProLimitNotice limit={limit} /></div>;
  const status = error instanceof ApiError ? error.status : 0;
  const by = status === 409 ? ((error as ApiError).body as { trip?: OwnTripRef } | null)?.trip : undefined;
  return (
    <p role="alert" className="mb-2 text-sm text-red-400">
      {by ? <>Some of these are in another trip now: <Link to={wholeTripPath(by.trip_id)} className="underline underline-offset-2">{refName(by)}</Link>. They are left out now; check the list and save again.</>
        : status === 404 ? "This trip was deleted. Start a new one from Activity."
        : status === 400 ? `Not saved: ${error.message.trim()}.` : "The trip wasn't saved. Try again in a moment."}
    </p>
  );
}

function DayTick({ label, on, of, onChange }: { label: string; on: number; of: number; onChange: (v: boolean) => void }) {
  const box = useRef<HTMLInputElement>(null);
  const some = on > 0 && on < of;
  useEffect(() => { if (box.current) box.current.indeterminate = some; }, [some]);
  return (
    <label className="-my-3 flex min-h-11 cursor-pointer items-center gap-3">
      <input ref={box} type="checkbox" checked={on === of} onChange={() => onChange(on < of)} aria-label={`Everything on ${label}`} className="h-5 w-5 shrink-0 accent-emerald-600" />
      {label}
    </label>
  );
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone: zone() });

function Row({ r, dim, unit, taken, on, onChange }: { r: PickRow; dim: boolean; unit: DistanceUnit; taken: OwnTripRef | null; on: boolean; onChange: (v: boolean) => void }) {
  const a = r.activities[0];
  const bright = on || (!dim && !taken); // where nothing is ticked yet, a row must not look out of use
  const length = minutesText(durationSeconds(a.started_at, a.ended_at) / 60);
  const amount = a.kind === "drive" ? tripDistance(a.miles ?? 0, unit) : a.failed || !a.kwh_added ? "" : `${Math.round(a.kwh_added)} kWh`;
  return (
    <li className="py-1 text-sm">
      <label className={`flex min-h-11 items-center gap-3 py-1 ${taken ? "" : "cursor-pointer"}`}>
        <input type="checkbox" checked={on} disabled={!!taken} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0 accent-emerald-600 disabled:opacity-40" />
        <span className={`min-w-0 flex-1 ${bright ? "text-neutral-200" : "text-neutral-500"}`}>{rowLabel(r)}<span className={`block text-xs ${bright ? "text-neutral-400" : ""}`}>{clock(a.started_at)}{!a.failed && `, ${length}`}</span></span>
        <span className={`shrink-0 whitespace-nowrap tabular-nums ${bright ? "text-neutral-200" : "text-neutral-500"}`}>{amount}</span>
      </label>
      {taken && <p className="mb-1 ml-8 text-xs text-neutral-500">In {taken.started_at ? "your trip " : ""}<Link to={wholeTripPath(taken.trip_id)} className="underline underline-offset-2">{refName(taken)}</Link></p>}
    </li>
  );
}
