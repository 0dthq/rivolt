import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { ApiError, backend } from "../lib/api";
import { AppButton, AppField, AppLoading, AppPassword, AppSheet, EmailChoice } from "../components/AppSheet";
import { inAppSheet } from "../lib/appSheet";
import { useSignupEnabled } from "../lib/config";
import { forgetSigninEmail, readSigninEmail, rememberSigninEmail } from "../lib/signinDraft";
import { useSystemTheme } from "../lib/theme";
import { getPasskey, passkeysSupported, signInFailureMessage } from "../lib/passkeys";

// HydraLoginPage handles the browser side of an OIDC code flow when
// a third-party app (Grafana, ArgoCD, …) hands the user off to Hydra
// and Hydra redirects them here with ?login_challenge=…. We render a
// password form that POSTs to Rivolt's backend, which authenticates
// against Kratos and tells Hydra to accept the login. The server's
// JSON response carries the next URL the browser must visit so the
// OAuth2 code grant can complete.
//
// It has LoginPage's look (AppSheet) but does not share state with it: the cookie
// that LoginPage establishes is unrelated to the Kratos session
// this flow plants.
type LoginMeta = {
  challenge: string;
  client_id: string;
  client_name: string;
  requested_scope: string[];
  login_hint?: string;
  passkeys: boolean;
  fresh: boolean;
  passwordReset: boolean;
};

// Hydra "skip" responses bypass the form: a remembered prior login
// means we accepted server-side and the SPA just navigates onward.
function isSkip(
  r: { skip?: boolean; redirect_to?: string },
): r is { skip: true; redirect_to: string } {
  return r.skip === true && typeof r.redirect_to === "string" && r.redirect_to.length > 0;
}

export default function HydraLoginPage() {
  const [params] = useSearchParams();
  const signupEnabled = useSignupEnabled();
  const challenge = params.get("login_challenge") ?? "";

  const [meta, setMeta] = useState<LoginMeta | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fromAppSheet] = useState(inAppSheet);

  useEffect(() => {
    if (!challenge) {
      setMetaError("Missing login_challenge in URL.");
      return;
    }
    let cancelled = false;
    backend
      .hydraLoginGet(challenge)
      .then((m) => {
        if (cancelled) return;
        if (isSkip(m)) {
          window.location.assign(m.redirect_to);
          return;
        }
        if (!m.challenge || !m.client_id) {
          setMetaError("Login challenge response was malformed.");
          return;
        }
        setMeta({
          challenge: m.challenge,
          client_id: m.client_id,
          client_name: m.client_name ?? m.client_id,
          requested_scope: m.requested_scope ?? [],
          login_hint: m.login_hint,
          passkeys: m.passkeys === true,
          fresh: m.fresh === true,
          passwordReset: m.password_reset === true && m.fresh !== true, // confirming an action: a reset would sign everything out
        });
        // The hint wins; otherwise what was typed before this form was restarted or reloaded (never the password).
        const remembered = readSigninEmail();
        if (m.login_hint) setEmail(m.login_hint);
        else if (remembered) setEmail((cur) => cur || remembered);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError) {
          setMetaError(`Login challenge could not be loaded (${e.status}).`);
        } else {
          setMetaError("Login challenge could not be loaded.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [challenge]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!meta || submitting) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const out = await backend.hydraLoginPost({
        challenge: meta.challenge,
        email: email.trim(),
        password,
      });
      // Full-page navigation: redirect_to is on Hydra's host and
      // sets a cookie there. A fetch follow would never see it.
      forgetSigninEmail();
      window.location.assign(out.redirect_to);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          setFormError("Invalid email or password.");
        } else if (err.status === 400) {
          setFormError("Please fill in both email and password.");
        } else {
          setFormError(`Login failed (${err.status}).`);
        }
      } else {
        setFormError("Login failed. Please try again.");
      }
      setSubmitting(false);
    }
  }

  // Sign in with a passkey: the browser's own prompt picks one this site knows (no email needed), the server checks it and
  // accepts the login exactly as the password does.
  async function onPasskey() {
    if (!meta || submitting) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const begin = await backend.hydraPasskeyBegin(meta.challenge);
      const credential = await getPasskey(begin.options);
      if (credential === null) {
        setSubmitting(false); // cancelled: back to the form
        return;
      }
      const out = await backend.hydraPasskeyFinish({ challenge: meta.challenge, ceremony_id: begin.ceremony_id, credential });
      forgetSigninEmail();
      window.location.assign(out.redirect_to);
    } catch (err: unknown) {
      setFormError(signInFailureMessage(err));
      setSubmitting(false);
    }
  }

  const ready = meta !== null && metaError === null;
  // The app's email page has this form as its Sign in side, with the way back to it. Only for our own app's ordinary sign-in: Grafana, ArgoCD,
  // the admin site and the sign-in that confirms an action (fresh) have the form alone.
  const own = meta === null || /^Rivolt( \(preview\))?$/.test(meta.client_name);
  const appSheet = fromAppSheet && own && !meta?.fresh;
  useSystemTheme(true);

  return (
    <AppSheet back={appSheet}>
      {appSheet && signupEnabled === true && <EmailChoice open="signin" />}
      <h1>{own && !meta?.fresh ? "Sign in to Rivolt" : "Sign in to continue"}</h1>
      {metaError ? (
        <p role="alert" className="as-lead">
          This sign-in couldn't be loaded. It may have expired. {appSheet ? "Close this page and start again in the app." : "Go back and start again."}
        </p>
      ) : !ready ? (
        <AppLoading>Loading…</AppLoading>
      ) : (
        <form onSubmit={onSubmit}>
          <p className="as-lead">
            {own ? "Use your Rivolt email and password." : <><strong>{meta.client_name}</strong> is requesting access to your Rivolt account.</>}
          </p>
          <AppField label="Email" type="email" autoComplete="username" autoCapitalize="none" required value={email}
            onChange={(v) => { setEmail(v); rememberSigninEmail(v); setFormError(null); }} />
          <AppPassword label="Password" autoComplete="current-password" value={password} error={formError}
            onChange={(v) => { setPassword(v); setFormError(null); }} />
          <AppButton busy={submitting} busyText="Signing in…">Sign in</AppButton>
          {meta.passkeys && passkeysSupported() && (
            <button type="button" data-passkey-signin className="as-b" onClick={onPasskey} disabled={submitting}>Use a passkey</button>
          )}
          {meta.passwordReset && (
            <p className="as-note"><a href={appSheet ? "/reset-password?from=app" : "/reset-password"} className="as-link">Forgot password?</a></p>
          )}
          {!own && meta.requested_scope.length > 0 && <p className="as-note">Scopes: {meta.requested_scope.join(", ")}</p>}
        </form>
      )}
    </AppSheet>
  );
}
