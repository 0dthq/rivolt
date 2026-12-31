import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ensureConfig } from "../lib/config";
import { MAP_BOX, paintReceipt, receiptBlob } from "../lib/receiptCard";
import { PREVIEW_CANVAS, usePictureFonts } from "../lib/pictureFonts";
import { rememberedReceiptTheme, rememberReceiptTheme, type ReceiptTheme } from "../lib/receiptTheme";
import { receiptText, type ReceiptModel } from "../lib/tripReceipt";
import { renderShareBasemap, type Basemap } from "../map/shareBasemap";
import { Icon, closeIcon } from "../icons";

const ring = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300";
const btn = `min-h-11 rounded-lg border border-neutral-700 px-4 text-sm text-neutral-100 hover:border-neutral-500 disabled:opacity-50 ${ring}`;
const solid = `min-h-11 flex-1 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 ${ring}`;

// The share sheet of a receipt image: the preview, and share, save or copy. The image is made on the device; it makes no link and uploads
// nothing. `children` are the caller's switches, `says` what the image shows, `refused` a reason that won't go away (no switches then),
// `waiting` that the model is still missing something the user turned on: nothing can be shared until the preview is the image.
// `choicesFirst` puts the switches and the sentence above the preview and keeps the buttons in view, for a card taller than the sheet.
export function ReceiptSheet({ model, says, file, error = null, refused = false, waiting = false, choicesFirst = false, heading = "Share this trip", onClose, children }: { model: ReceiptModel | null; says: (mapNamed: boolean) => string; file: string; error?: string | null; refused?: boolean; waiting?: boolean; choicesFirst?: boolean; heading?: string; onClose: () => void; children?: ReactNode }) {
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const fonts = usePictureFonts("receipt");
  // Light or dark paper: the preview is drawn with it, and so is what is shared.
  const [theme, setTheme] = useState<ReceiptTheme>(rememberedReceiptTheme);
  // The map picture of the route, drawn once per route and choice of names; null when it couldn't be (the card then has the plain line).
  const route = model?.map ?? null;
  const names = !!model?.mapNames;
  const [drawn, setDrawn] = useState<{ route: string[]; names: boolean; theme: ReceiptTheme; map: Basemap | null } | null>(null);
  useEffect(() => {
    if (!route) return;
    const stop = new AbortController();
    void ensureConfig()
      .then(() => renderShareBasemap(route, MAP_BOX.w, MAP_BOX.h, { paper: theme, names, ways: model?.ways?.each }, stop.signal))
      .catch(() => null)
      .then((map) => {
        if (!stop.signal.aborted) setDrawn({ route, names, theme, map });
      });
    return () => stop.abort();
  }, [route, names, theme]);
  const mapPending = !!route && (drawn?.route !== route || drawn.names !== names || drawn.theme !== theme);
  const map = route && !mapPending && drawn ? drawn.map : null;
  const dialog = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!model || !fonts || !canvas.current) return;
    if (paintReceipt(canvas.current, model, map, theme)) canvas.current.style.aspectRatio = `${canvas.current.width} / ${canvas.current.height}`;
  }, [model, map, fonts, theme]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => opener?.focus?.();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (e.key !== "Tab" || !dialog.current) return;
      const f = Array.from(dialog.current.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])"));
      if (f.length === 0) return;
      const at = document.activeElement;
      if (e.shiftKey && (at === f[0] || !dialog.current.contains(at))) {
        e.preventDefault();
        f[f.length - 1].focus();
      } else if (!e.shiftKey && (at === f[f.length - 1] || !dialog.current.contains(at))) {
        e.preventDefault();
        f[0].focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function blob(): Promise<Blob> {
    if (!model) throw new Error("The receipt isn't ready yet.");
    const b = await receiptBlob(model, map, theme);
    if (!b) throw new Error("Image export isn't available in this browser.");
    return b;
  }
  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setMsg(null);
    try {
      const done = await fn();
      if (done) setMsg({ tone: "ok", text: done });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setMsg({ tone: "err", text: e instanceof Error ? e.message : "Couldn't create the image." });
    } finally {
      setBusy(false);
    }
  };
  const canShareFiles = typeof navigator !== "undefined" && typeof navigator.canShare === "function" && typeof navigator.share === "function";
  const canCopy = typeof window !== "undefined" && typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;
  const choices = !refused && (
    <>
      {children}
      <div role="group" aria-label="Paper" className="grid grid-cols-2 gap-2">
        {(["light", "dark"] as const).map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={theme === t}
            onClick={() => {
              setTheme(t);
              rememberReceiptTheme(t);
            }}
            className={`min-h-11 rounded-lg border px-4 text-sm ${ring} ${theme === t ? "border-emerald-500 font-semibold text-neutral-50" : "border-neutral-700 text-neutral-300 hover:border-neutral-500"}`}
          >
            {t === "light" ? "Light" : "Dark"}
          </button>
        ))}
      </div>
      {(waiting || mapPending) && <p role="status" className="text-xs text-neutral-400" data-testid="trip-card-waiting">Adding to the image…</p>}
      {route && !mapPending && !map && <p role="status" className="text-xs text-amber-300">The map couldn't be drawn, so the image shows the route as a line.</p>}
      <p className="text-xs text-neutral-400" data-testid="trip-receipt-says">{says(!!map?.named)} Made on your device. Nothing is uploaded or posted, and no link is made.</p>
    </>
  );
  const ready = !!model && fonts && !busy && !waiting && !mapPending;

  return createPortal(
    <div className="fixed inset-0 z-[1200] flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="trip-receipt-title"
        data-testid="trip-receipt-sheet"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-xl border border-neutral-800 bg-neutral-950 p-4 sm:rounded-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="trip-receipt-title" className="text-[16px] font-semibold text-neutral-50">{heading}</h2>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className={`-mr-2 -mt-2 min-h-11 min-w-11 rounded-md text-neutral-400 hover:text-neutral-100 ${ring}`}>
            <Icon svg={closeIcon} />
          </button>
        </div>
        {choicesFirst && choices}
        {error ? (
          <p role="alert" className="text-sm text-amber-300" data-testid="trip-receipt-error">{error}</p>
        ) : (
          <canvas ref={canvas} role="img" aria-label={model ? `Preview of the trip receipt. ${receiptText(model).replace(/\n/g, ". ")}` : "Preview of the trip receipt"} data-testid="trip-receipt-canvas" className="w-full rounded-lg border border-neutral-800" style={{ ...PREVIEW_CANVAS, aspectRatio: "1080 / 1500" }} />
        )}
        {!choicesFirst && choices}
        {!refused && (
        <div className={`flex flex-wrap gap-2 ${choicesFirst ? "sticky -bottom-4 -mx-4 -mb-4 border-t border-neutral-800 bg-neutral-950 px-4 py-3" : ""}`}>
          {canShareFiles && (
            <button
              type="button"
              disabled={!ready}
              className={solid}
              onClick={() =>
                run(async () => {
                  const image = new File([await blob()], file, { type: "image/png" });
                  if (!navigator.canShare({ files: [image] })) throw new Error("This browser can't share an image. Use Save image.");
                  await navigator.share({ files: [image], title: "Rivolt" });
                  return "Shared.";
                })
              }
            >
              Share
            </button>
          )}
          <button
            type="button"
            disabled={!ready}
            className={canShareFiles ? btn : solid}
            onClick={() =>
              run(async () => {
                const url = URL.createObjectURL(await blob());
                const a = document.createElement("a");
                a.href = url;
                a.download = file;
                a.click();
                window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
                return `Saved ${file}.`;
              })
            }
          >
            Save image
          </button>
          {canCopy && (
            <button
              type="button"
              disabled={!ready}
              className={btn}
              onClick={() =>
                run(async () => {
                  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob() })]);
                  return "Copied.";
                })
              }
            >
              Copy
            </button>
          )}
          {msg && (
            <p role={msg.tone === "err" ? "alert" : "status"} className={`basis-full text-xs ${msg.tone === "err" ? "text-rose-300" : "text-emerald-300"}`}>
              {msg.text}
            </p>
          )}
        </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
