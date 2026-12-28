import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { VehiclePicker } from "../components/VehiclePicker";
import { LockedVehicleNotice } from "../components/LockedVehicle";
import { Card, ErrorBox, PageHeader, Spinner, Toggle } from "../components/ui";
import { ApiError, backend } from "../lib/api";
import { displayTimeZone } from "../lib/format";
import { MI_PER_KM, usePreferences } from "../lib/preferences";
import { useSelectedVehicle } from "../lib/selectedVehicle";
import { softwareInfo } from "../lib/truckHealth";
import { imageBlob, paintImage, serviceImages, type ServiceImage } from "../lib/serviceImages";
import { dayText, hintOf, NOT_A_DIAGNOSIS, placeText, reportText, stopLines, workedText, zoneText, type ProblemStop, type ReportTruck } from "../lib/serviceReport";

const btn = "rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:border-neutral-500 disabled:opacity-50";

// Which stops the owner turned on or off, kept on this device; anything not in it follows the server's suggestion.
type Picks = Record<string, boolean>;
const picksKey = (vehicleID: string) => `rivolt.serviceReport.${vehicleID}`;
function loadPicks(vehicleID: string): Picks {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(picksKey(vehicleID)) ?? "{}");
    return v && typeof v === "object" ? (v as Picks) : {};
  } catch {
    return {};
  }
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  // Revoking at once can cancel the download in Safari and Firefox.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Truck > Service report: the charging problems in the stored history, which of them go in, and the report as text and pictures. The owner sends
// it themselves in Rivian's app; nothing here talks to Rivian.
export default function ServiceReportPage() {
  const enabled = useQuery({ queryKey: ["service", "enabled"], queryFn: () => backend.serviceEnabled(), staleTime: 5 * 60_000, retry: 1 });
  const vehicles = useQuery({ queryKey: ["rivian", "vehicles"], queryFn: () => backend.vehicles(), staleTime: 5 * 60_000, retry: 1 });
  const { selectedID, select } = useSelectedVehicle(vehicles.data);
  const vehicle = vehicles.data?.find((v) => v.id === selectedID);
  const on = enabled.data?.prep === true;

  const header = (
    <>
      <Link to="/truck" className="text-sm text-neutral-400 hover:text-neutral-200">
        ← Truck
      </Link>
      <PageHeader
        title="Service report"
        subtitle="Your charging problems, ready for a service advisor"
        wrap
        actions={on ? <VehiclePicker vehicles={vehicles.data ?? []} selectedID={selectedID} onChange={select} /> : undefined}
      />
    </>
  );
  let body;
  if (enabled.isLoading || (on && vehicles.isLoading)) body = <Spinner />;
  else if (enabled.isError || vehicles.isError) body = <ErrorBox title="Couldn't load this page" detail="Try again in a moment." />;
  else if (!on) body = <p className="text-sm text-neutral-400">This page isn't available on your account.</p>;
  else if (!selectedID) body = <p className="text-sm text-neutral-400">Connect your Rivian to see its charging history here.</p>;
  else if (vehicle?.pro_locked) body = <LockedVehicleNotice name={vehicle.name || undefined} />;
  else body = <Report key={selectedID} vehicleID={selectedID} />;
  return (
    <div className="space-y-4" data-service-report>
      {header}
      {body}
    </div>
  );
}

