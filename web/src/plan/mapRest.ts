// restScroll is where the page rests once a plan is shown: the map (or, folded on a phone, the summary line above it) right under the top bar.
// The page scrolls there, and the map frames its route for there, wherever the page is scrolled at that moment. null without a plan on the page.
export function restScroll(folds: boolean): number | null {
  const el = document.querySelector("[data-plan-area='map']:not([data-empty]), [data-plan-wide]");
  if (!el) return null;
  const bar = document.querySelector("header.sticky")?.getBoundingClientRect().height ?? 48;
  // plan_v2 on a phone: the folded summary line and its Edit button come first, so the page rests with them under the top bar and the map
  // right below, not the other way round (#2536: Edit sat under the top bar).
  const fold = folds && window.innerWidth < 1024 ? document.querySelector("[data-plan-bar][data-collapsed='true']") : null;
  return Math.max(0, Math.round((fold ?? el).getBoundingClientRect().top + window.scrollY - bar - 8));
}
