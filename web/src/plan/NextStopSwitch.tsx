// NextStopSwitch: "Enough to drive on" for one saved trip. Off unless turned on here; hidden where the plan has no
// charge stop, and on a server without it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { backend } from "../lib/api";
import { pushSupported } from "../lib/push";

export function NextStopSwitch({ tripId }: { tripId: string }) {
  const qc = useQueryClient();
  const key = ["trips", "next-stop", tripId];
  const q = useQuery({ queryKey: key, queryFn: () => backend.nextStopSwitch(tripId), retry: 0 });
  const set = useMutation({ mutationFn: (on: boolean) => backend.setNextStopSwitch(tripId, on), onSuccess: (v) => qc.setQueryData(key, v) });
  // False until this browser is seen to be subscribed, so an unknown state still says notifications are needed.
  const [notifying, setNotifying] = useState(false);
  useEffect(() => {
    if (!pushSupported() || Notification.permission !== "granted") return;
    void navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((s) => setNotifying(!!s))
      .catch(() => undefined);
  }, []);
  if (!q.data || q.data.stops === 0) return null;
  return (
    <label data-next-stop className="mt-2 flex items-start gap-2 border-t border-neutral-800 pt-2 text-sm">
      <input type="checkbox" checked={q.data.on} disabled={set.isPending} onChange={(e) => set.mutate(e.target.checked)} className="mt-0.5 h-4 w-4 accent-emerald-600" />
      <span>
        <span className="block text-neutral-300">Tell me when I can drive on</span>
        <span className="block text-xs text-neutral-500">A notification at a charge stop of this trip, once the battery has what the plan needs.{notifying ? "" : " Needs notifications on."}</span>
        {set.isError && <span role="alert" className="block text-xs text-rose-400">Couldn't save that. Try again.</span>}
      </span>
    </label>
  );
}
