import { useEffect, useState } from "react";

// The pages of the iPhone app's sign-in sheet (/signup?from=app and the email sign-in form it leads to).

// The email sign-in form, coming back to the app at the end: the address the app's first page uses (appauth_choose_test.go keeps them the same).
export const APP_EMAIL_SIGNIN = "/api/auth/oidc/hydra/start?return=%2Fapi%2Fauth%2Fapp%2Ffinish";
export const APP_EMAIL_SIGNUP = "/signup?from=app";

// The sign-in form is one page for every client and its address says nothing of the app, so the tab remembers that the email page opened it.
// It only picks the look (theme-init.js reads it too).
const KEY = "rivolt.signin.app";
export const rememberAppSheet = () => {
  try {
    window.sessionStorage.setItem(KEY, "1");
  } catch {
    /* the form then has its usual look */
  }
};
export const inAppSheet = (): boolean => {
  try {
    return window.sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};

// The first page of the sheet needs the app's own challenge in its address, so the way back to it is the browser's. Only when that page is the
// one before: any other site can link here, and a Rivolt button must not lead back to it.
export function cameFromAppSignIn(): boolean {
  try {
    const u = new URL(document.referrer);
    return u.origin === window.location.origin && u.pathname === "/api/auth/app/start";
  } catch {
    return false; // no referrer
  }
}

// useLeaving: true from the tap on a link to another page until that page shows; false again when the browser's back brings this one back.
export function useLeaving(): [boolean, () => void] {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const back = () => setLeaving(false);
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);
  return [leaving, () => setLeaving(true)];
}
