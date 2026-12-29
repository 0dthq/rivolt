import { useEffect, useState } from "react";

// The app's own fonts (index.css), for the pictures a person shares. A character they lack, or a font that couldn't be loaded, is drawn
// in the system's.
export const SANS = "'Geist UI', system-ui, -apple-system, Segoe UI, sans-serif";
export const MONO = "'Geist Mono UI', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
// What each picture draws, and no more: a card must not fetch the receipt's font.
const USED = {
  card: ["400 32px 'Geist UI'", "500 32px 'Geist UI'", "700 32px 'Geist UI'"],
  receipt: ["400 32px 'Geist UI'", "800 32px 'Geist UI'", "400 32px 'Geist Mono UI'", "700 32px 'Geist Mono UI'"],
};
export type Picture = keyof typeof USED;
// A request that never answers must not keep the picture from being made.
const GIVE_UP_MS = 5000;

// Asked once per picture: a font that never answered isn't waited for again, so a tap on Share still counts as one when the picture is made.
const asked = new WeakMap<FontFaceSet, Map<Picture, Promise<void>>>();

// loadPictureFonts settles once every weight the picture uses can be drawn, or can't be loaded. A canvas doesn't wait for a font: text drawn
// before that comes out, and is measured, in the system's. Never rejects.
export function loadPictureFonts(picture: Picture): Promise<void> {
  const fonts = typeof document === "undefined" ? undefined : document.fonts;
  if (!fonts?.load) return Promise.resolve();
  const before = asked.get(fonts) ?? new Map<Picture, Promise<void>>();
  asked.set(fonts, before);
  const p = before.get(picture) ?? load(fonts, picture);
  before.set(picture, p);
  return p;
}

async function load(fonts: FontFaceSet, picture: Picture): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<void>((res) => (timer = setTimeout(res, GIVE_UP_MS)));
  await Promise.race([Promise.allSettled(USED[picture].map((f) => fonts.load(f))), gaveUp]);
  clearTimeout(timer);
}

// For the canvas of a preview: it takes the page's font features (index.css: tabular figures), which the canvas of the saved file, never on the
// page, doesn't have. Without them the two are the same picture.
export const PREVIEW_CANVAS = { fontFeatureSettings: "normal", fontVariantNumeric: "normal" } as const;

export function usePictureFonts(picture: Picture): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let gone = false;
    void loadPictureFonts(picture).then(() => {
      if (!gone) setReady(true);
    });
    return () => {
      gone = true;
    };
  }, [picture]);
  return ready;
}
