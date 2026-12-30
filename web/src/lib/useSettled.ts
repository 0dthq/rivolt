import { useEffect, useLayoutEffect, useState } from "react";
import { useIsFetching, useQueryClient, type Query } from "@tanstack/react-query";

// A read the page has asked for and has no answer to yet. A background refresh of something already shown does not count, and a read
// that has failed once counts as answered: its retries would hold the page for seconds.
const unanswered = { predicate: (q: Query) => q.state.status === "pending" && q.state.fetchFailureCount === 0 };

// True once every read on the way has answered, and from then on: what sits under content that is still growing is shown only then, so it
// is never seen to move. A slow or hanging read holds it for no longer than `capMs`: a little movement then is better than a page that
// looks as if it ended there. The check runs after the children's effects, so a read that starts on another's answer is already counted.
// Until then the root carries data-settling, which hides the footer and every [data-settle] element in its place (index.css).
export function useSettled(capMs = 4000): boolean {
  const client = useQueryClient();
  useIsFetching(unanswered); // re-render when the count changes
  const [settled, setSettled] = useState(false);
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
    const t = window.setTimeout(() => setSettled(true), capMs);
    return () => window.clearTimeout(t);
  }, [capMs]);
  return settled;
}
