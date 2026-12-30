import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { inDemo } from "../lib/demo";

// KeptRoom: a place above Money's receipts for a card that answers late. The receipts carry buttons, so once they are on screen nothing is
// inserted above them: a card that is ready by then shows as usual; a later one fills the room it took on the last visit, growing past it only
// while the person has not scrolled or touched anything; with no room remembered it stays out until the next visit. From 1024 px the grid puts
// these cards under the receipts, and the demo's receipts carry no buttons: neither needs any of this.
const INPUT = ["scroll", "wheel", "touchstart", "pointerdown", "keydown"];
const key = (id: string) => `rivolt.moneyRoom.${id}`;

function readRoom(id: string): number {
  try {
    const h = Number(window.localStorage.getItem(key(id)));
    return h > 0 && h < 2000 ? h : 0;
  } catch {
    return 0;
  }
}

type Mode = "free" | "held" | "out";

export function KeptRoom({ id, ready, drawn = true, area, children }: { id: string; ready: boolean; drawn?: boolean; area?: string; children: ReactNode }) {
  const [room] = useState(() => readRoom(id));
  const [mode, setMode] = useState<Mode | null>(null);
  const [touched, setTouched] = useState(false);
  const inner = useRef<HTMLDivElement>(null);
  if (drawn && mode === null) {
    const exempt = inDemo() || window.matchMedia?.("(min-width: 1024px)").matches;
    setMode(ready || exempt ? "free" : room ? "held" : "out");
    setTouched(window.scrollY > 0);
  }

  useEffect(() => {
    if (ready || mode !== "held") return;
    const touch = () => setTouched(true);
    for (const e of INPUT) window.addEventListener(e, touch, { capture: true, passive: true });
    return () => {
      for (const e of INPUT) window.removeEventListener(e, touch, { capture: true });
    };
  }, [ready, mode]);

  useLayoutEffect(() => {
    if (!ready || !inner.current) return;
    try {
      window.localStorage.setItem(key(id), String(inner.current.getBoundingClientRect().height));
    } catch {
      /* blocked storage: no room is kept next time */
    }
  });

  // The person's own action inside the card (another month, "Not now") may move what is below it.
  const release = () => mode === "held" && setMode("free");
  // Exactly the kept room while the answer is out, and after it for someone who has touched the page; otherwise the card may grow past it.
  const style = mode !== "held" ? undefined : !ready || touched ? { height: room, overflow: "hidden" } : { minHeight: room };
  return (
    <div
      data-ui-area={area}
      className={mode === "out" ? "invisible !m-0 h-0 overflow-hidden" : mode === "held" ? undefined : "[&:has(>div:empty)]:hidden"}
      style={style}
      onClickCapture={release}
    >
      <div ref={inner}>{children}</div>
    </div>
  );
}
