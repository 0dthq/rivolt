// Where lib/nowCardSize keeps its heights, and dropping them. Apart from it because the API client drops them when a session ends, and it is loaded
// before any page: the rest of the height memory is only needed once a signed-in page is drawn.
export const KEY = "rivolt.nowCardHeights";
export const LAST = "rivolt.nowCardLast";
export const OWNER = "rivolt.nowCardOwner";
// Whether the truck had a destination at the last answer.
export const HAD_DEST = "rivolt.now.hadDestination";

export function forgetCardHeights() {
  try {
    window.localStorage.removeItem(KEY);
    window.localStorage.removeItem(LAST);
    window.localStorage.removeItem(OWNER);
    window.localStorage.removeItem(HAD_DEST);
  } catch {
    /* nothing stored */
  }
}
