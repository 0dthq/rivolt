import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { backend, type SendTripBody } from "../lib/api";
import { inDemo } from "../lib/demo";
import { outcomeOfError, outcomeWords } from "./sendTrip";

const TONE = { ok: "text-emerald-300", bad: "text-red-400", unsure: "text-amber-300" };

// SendToTruck sends the trip on screen to the truck's navigation: once per press of Send, after a look at what goes. It shows nothing unless the
// account has the feature and is an owner or a driver of the truck. Give it a key that changes with the trip, so an answer never stands under another one.
export function SendToTruck({ vehicleID, vehicleName, trip }: { vehicleID: string; vehicleName: string; trip: Omit<SendTripBody, "send_id"> | null }) {
  const [asking, setAsking] = useState(false);
  // Set in the press itself: two quick presses are both handled before the button is drawn disabled.
  const sending = useRef(false);
  const on = useQuery({ queryKey: ["service", "enabled"], queryFn: () => backend.serviceEnabled(), staleTime: 5 * 60_000, retry: 0, enabled: !inDemo() });
  const may = useQuery({
    queryKey: ["sendToTruck", vehicleID],
    queryFn: () => backend.canSendTrip(vehicleID),
    staleTime: 5 * 60_000,
    retry: 0,
    enabled: !inDemo() && !!vehicleID && !!trip && on.data?.sendToTruck === true,
  });
  const send = useMutation({
    mutationFn: (body: SendTripBody) => backend.sendTrip(vehicleID, body).catch(outcomeOfError),
    retry: false,
    networkMode: "always", // offline: fail now, not a send of its own once the connection is back
    onSettled: () => {
      sending.current = false;
    },
  });
  if (inDemo() || !trip || on.data?.sendToTruck !== true || may.data !== true) return null;

  const press = () => {
    if (sending.current) return;
    sending.current = true;
    setAsking(false);
    send.mutate({ ...trip, send_id: crypto.randomUUID() });
  };
  const between = trip.stops.slice(1, -1);
  const chargers = between.filter((s) => s.place_id).length;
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
            <dd>{between.length ? `${between.length}${chargers ? ` (${chargers} to charge)` : ""}: ${between.map((s) => s.name).join(", ")}` : "None"}</dd>
            <dt className="text-neutral-500">To</dt>
            <dd>{trip.stops[trip.stops.length - 1].name}</dd>
          </dl>
          <p className="text-xs text-neutral-400">
            Charging stops are sent as places to stop, without how long to charge. The truck may change them or add its own. If the truck is already on a route, this trip may replace it.
          </p>
          <div className="flex items-center gap-3">
            <button type="button" onClick={press} className="rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800">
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
          disabled={send.isPending}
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
