import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { Icon, closeIcon, installAppIcon } from "../icons";
import { backend } from "../lib/api";
import { INSTALL_BANNER_SEEN, markInstallBannerSeen } from "../lib/installBanner";

// IOSInstallBanner nudges iPhone Safari users to add Rivolt to the
// home screen. Web Push on iOS requires the PWA to be installed
// first — without it, the Notifications panel silently fails. The
// banner shows once, on the Now screen: it is marked seen the first time
// it is shown, so it is not there on the next visit or on other screens
// (the cards that offer alerts say how to add Rivolt themselves). Tapping
// X hides it for the rest of the visit.
//
// Hidden when:
//   - not iOS Safari (other platforms don't have the requirement)
//   - already running in standalone PWA mode (navigator.standalone)
//   - it has been shown before, or the user dismissed it
//   - no truck is connected yet: a new account has something else to do first
//   - the person came from the iPhone app (AppSignup marks it seen)
//   - the screen is not Now
function wanted(): boolean {
  // iOS Safari detection. iPadOS 13+ reports as MacIntel + touch,
  // so include that path too.
  const ua = navigator.userAgent;
  const isIPad = /iPad/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!/iPhone|iPod/i.test(ua) && !isIPad) return false;
  // Already installed? matchMedia is the modern way; navigator.standalone is iOS's own.
  if ((navigator as Navigator & { standalone?: boolean }).standalone) return false;
  if (window.matchMedia?.("(display-mode: standalone)").matches) return false;
  try {
    return localStorage.getItem(INSTALL_BANNER_SEEN) !== "1";
  } catch {
    return true; // private-mode storage
  }
}

export default function IOSInstallBanner() {
  const [open, setOpen] = useState(wanted);
  const onNow = useLocation().pathname === "/";
  // Shares its cache with the page's own status query.
  const status = useQuery({ queryKey: ["rivian", "status"], queryFn: () => backend.rivianStatus(), staleTime: 30_000, enabled: open && onNow });
  const visible = open && onNow && !!status.data?.authenticated;

  // Seen now: it does not come back on a later visit.
  useEffect(() => {
    if (visible) markInstallBannerSeen();
  }, [visible]);

  if (!visible) return null;

  return (
    <div className="sticky top-0 z-1200 border-b border-emerald-900/60 bg-emerald-950">
      <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-2 text-xs text-emerald-100">
        <Icon svg={installAppIcon} />
        <span className="flex-1 leading-snug">
          For push notifications and a real app feel, tap{" "}
          <strong className="text-emerald-200">Share</strong> →{" "}
          <strong className="text-emerald-200">Add to Home Screen</strong>.
        </span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-sm px-2 py-1 text-emerald-300 hover:bg-emerald-900/40 hover:text-emerald-100"
          aria-label="Dismiss"
        >
          <Icon svg={closeIcon} />
        </button>
      </div>
    </div>
  );
}
