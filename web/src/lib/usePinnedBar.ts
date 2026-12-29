import { useEffect, useRef } from "react";

// A bar pinned to the bottom with position: sticky. After the iPhone's keyboard closes, Safari draws the bar in its place again but still looks
// for it where it was above the keyboard, so a touch on its button reaches the row behind it, until the bar is laid out again. Moving it by one
// pixel for two frames does that. The bottom menu is position: fixed and doesn't have the fault.
export function usePinnedBar<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const seen = window.visualViewport;
    if (!seen) return;
    let height = seen.height, frame = 0;
    const onResize = () => {
      const grew = seen.height - height, bar = ref.current;
      height = seen.height;
      if (grew < 100 || !bar) return; // the keyboard closed; not Safari's own bars
      cancelAnimationFrame(frame);
      bar.style.bottom = "";
      bar.style.bottom = `calc(${getComputedStyle(bar).bottom} + 1px)`;
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { bar.style.bottom = ""; }); });
    };
    seen.addEventListener("resize", onResize);
    return () => { seen.removeEventListener("resize", onResize); cancelAnimationFrame(frame); };
  }, []);
  return ref;
}
