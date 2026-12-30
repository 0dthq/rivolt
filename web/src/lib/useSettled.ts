import { useEffect, useLayoutEffect, useState } from "react";
import { useIsFetching, useQueryClient, type Query, type QueryCacheNotifyEvent, type QueryClient } from "@tanstack/react-query";

// A read the page has asked for and has no answer to yet. A background refresh of something already shown does not count, and a read
// that has failed once counts as answered: its retries would hold the page for seconds. A read marked holdsPage retries once, soon,
// and is waited for until that answers: what it draws is above what is waiting to be shown.
const unanswered = { predicate: (q: Query) => q.state.status === "pending" && (q.state.fetchFailureCount === 0 || q.meta?.holdsPage === true) };

// While reads keep coming back the page is loading and is waited for; this long with none, or this long in all, and it is not.
export const SETTLE_QUIET_MS = 4000;
export const SETTLE_MAX_MS = 10_000;

// A read's first answer, or its first failure (a background refresh of something already shown does not count).
function firstAnswer(e: QueryCacheNotifyEvent): boolean {
  if (e.type !== "updated") return false;
  const { state } = e.query;
  if (e.action.type === "success") return state.dataUpdateCount === 1;
  if (e.action.type === "failed") return state.fetchFailureCount === 1 && state.status === "pending";
  return e.action.type === "error" && state.errorUpdateCount === 1;
}

// The clients whose page has settled once: coming back to it with the truck's state still in memory, nothing is hidden again.
const settledBefore = new WeakSet<QueryClient>();
const stateInMemory = (client: QueryClient) => client.getQueriesData({ queryKey: ["rivian", "state"] }).some(([, data]) => data !== undefined);

// True once every read on the way has answered, and from then on: what sits under content that is still growing is shown only then, so it
// is never seen to move. A hanging read holds it until nothing has answered for `quietMs`, and never past `maxMs`: a little movement then is better
// than a page that looks as if it ended there. The check runs after the children's effects, so a read that starts on another's answer is already counted.
// Until then the root carries data-settling, which hides the footer and every [data-settle] element in its place (index.css).
export function useSettled(quietMs = SETTLE_QUIET_MS, maxMs = SETTLE_MAX_MS): boolean {
  const client = useQueryClient();
  useIsFetching(unanswered); // re-render when the count changes
  const [settled, setSettled] = useState(() => settledBefore.has(client) && stateInMemory(client));
  useEffect(() => {
    if (settled) settledBefore.add(client);
  }, [settled, client]);
  useLayoutEffect(() => {
    if (settled) return;
    const root = document.documentElement;
    root.setAttribute("data-settling", "");
    return () => root.removeAttribute("data-settling");
  }, [settled]);
  useEffect(() => {
    if (!settled && client.isFetching(unanswered) === 0) setSettled(true);
  });
  useEffect(() => {
    const done = () => setSettled(true);
    let quiet = window.setTimeout(done, quietMs);
    const end = window.setTimeout(done, maxMs);
    const off = client.getQueryCache().subscribe((e) => {
      if (!firstAnswer(e)) return;
      window.clearTimeout(quiet);
      quiet = window.setTimeout(done, quietMs);
    });
    return () => {
      off();
      window.clearTimeout(quiet);
      window.clearTimeout(end);
    };
  }, [client, quietMs, maxMs]);
  return settled;
}
