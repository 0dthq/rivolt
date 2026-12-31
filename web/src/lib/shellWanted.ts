import { APP_SEEN_KEY } from "./theme";

// The signed-in frame (nav, header, banners) is its own chunk, so public pages never fetch it. Where the address, or this browser having had the
// app before, says it will be drawn, it is fetched at once, beside the sign-in check, so the page's own chunk is not left waiting behind it.
export function shellWanted(path: string): boolean {
  if (/^\/(drives|charges|live|trips|money|truck|activity|settings)(\/|$)/.test(path)) return true;
  if (path !== "/") return false;
  try {
    return window.localStorage.getItem(APP_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}
