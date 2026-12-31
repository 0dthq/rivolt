import { useEffect, useState } from "react";

// The pages of the iPhone app's sign-in sheet (/signup?from=app and the email sign-in form it leads to).

// The email sign-in form, coming back to the app at the end: appauth_choose_test.go holds it to the server's own address.
export const APP_EMAIL_SIGNIN = "/api/auth/oidc/hydra/start?return=%2Fapi%2Fauth%2Fapp%2Ffinish";
export const APP_EMAIL_SIGNUP = "/signup?from=app";

// The sign-in form is one page for every client and its address says nothing of the app, so the tab remembers that a page of the sheet opened it.
// It only picks what leads back to the app: Create account | Sign in, Back, the reset link.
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

// The first page of the sheet needs the app's own challenge in its address, so the way back to it is the browser's. Create account and Sign in
// take each other's place in the history (appNav.replace), so that page stays the one before; the tab remembers it was. A Rivolt button must not
// lead back to another site that linked here: opened from one, or from nowhere, the tab forgets it. The sign-in form is reached through the
// sign-in server's redirects, which leave only this site's address of the page before.
const BACK = "rivolt.signin.app.back";
export function backToAppSignIn(): boolean {
  try {
    const u = new URL(document.referrer || "about:blank");
    const own = u.origin === window.location.origin;
    if (own && u.pathname === "/api/auth/app/start") window.sessionStorage.setItem(BACK, "1");
    else if (!own) window.sessionStorage.removeItem(BACK);
    return window.sessionStorage.getItem(BACK) === "1";
  } catch {
    return false;
  }
}

// An object, so that a test can watch it: jsdom's location cannot be replaced.
export const appNav = { replace: (to: string) => window.location.replace(to) };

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
