import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { backend, type SendTripBody } from "../lib/api";
import { inDemo } from "../lib/demo";
import { MAX_SEND_STOPS, newSendID, outcomeOfError, outcomeWords, sendAPI, sendTripBody, type TripToSend } from "./sendTrip";

const TONE = { ok: "text-emerald-300", bad: "text-red-400", unsure: "text-amber-300" };

// SendToTruck sends the trip on screen to the truck's navigation: once per press of Send, after a look at what goes. It shows nothing unless the
// account has the feature and is an owner or a driver of the truck, and is off while a plan is being worked out (planning). With planAgain the plan was made
// for no truck in particular (forThisTruck): a sentence stands where the button would be. Give it a key that changes with the trip, so an answer never stands under another one.
export function SendToTruck({ vehicleID, vehicleName, trip, planning = false, planAgain = false }: { vehicleID: string; vehicleName: string; trip: TripToSend | null; planning?: boolean; planAgain?: boolean }) {
  const [asking, setAsking] = useState(false);
  const [withCharging, setWithCharging] = useState(true);
  // A send had no clear answer: said again before each next one, until one is known to have gone through.
  const [unsure, setUnsure] = useState(false);
  // Set in the press itself: two quick presses are both handled before the button is drawn disabled.
  const sending = useRef(false);
  const on = useQuery({ queryKey: ["service", "enabled"], queryFn: () => backend.serviceEnabled(), staleTime: 5 * 60_000, retry: 0, enabled: !inDemo() });
  const may = useQuery({
    queryKey: ["sendToTruck", vehicleID],
    queryFn: () => sendAPI.canSendTrip(vehicleID),
    staleTime: 5 * 60_000,
    retry: 0,
    enabled: !inDemo() && !!vehicleID && !!trip && on.data?.sendToTruck === true,
  });
  const send = useMutation({
    mutationFn: (body: SendTripBody) => sendAPI.sendTrip(vehicleID, body).catch(outcomeOfError),
    retry: false,
    networkMode: "always", // offline: fail now, not a send of its own once the connection is back
    onSuccess: (o) => {
      if (o.result === "unknown" || o.result === "sent") setUnsure(o.result === "unknown");
    },
    onSettled: () => {
      sending.current = false;
    },
  });
  if (inDemo() || !trip || on.data?.sendToTruck !== true || may.data !== true) return null;
  if (planAgain) return <p data-send-to-truck className="mt-2 text-xs text-neutral-400">Your trucks couldn&apos;t be loaded when this was planned. Plan again to send it to your truck.</p>;

  const press = () => {
    if (sending.current || planning) return;
    sending.current = true;
    setAsking(false);
    send.mutate(sendTripBody(trip, withCharging, newSendID()));
  };
  const between = trip.stops.slice(1, -1).filter((s) => withCharging || !s.planned);
  const tooMany = between.length + 2 > MAX_SEND_STOPS;
  const planned = trip.stops.some((s) => s.planned);
  const said = send.data ? outcomeWords(send.data) : null;
  return (
    <div data-send-to-truck className="mt-2 rounded-lg border border-neutral-800 bg-neutral-950/40 px-3 py-2 text-sm">
      {asking ? (
        <div role="group" aria-label="Send to truck" className="space-y-2">
          <div className="font-medium text-neutral-100">Send this trip to {vehicleName}?</div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-neutral-300">
            <dt className="text-neutral-500">From</dt>
            <dd>{trip.stops[0].name}</dd>
            <dt className="text-neutral-500">Stops</dt>
            <dd>{between.length ? `${between.length}: ${between.map((s) => s.name).join(", ")}` : "None"}</dd>
            <dt className="text-neutral-500">To</dt>
            <dd>{trip.stops[trip.stops.length - 1].name}</dd>
          </dl>
          {planned && (
            <label className="flex items-center gap-2 text-neutral-300">
              <input type="checkbox" checked={withCharging} onChange={(e) => setWithCharging(e.target.checked)} />
              Include Rivolt&apos;s charging stops
            </label>
          )}
          <p className="text-xs text-neutral-400">
            {planned && withCharging && "Rivolt's charging stops go along as charging stops. "}
            The truck may add or change charging stops. If it is already on a route, this trip may replace it.
          </p>
          {unsure && <p className="text-xs text-amber-300">An earlier send got no clear answer. Check the truck&apos;s screen first.</p>}
          {tooMany && <p className="text-xs text-amber-300">A trip can have at most {MAX_SEND_STOPS} places, start and end included.</p>}
          <div className="flex items-center gap-3">
            <button type="button" onClick={press} disabled={tooMany || planning} className="disabled:opacity-50 rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800">
              Send
            </button>
            <button type="button" onClick={() => setAsking(false)} className="text-xs text-neutral-400 hover:text-neutral-200">
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={send.isPending || planning}
          onClick={() => {
            send.reset();
            setAsking(true);
          }}
          className="rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-100 hover:border-neutral-500 disabled:opacity-50"
        >
          {send.isPending ? "Sending…" : "Send to truck"}
        </button>
      )}
      {said && !asking && (
        <p role="status" className={`mt-2 text-xs ${TONE[said.tone]}`}>
          {said.text}
        </p>
      )}
    </div>
  );
}
