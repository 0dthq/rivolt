// The "Add to Home Screen" bar (IOSInstallBanner) shows once per browser, and never to someone who has the iPhone app.
export const INSTALL_BANNER_SEEN = "rivolt:ios-install-banner:dismissed";

export function markInstallBannerSeen() {
  try {
    localStorage.setItem(INSTALL_BANNER_SEEN, "1");
  } catch {
    /* private-mode storage; ignore */
  }
}
