import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { inDemo } from "../lib/demo";

// KeptRoom: a place above Money's receipts for a card that answers late. The receipts carry buttons, so once they are on screen nothing is
// inserted above them: a card that is there when the list is drawn keeps its height; a later one fills exactly the room it took on the last
// visit; with no room, or nothing drawn, it stays out until the next visit. The box grows past its room only while the person has not scrolled
// or touched anything, and their own tap on a control inside it lets it take its natural height again. From 1024 px the grid puts these cards
// under the receipts, and the demo's receipts carry no buttons: neither needs any of this.
const INPUT = ["scroll", "wheel", "touchstart", "pointerdown", "keydown"];
const WIDE = "(min-width: 1024px)";
// Per width: a phone turned on its side draws other heights.
const key = (id: string) => `rivolt.moneyRoom.${id}.${window.innerWidth}`;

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
  const [width] = useState(() => window.innerWidth);
  const [room, setRoom] = useState(() => readRoom(id));
  const [mode, setMode] = useState<Mode | null>(null);
  const [answered, setAnswered] = useState(false);
  const [measure, setMeasure] = useState(false);
  // The height the box is pinned at once the person has scrolled or touched the page.
  const [pin, setPin] = useState<number | null>(null);
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  if (drawn && mode === null) {
    const exempt = inDemo() || window.matchMedia?.(WIDE).matches;
    setMode(exempt ? "free" : ready || room ? "held" : "out");
    setMeasure(ready && !exempt);
    setPin(!ready && room && window.scrollY > 0 ? room : null);
  }
  if (ready && mode !== null && !answered) setAnswered(true);

  // A card drawn with the list: its height now is its room.
  useLayoutEffect(() => {
    if (!measure || !inner.current) return;
    const h = inner.current.getBoundingClientRect().height;
    setMeasure(false);
    if (!h) return setMode("out");
    setRoom(h);
    if (window.scrollY > 0) setPin(h);
  }, [measure]);

  useEffect(() => {
    if (mode !== "held" || pin !== null || measure) return;
    const touch = () => setPin(outer.current?.getBoundingClientRect().height ?? room);
    for (const e of INPUT) window.addEventListener(e, touch, { capture: true, passive: true });
    return () => {
      for (const e of INPUT) window.removeEventListener(e, touch, { capture: true });
    };
  }, [mode, pin, measure, room]);

  // Turning the device lays the whole page out again.
  useEffect(() => {
    const turned = () => {
      if (window.innerWidth !== width) setMode((m) => (m === "held" || window.matchMedia?.(WIDE).matches ? "free" : m));
    };
    window.addEventListener("resize", turned);
    return () => window.removeEventListener("resize", turned);
  }, [width]);

  useLayoutEffect(() => {
    if (!ready || !inner.current) return;
    try {
      window.localStorage.setItem(key(id), String(inner.current.getBoundingClientRect().height));
    } catch {
      /* blocked storage: no room is kept next time */
    }
  });

  const style = mode !== "held" || measure ? undefined : pin !== null ? { height: pin, overflow: "hidden" } : !answered ? { height: room, overflow: "hidden" } : { minHeight: room };
  return (
    <div
      ref={outer}
      data-ui-area={area}
      className={mode === "out" ? "invisible !m-0 h-0 overflow-hidden" : mode === "held" ? undefined : "[&:has(>div:empty)]:hidden"}
      style={style}
      // The person's own action inside the card (another month, "Not now") may move what is below it.
      onClickCapture={(e) => {
        if (mode === "held" && answered && (e.target as Element).closest("button,a,input,select,label")) setMode("free");
      }}
    >
      <div ref={inner}>{children}</div>
    </div>
  );
}