function Report({ vehicleID }: { vehicleID: string }) {
  const tz = displayTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const { distanceUnit } = usePreferences();
  const q = useQuery({
    queryKey: ["service", "problems", vehicleID, tz],
    queryFn: () => backend.chargeProblems(vehicleID, tz),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  // The same query as the Truck page: the stored state, for the software version and the odometer.
  const state = useQuery({ queryKey: ["rivian", "state", vehicleID], queryFn: () => backend.vehicleState(vehicleID), staleTime: 60_000, retry: 0 });
  const [picks, setPicks] = useState<Picks>(() => loadPicks(vehicleID));
  const pick = (id: string, v: boolean) => {
    const next = { ...picks, [id]: v };
    setPicks(next);
    try {
      localStorage.setItem(picksKey(vehicleID), JSON.stringify(next));
    } catch {
      /* private window: the choice lasts until the page closes */
    }
  };

  const stops = useMemo(() => q.data?.stops ?? [], [q.data]);
  const picked = useMemo(() => stops.filter((s) => picks[s.id] ?? s.suggested), [stops, picks]);
  const km = state.data?.odometer_km ?? 0;
  const software = state.data ? (softwareInfo(state.data)?.current ?? null) : null;
  const truck: ReportTruck = useMemo(
    () => ({
      software,
      odometer: km > 0 ? `${Math.round(distanceUnit === "km" ? km : km * MI_PER_KM).toLocaleString("en-US")} ${distanceUnit}` : null,
    }),
    [software, km, distanceUnit],
  );

  if (q.isLoading) return <Spinner />;
  if (q.isError || !q.data) {
    const busy = q.error instanceof ApiError && q.error.status === 429;
    return <ErrorBox title="Couldn't read your charging history" detail={busy ? "Too many tries. Wait a minute, then reload." : "Try again in a moment."} />;
  }
  const since = dayText(q.data.from, tz);
  const { power_checked: checked, fast_sessions: fast } = q.data;
  const unchecked = checked < fast ? ` Power drops could be checked in ${checked} of ${fast} fast charges.` : "";
  if (stops.length === 0) {
    return (
      <Card title="No charging problems found">
        <p className="text-sm text-neutral-300">Rivolt found none in the charges recorded since {since}.</p>
        <p className="mt-2 text-xs text-neutral-400">A single plug-in that added nothing, with no error, isn't listed.{unchecked}</p>
      </Card>
    );
  }
  const hint = hintOf(picked).text;
  return (
    <>
      <Card title="What the history shows">
        <p data-service-hint className="text-sm text-neutral-100">
          {hint || "Turn on at least one stop to see a pattern."}
        </p>
        <p className="mt-2 text-xs text-neutral-400">{NOT_A_DIAGNOSIS}</p>
      </Card>

      <Card title={`${picked.length} of ${stops.length} ${stops.length === 1 ? "stop" : "stops"} in the report`}>
        <p className="mb-3 text-xs text-neutral-400">
          Since {since}. Times are local to each place. Turn off any stop you don't want to send.
          {unchecked}
        </p>
        <ul className="divide-y divide-neutral-800">
          {stops.map((s) => (
            <StopRow key={s.id} stop={s} on={picks[s.id] ?? s.suggested} onChange={(v) => pick(s.id, v)} />
          ))}
        </ul>
      </Card>

      {picked.length > 0 && <Output picked={picked} truck={truck} />}
    </>
  );
}

function StopRow({ stop, on, onChange }: { stop: ProblemStop; on: boolean; onChange: (v: boolean) => void }) {
  const id = `stop-${stop.id}`;
  return (
    <li data-service-stop={stop.id} data-on={on} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <div className={`min-w-0 flex-1 ${on ? "" : "opacity-60"}`}>
        <label htmlFor={id} className="block text-sm font-medium text-neutral-100">
          {placeText(stop)}
          <span className="block text-xs font-normal text-neutral-400">
            {dayText(stop.started_at, stop.tz)} ({zoneText(stop.started_at, stop.tz)})
          </span>
        </label>
        <ul className="mt-1.5 space-y-1 text-sm text-neutral-300">
          {stopLines(stop).map((l) => (
            <li key={l}>{l}</li>
          ))}
          <li className="text-neutral-400">{workedText(stop)}</li>
        </ul>
      </div>
      <Toggle id={id} checked={on} onChange={onChange} />
    </li>
  );
}

function Output({ picked, truck }: { picked: ProblemStop[]; truck: ReportTruck }) {
  const text = useMemo(() => reportText(picked, truck), [picked, truck]);
  const images = useMemo(() => serviceImages(picked), [picked]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await fn() });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setMsg({ ok: false, text: e instanceof Error ? e.message : "That didn't work." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Your report">
      <p className="text-sm text-neutral-300">
        In the Rivian app, start a service request, paste the description and add the pictures. You send it yourself: Rivolt sends nothing to Rivian.
      </p>
      <label htmlFor="service-text" className="mt-4 block text-sm font-medium text-neutral-100">
        Description
      </label>
      <textarea
        id="service-text"
        readOnly
        value={text}
        rows={12}
        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 p-3 text-sm text-neutral-200"
      />
      <h3 className="mt-4 text-sm font-medium text-neutral-100">Pictures</h3>
      <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {images.map((i) => (
          <Picture key={i.name} image={i} />
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          className={btn}
          disabled={busy}
          onClick={() =>
            run(async () => {
              if (!navigator.clipboard) throw new Error("This browser can't copy. Select the text and copy it.");
              await navigator.clipboard.writeText(text);
              return "Description copied.";
            })
          }
        >
          Copy description
        </button>
        <button
          type="button"
          className={btn}
          disabled={busy}
          onClick={() =>
            run(async () => {
              const files = await Promise.all(images.map(async (i) => new File([await imageBlob(i)], i.name, { type: "image/jpeg" })));
              // On a phone the share sheet can put them in Photos, where Rivian's app picks them from.
              if (window.matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files })) {
                await navigator.share({ files });
                return "Pictures shared.";
              }
              files.forEach((f) => save(f, f.name));
              return `Saved ${files.length === 1 ? "1 picture" : `${files.length} pictures`}.`;
            })
          }
        >
          Save pictures
        </button>
      </div>
      <p role={msg && !msg.ok ? "alert" : "status"} className={`mt-2 text-xs empty:mt-0 ${msg?.ok ? "text-emerald-300" : "text-rose-300"}`}>
        {msg?.text}
      </p>
    </Card>
  );
}

function Picture({ image }: { image: ServiceImage }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (ref.current) paintImage(ref.current, image);
  }, [image]);
  return <canvas ref={ref} role="img" aria-label={image.alt} className="aspect-[4/3] w-full rounded-lg border border-neutral-800" />;
}
