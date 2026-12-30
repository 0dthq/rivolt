export const roProbe = () => {
    const t0 = performance.now();
    const observed = new Set<Element>();
    const ring: string[] = [];
    const log = (m: string) => { ring.push("RO " + Math.round(performance.now() - t0) + " " + m); if (ring.length > 60) ring.shift(); if (m.startsWith("ERROR")) console.log("RO DUMP " + location.pathname + "\n" + ring.join("\n")); };
    const Mut = window.MutationObserver;
    window.MutationObserver = class extends Mut { constructor(cb: MutationCallback) { super((r, o) => { log("mutation " + r.map((x) => x.attributeName || x.type).join(",").slice(0, 80)); cb(r, o); }); } };
    const desc = (e: Element) => {
      let d = 0; for (let p: Element | null = e; p; p = p.parentElement) d++;
      return `${e.tagName}[${(e.getAttribute("data-testid") || e.getAttribute("data-now-v2") || e.getAttribute("class") || "").slice(0, 50)}]d${d}`;
    };
    const size = (e: Element) => { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return `${s.display === "contents" ? "c" : ""}${r.width.toFixed(1)}x${r.height.toFixed(1)}`; };
    const dom = new Mut((records) => {
      for (const r of records) {
        const t = r.target as Element;
        if (r.type === "attributes") {
          const now = t.getAttribute(r.attributeName!) || "";
          if (r.attributeName === "style" && !/display/.test(now + (r.oldValue || ""))) continue;
          log(`dom ${r.attributeName} ${desc(t)} '${(r.oldValue || "").slice(0, 40)}' -> '${now.slice(0, 40)}'`);
        } else if (r.addedNodes.length) log(`dom added to ${desc(t)}: ${[...r.addedNodes].map((n) => (n instanceof Element ? n.tagName : n.nodeName)).join(",").slice(0, 60)}`);
      }
    });
    dom.observe(document, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ["style", "hidden", "data-settling"] });
    const setProperty = CSSStyleDeclaration.prototype.setProperty;
    CSSStyleDeclaration.prototype.setProperty = function (name: string, value: string | null, priority?: string) {
      if (name === "display") log(`setProperty display=${value} at ${(new Error().stack || "").split("\n").slice(1, 4).join(" | ").replace(/https?:\/\/[^/]+\/assets\//g, "")}`);
      setProperty.call(this, name, value, priority);
    };
    const Native = window.ResizeObserver;
    window.ResizeObserver = class extends Native {
      constructor(cb: ResizeObserverCallback) {
        const at = (new Error().stack || "").split("\n").slice(1, 3).join(" | ").replace(/https?:\/\/[^/]+\/assets\//g, "");
        super((entries, o) => {
          const before = new Map([...observed].filter((e) => e.isConnected).map((e) => [e, size(e)]));
          cb(entries, o);
          const changed = [...before].filter(([e, s]) => size(e) !== s).map(([e, s]) => `${desc(e)} ${s}->${size(e)}`);
          log(`cb ${at} got ${entries.map((x) => desc(x.target) + " " + Math.round(x.contentRect.width) + "x" + Math.round(x.contentRect.height)).join(", ")}${changed.length ? "  CHANGED " + changed.join("; ") : ""}`);
        });
      }
      observe(e: Element, opts?: ResizeObserverOptions) { observed.add(e); log("observe " + desc(e)); super.observe(e, opts); }
    };
    addEventListener("error", (e) => log("ERROR " + e.message));
  };
