const SCROLL_KEYS = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "];

// onPersonScrolls calls back when a person moves the page, or types in a field: a touch that moves, the wheel, a scroll key, a press on the scrollbar.
// It goes by what the person does, not by how the page moves: the browser moves the page by itself too. A tap or a click is no scroll.
export function onPersonScrolls(back: () => void): () => void {
  let y: number | null = null;
  const start = (e: TouchEvent) => { y = e.touches[0]?.clientY ?? null; };
  const move = (e: TouchEvent) => {
    if (y !== null && Math.abs((e.touches[0]?.clientY ?? y) - y) > 10) back();
  };
  const key = (e: KeyboardEvent) => {
    const at = e.target instanceof Element ? e.target : null;
    // Enter in a field may be what asked for the plan, and repeats while it is held.
    if (at?.closest("input, textarea, select, [contenteditable]")) return e.key === "Enter" ? undefined : back();
    if (SCROLL_KEYS.includes(e.key) && !(e.key === " " && at?.closest("button, a, summary"))) back();
  };
  const press = (e: MouseEvent) => {
    if (e.clientX >= document.documentElement.clientWidth) back();
  };
  const passive = { passive: true, capture: true } as const;
  window.addEventListener("touchstart", start, passive);
  window.addEventListener("touchmove", move, passive);
  window.addEventListener("wheel", back, passive);
  window.addEventListener("keydown", key, passive);
  window.addEventListener("mousedown", press, passive);
  return () => {
    window.removeEventListener("touchstart", start, passive);
    window.removeEventListener("touchmove", move, passive);
    window.removeEventListener("wheel", back, passive);
    window.removeEventListener("keydown", key, passive);
    window.removeEventListener("mousedown", press, passive);
  };
}
