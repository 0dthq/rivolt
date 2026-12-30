import { useEffect, useLayoutEffect, useState } from "react";
import { useIsFetching, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";

// A read the page has asked for and has no answer to yet. A background refresh of something already shown does not count, and a read
// that has failed once counts as answered: its retries would hold the page for seconds. A read marked holdsPage retries once, soon,
// and is waited for until that answers: what it draws is above what is waiting to be shown.
export const unanswered = { predicate: (q: Query) => q.state.status === "pending" && (q.state.fetchFailureCount === 0 || q.meta?.holdsPage === true) };

// The longest the page is waited for, from when it is first shown. On a slow connection the reads go on for longer than this; one
// jump as they arrive is better than a page that looks as if it ended there.
export const SETTLE_MAX_MS = 4_000;

// The clients whose page has settled once: coming back to it with the truck's state still in memory, nothing is hidden again.
const settledBefore = new WeakSet<QueryClient>();
const stateInMemory = (client: QueryClient) => client.getQueriesData({ queryKey: ["rivian", "state"] }).some(([, data]) => data !== undefined);

// True once a graph's room has been on screen with the page shown, and for as long as `key` stays (null: this card has no such room).
// The room is then kept whatever the reads answer afterwards, so nothing under it moves.
export function useKeptRoom(room: boolean, key: string | null): boolean {
  const [kept, setKept] = useState<string | null>(null);
  useEffect(() => {
    if (key !== null && room && !document.documentElement.hasAttribute("data-settling")) setKept(key);
    else if (kept !== null && kept !== key) setKept(null);
  });
  return key !== null && kept === key;
}

// True once every read on the way has answered, or after `maxMs`, and from then on: what sits under content that is still growing is
// shown only then, so it is not seen to move. The check runs after the children's effects, so a read that starts on another's answer
// is already counted. Until then the root carries data-settling, which hides the footer and every [data-settle] element in its place
// (index.css).
export function useSettled(maxMs = SETTLE_MAX_MS): boolean {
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
    const end = window.setTimeout(() => setSettled(true), maxMs);
    return () => window.clearTimeout(end);
  }, [maxMs]);
  return settled;
}
