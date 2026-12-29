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

// loadPictureFonts settles once every weight the picture uses can be drawn, or can't be loaded. A canvas doesn't wait for a font: text drawn
// before that comes out, and is measured, in the system's. Never rejects.
export async function loadPictureFonts(picture: Picture): Promise<void> {
  const fonts = typeof document === "undefined" ? undefined : document.fonts;
  if (!fonts?.load) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<void>((res) => (timer = setTimeout(res, GIVE_UP_MS)));
  await Promise.race([Promise.allSettled(USED[picture].map((f) => fonts.load(f))), gaveUp]);
  clearTimeout(timer);
}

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
