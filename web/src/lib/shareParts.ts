/** The parts of a shared trip image the user can add. All off is "Private", all on "Full details". */
export type TripCardParts = { name: boolean; places: boolean; map: boolean; exact: boolean; cost: boolean };
export const PRIVATE_CARD: TripCardParts = { name: false, places: false, map: false, exact: false, cost: false };
export const FULL_CARD: TripCardParts = { name: true, places: true, map: true, exact: true, cost: true };

/** Full details: every part this trip has something for is on. */
export const isFullDetails = (p: TripCardParts, has: TripCardParts): boolean => (Object.keys(FULL_CARD) as (keyof TripCardParts)[]).every((k) => p[k] || !has[k]);

/** What the image leaves out. A name the user typed can hold a place, so with the name on it doesn't claim that none is named. */
export const saysNot = (p: TripCardParts): string => {
  const none = !p.places && !p.name;
  return none && !p.map ? " No places and no map." : none ? " No places are named." : !p.map ? " No map." : "";
};

/** The images with these choices: a road trip or one drive that was driven, and the receipt of a saved plan. Each keeps its own last choice. */
export type ShareCard = "tripCard" | "tripReceipt" | "driveReceipt";

// The last choice, on this device and for this account only: another device, or another account on this one, starts at Private.
const key = (card: ShareCard, userID: string) => `rivolt.${card}.${userID}`;
export function rememberedParts(card: ShareCard, userID: string | undefined): TripCardParts {
  try {
    const o = (userID && JSON.parse(window.localStorage.getItem(key(card, userID)) || "null")) || {};
    return { name: o.name === true, places: o.places === true, map: o.map === true, exact: o.exact === true, cost: o.cost === true };
  } catch {
    return PRIVATE_CARD;
  }
}
export function rememberParts(card: ShareCard, userID: string | undefined, p: TripCardParts) {
  try {
    if (userID) window.localStorage.setItem(key(card, userID), JSON.stringify(p));
  } catch {
    /* private mode: the next open starts at Private */
  }
}
