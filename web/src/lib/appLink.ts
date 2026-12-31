// The iPhone app's link, as the server reports it (features.ios_app_url, empty until the app is listed). It is always a direct URL
// to Apple with no redirect. The web marks an App Store link with the place it sits (campaignLink); nothing about the person is in it. An App Store link and a TestFlight link are told apart because only the App Store one
// may appear on a share card (never TestFlight), and the Settings button says which it is.

export type AppLinkKind = "store" | "testflight";

export function appLinkKind(url: string | undefined | null): AppLinkKind | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    if (u.hostname === "apps.apple.com") return "store";
    if (u.hostname === "testflight.apple.com") return "testflight";
  } catch {
    /* not a URL */
  }
  return null;
}

// The places Rivolt links to the app from; the server's copy is internal/iosapp.
export type CampaignPlace = "site" | "trip" | "setup";

// An App Store campaign link (pt = provider token, ct = place), so App Store Connect can say where a download came from.
// Unchanged without a token or for TestFlight.
export function campaignLink(url: string, pt: string | undefined, place: CampaignPlace): string {
  if (!pt || !/^\d{1,12}$/.test(pt) || appLinkKind(url) !== "store") return url;
  const u = new URL(url);
  u.search = new URLSearchParams({ ct: place, mt: "8", pt }).toString();
  return u.toString();
}

// Growth's wording for the Settings row.
export const APP_ROW_TITLE = "Get the iPhone app";
export const APP_ROW_HELP =
  "Now at a glance, Lock Screen widgets with your charging cost, and notifications. Signs in with this account.";
export const appButtonLabel = (kind: AppLinkKind): string => (kind === "store" ? "Open in the App Store" : "Join on TestFlight");

// The share card's first footer line: the app clause only for an App Store link (never TestFlight), else the plain line.
export function shareFooterLine(url: string | undefined | null): string {
  return appLinkKind(url) === "store" ? "Made with Rivolt · rivolt.dev · iPhone app on the App Store" : "Made with Rivolt · rivolt.dev";
}
