import { useState, useEffect, useRef, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams, useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { backend, ApiError, type OIDCProvider } from "../lib/api";
import { AppButton, AppField, AppLoading, AppNewPassword, AppSheet, AppTerms } from "../components/AppSheet";
import { AppProviderButton } from "../components/ProviderButton";
import { getConfig, useDesignPreview, useSignupEnabled } from "../lib/config";
import { apiMessage } from "../lib/signupForm";
import { track } from "../lib/track";
import { rememberTermsTick } from "../lib/termsTick";
import { useSystemTheme } from "../lib/theme";
import AppSignup from "./AppSignup";

// Providers we surface on the signup page. Hydra is rivolt's own
// federation backend (used by downstream apps) — it doesn't make
// sense as a "sign up with" option for new users, so we filter it
// out and keep the OAuth buttons to Google + GitHub. Add to this
// whitelist if a new social-sign-in provider gets configured.
const SIGNUP_PROVIDER_WHITELIST = new Set(["apple", "google", "github"]);

export default function SignupPage() {
  const [search] = useSearchParams();
  const { pathname } = useLocation();
  return pathname === "/signup" && search.get("from") === "app" ? <AppSignup /> : <WebSignup />;
}

function WebSignup() {
  useSystemTheme(true);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const location = useLocation();
  const token = search.get("token") ?? "";
  // /signup/full?email=...&provider=... is the redirect target from
  // the OIDC callback when the signup cap is exceeded. We surface a
  // friendly banner and pre-fill the request-access email so the user
  // lands in the waitlist with one click.
  const fullMode = location.pathname === "/signup/full";
  const fullEmail = search.get("email") ?? "";
  const fullProvider = search.get("provider") ?? "";
  // null while /api/config loads; false when the operator closed
  // sign-ups (RIVOLT_SIGNUP_DISABLED).
  const signupEnabled = useSignupEnabled();
  // Design key signup_v2 (preview): providers first, then email; no bullets, no GitHub walkthrough; a sample-truck link. Off, unchanged.
  const v2 = useDesignPreview("signup_v2");
  // Social-sign-in providers (Google / GitHub), fetched once on mount.
  // null = still loading; [] = no eligible providers configured.
  const [oauthProviders, setOauthProviders] = useState<OIDCProvider[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    backend.oidcProviders().then((all) => {
      if (cancelled) return;
      setOauthProviders(all.filter((p) => SIGNUP_PROVIDER_WHITELIST.has(p.name)));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // signup_v2: the Terms and Privacy box (unticked) gates the provider buttons and the email form. Ticking records nothing by itself:
  // a note for this Terms version rides the sign-in redirect and TermsGate saves the acceptance for the signed-in account.
  const [ticked, setTicked] = useState(false);
  const termsVersion = getConfig().termsVersion;
  function startOIDC(p: OIDCProvider) {
    if (v2 && !ticked) return;
    if (v2) rememberTermsTick(termsVersion);
    const url = new URL(p.start_url, window.location.origin);
    window.location.assign(url.toString());
  }

  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState(""); // "" until both fields hold the same good one
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState(false);

  // Token-prefill state: when the URL carries ?token=…, we ask the
  // server to resolve it to an email so the user only fills password
  // + (optional) display name. tokenStatus: "checking" while the
  // lookup is in flight; "valid" after success; "invalid" on 410.
  const [tokenStatus, setTokenStatus] = useState<"none" | "checking" | "valid" | "invalid">(
    token ? "checking" : "none",
  );
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    backend
      .signupTokenLookup(token)
      .then((res) => {
        if (cancelled) return;
        setEmail(res.email);
        setTokenStatus("valid");
      })
      .catch(() => {
        if (cancelled) return;
        setTokenStatus("invalid");
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Request-access form state. When the URL has no valid token this
  // is the page's primary content — anyone can leave their email and
  // we'll come back via email with a one-click signup link.
  // In full-mode, the email field is pre-filled from the redirect.
  const [reqEmail, setReqEmail] = useState(fullEmail);
  const [reqError, setReqError] = useState<string | null>(null);
  const [reqSubmitting, setReqSubmitting] = useState(false);
  const [reqSent, setReqSent] = useState(false);
  // True when the server mailed the signup link at once (room under the cap).
  const [reqAuto, setReqAuto] = useState(false);

  // A signed-in visitor has an account already (they followed an "Add my truck" or "Connect" link, or opened /signup by hand): send them on
  // instead of showing account creation. No truck yet: the connect step; else home. A good sign-up link (?token) is a new account on purpose and
  // keeps the page, as does the full-signup notice; a used or expired link is passed on like a plain /signup.
  const [stays, setStays] = useState(false);
  useEffect(() => {
    if (fullMode || tokenStatus === "valid") {
      setStays(true);
      return;
    }
    if (token && tokenStatus !== "invalid") return;
    let cancelled = false;
    (async () => {
      const me = await backend.whoami().catch(() => null);
      if (cancelled) return;
      if (!me) {
        setStays(true);
        return;
      }
      const rivian = await backend.rivianStatus().catch(() => null);
      // The app's cached "who am I" was taken signed out: refresh it so the terms gate applies.
      await queryClient.resetQueries({ queryKey: ["auth", "me"] });
      if (!cancelled) navigate(rivian && rivian.enabled && !rivian.authenticated ? "/onboarding?connect=1" : "/", { replace: true });
    })();
    return () => {
      cancelled = true;
    };
  }, [token, tokenStatus, fullMode, navigate, queryClient]);

  // signup_start: the form is open and stays (not when sign-ups are closed, and not for a signed-in visitor who is forwarded on).
  const startedRef = useRef(false);
  useEffect(() => {
    if (!stays || signupEnabled !== true || startedRef.current) return;
    startedRef.current = true;
    track("signup_start", { method: fullProvider ? "oidc" : "email" });
  }, [stays, signupEnabled, fullProvider]);

  // Token-mode is the only mode now — the user got here via a magic
  // link from an admin approval. Without a valid token the page
  // shows the "request access" form instead of a signup form.
  const tokenMode = tokenStatus === "valid";
  const v2Default = v2 && !fullMode && !tokenMode;
  const canSubmit =
    tokenMode &&
    (!v2 || ticked) &&
    email.trim().length > 0 &&
    password !== "" &&
    !submitting;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await backend.signup({
        signup_token: token,
        display_name: displayName.trim() || undefined,
        password,
      });
      // The server signs the new account in when it can - straight on
      // to the Rivian connect step, no second sign-in. Its cookie
      // replaces any session that was already in this browser.
      if (res.signed_in) {
        // The box ticked on this form is the account's own acceptance: saved now that it is signed in (a failure falls back to the gate).
        if (v2 && ticked && termsVersion) await backend.acceptTerms(termsVersion).catch(() => undefined);
        // The app's cached "who am I" still says signed out (it was asked on this page): refresh it
        // first, so the terms gate decides before the Rivian connect step shows.
        await queryClient.resetQueries({ queryKey: ["auth", "me"] });
        navigate("/onboarding", { replace: true });
        return;
      }
      // Otherwise drop any existing session before showing the success
      // screen so a previously-logged-in user (e.g. admin testing
      // signup) isn't silently kept in their old account by the login
      // page's whoami short-circuit.
      try { await backend.logout(); } catch { /* no session is fine */ }
      setCreated(true);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(apiMessage(err));
      } else {
        setError("Unexpected error. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRequestSubmit(e: FormEvent) {
    e.preventDefault();
    if (reqSubmitting) return;
    const trimmed = reqEmail.trim();
    if (!trimmed) {
      setReqError("Email is required");
      return;
    }
    setReqError(null);
    setReqSubmitting(true);
    try {
      const res = await backend.requestSignup({
        email: trimmed,
      });
      // Under the signup cap the link is emailed at once; otherwise the
      // request waits for approval. Fresh requests and already-pending
      // duplicates look the same to the user.
      setReqAuto(res?.auto_approved === true);
      setReqSent(true);
    } catch (err) {
      if (err instanceof ApiError) {
        setReqError(apiMessage(err));
      } else {
        setReqError("Unexpected error. Please try again.");
      }
    } finally {
      setReqSubmitting(false);
    }
  }

  if (signupEnabled === null) {
    return <AppSheet><div aria-busy="true" /></AppSheet>;
  }
  if (signupEnabled === false) {
    return (
      <AppSheet>
        <h1>Sign-ups are closed on this server</h1>
        <p className="as-lead">Ask the administrator for an account, then sign in.</p>
        <p className="as-note"><a href="/login" className="as-link">Back to sign in</a></p>
      </AppSheet>
    );
  }

  if (created) {
    return (
      <AppSheet>
        <h1>Account created!</h1>
        <p className="as-lead">
          It can take a minute until you can sign in. If your password is refused, wait a moment and try again.
        </p>
        <button type="button" data-main className="as-b" onClick={() => navigate("/login?next=/onboarding", { replace: true })}>
          Sign in to your new account
        </button>
      </AppSheet>
    );
  }

  return (
    <AppSheet>
      <h1>
        {tokenMode ? "Set your password" : reqSent ? (reqAuto ? "Check your inbox" : "Request received") : fullMode ? "We're at capacity" : v2 ? "Create your Rivolt account" : "Create your account"}
      </h1>

      {fullMode && !tokenMode && !reqSent && (
        <p className="as-lead">
          All seats are currently taken. We've pre-filled your email{fullProvider ? ` from ${fullProvider}` : ""}: leave the request below
          and we'll let you know when a seat opens up.
        </p>
      )}
      {tokenStatus === "checking" && <AppLoading>Checking your signup link…</AppLoading>}
      {tokenStatus === "invalid" && !reqSent && <p role="alert" className="as-bad">This signup link is invalid or has expired. Request a new one below.</p>}
      {tokenMode && <p className="as-lead">This is the last step for your new account.</p>}

      {!tokenMode && tokenStatus !== "checking" && !reqSent && (
        <>
          {!fullMode && (
            <p className="as-lead">
              {v2Default
                ? "This is a Rivolt account, not your Rivian one: any email works. You choose how to start on the next screen."
                : `Rivolt is an open-source Rivian companion. ${
                    oauthProviders && oauthProviders.length > 0
                      ? "Sign up instantly with a provider below, or enter your email and we'll send you a signup link."
                      : "Enter your email and we'll send you a signup link."
                  } It is separate from your Rivian account: any email works.`}
            </p>
          )}
          {v2Default && <AppTerms ticked={ticked} onChange={setTicked} />}
          {!fullMode && oauthProviders && oauthProviders.length > 0 && (
            <>
              {oauthProviders.map((p) => (
                <AppProviderButton key={p.name} provider={p} disabled={v2Default && !ticked} onClick={() => startOIDC(p)} />
              ))}
              <div className="as-or">{v2Default ? "or with your email" : "or sign up by email"}</div>
            </>
          )}
          <form onSubmit={handleRequestSubmit}>
            <AppField label="Email" type="email" autoComplete="email" autoCapitalize="none" required placeholder="you@example.com"
              value={reqEmail} error={reqError} onChange={(v) => { setReqEmail(v); setReqError(null); }} />
            <AppButton busy={reqSubmitting} busyText="Sending…" disabled={!reqEmail.trim() || (v2Default && !ticked)}>
              {v2Default ? "Email me a sign-up link" : "Send signup link"}
            </AppButton>
          </form>
        </>
      )}

      {!tokenMode && reqSent && (
        <>
          <p className="as-lead">
            {reqAuto ? "We sent a sign-up link to " : "We'll email "}
            <strong>{reqEmail}</strong>
            {reqAuto ? ". Open it to set your password." : " as soon as there's room. We let people in as room frees up."}
          </p>
          <p className="as-note">No mail? Look in your spam folder.</p>
          <p data-signup-have-account className="as-note">
            Already have an account? <Link to="/login" className="as-link">Sign in</Link>
          </p>
        </>
      )}

      {tokenMode && (
        <form onSubmit={handleSubmit}>
          {/* Read-only: the link's own address. */}
          <AppField label="Email" type="email" autoComplete="username" value={email} readOnly onChange={setEmail} />
          <AppField label="Your name (optional)" type="text" autoComplete="name" value={displayName} onChange={setDisplayName} />
          <AppNewPassword onChange={(v) => { setPassword(v); setError(null); }} />
          {v2 && <AppTerms ticked={ticked} onChange={setTicked} />}
          {error && <p role="alert" className="as-bad">{error}</p>}
          <AppButton busy={submitting} busyText="Creating account…" disabled={!canSubmit}>Create account</AppButton>
        </form>
      )}

      {/* The sent confirmation carries its own Sign in line. */}
      {!reqSent && (
        <p className="as-note">
          Already have an account? <a href="/login" className="as-link">Sign in</a>
        </p>
      )}
      {v2Default && sampleTruckHref() && (
        <p className="as-note">
          Just looking? <a href={sampleTruckHref()} className="as-link">Try a sample truck</a> without an account.
        </p>
      )}

      {tokenStatus !== "checking" && v2 && !v2Default && (
        <p data-signup-next className="as-note">
          <strong>What's next:</strong> you'll connect your Rivian account; a separate driver account is safer (
          <Link to="/driver-account" target="_blank" className="as-link">how</Link>
          ). Used ElectraFi? You can import your past drives and charges afterwards.
        </p>
      )}
      {tokenStatus !== "checking" && !v2 && (
        <p className="as-note">
          <strong>What's next:</strong> you'll connect your Rivian account, the same login you use in the Rivian app (see the{" "}
          <a href="https://github.com/apohor/rivolt/blob/main/docs/SIGNUP.md" target="_blank" rel="noopener noreferrer" className="as-link">
            signup walkthrough
          </a>
          ). Used ElectraFi? You can import your past drives + charges afterwards so your stats start with real history.
        </p>
      )}
    </AppSheet>
  );
}

// The sample truck: the in-app /demo where the install has it on, the public demo host on rivolt.dev, else none.
function sampleTruckHref(): string {
  if (getConfig().features.demoEnabled) return "/demo";
  return /(^|\.)rivolt\.dev$/.test(window.location.hostname) ? "https://demo.rivolt.dev/demo" : "";
}
