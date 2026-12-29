import { EDIT_EVENT, type EditEventDetail } from "./routeBar";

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

// onHandsOn calls back when a person touches anything at all: a press, a key, the wheel, a field of the form that gets the focus, or the form opened in
// any way. For what must not go on under a finger; a release, a click or a key held since before is the end of what came earlier.
export function onHandsOn(back: () => void): () => void {
  const key = (e: KeyboardEvent) => { if (!e.repeat) back(); };
  const focus = (e: FocusEvent) => { if (e.target instanceof Element && e.target.closest("[data-plan-bar]")) back(); };
  const edit = (e: Event) => { if ((e as CustomEvent<EditEventDetail>).detail?.open) back(); };
  const passive = { passive: true, capture: true } as const;
  window.addEventListener("pointerdown", back, passive);
  window.addEventListener("touchstart", back, passive);
  window.addEventListener("wheel", back, passive);
  window.addEventListener("keydown", key, passive);
  window.addEventListener("focusin", focus, passive);
  window.addEventListener(EDIT_EVENT, edit);
  return () => {
    window.removeEventListener("pointerdown", back, passive);
    window.removeEventListener("touchstart", back, passive);
    window.removeEventListener("wheel", back, passive);
    window.removeEventListener("keydown", key, passive);
    window.removeEventListener("focusin", focus, passive);
    window.removeEventListener(EDIT_EVENT, edit);
  };
}
