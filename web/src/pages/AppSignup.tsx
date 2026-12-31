import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { AppButton, AppField, AppLoading, AppPassword, AppSheet, EmailChoice, EmailSignInLink } from "../components/AppSheet";
import { Icon, doneIcon, emailIcon, ruleOpenIcon } from "../icons";
import { ApiError, backend } from "../lib/api";
import { getConfig, useDesignPreview, useSignupEnabled } from "../lib/config";
import { readSigninEmail, rememberSigninEmail } from "../lib/signinDraft";
import { apiMessage, passwordRules } from "../lib/signupForm";
import { useSystemTheme } from "../lib/theme";
import { track } from "../lib/track";

// /signup?from=app: the iPhone app's sign-in sheet opened this page, or the person followed the link mailed for it (&token=, in Safari).
// Everything leads back to the app: no provider buttons (they return to the website), no /login. The word only labels the sign-up on the server.
const from = { from: "app" } as const;
const why = (err: unknown) => (err instanceof ApiError ? apiMessage(err) : "That didn't work. Check your connection and try again.");

function Terms({ ticked, onChange }: { ticked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="as-terms">
      <input type="checkbox" checked={ticked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        I agree to the <a href="/terms" target="_blank" rel="noopener noreferrer" className="as-link">Terms</a> and{" "}
        <a href="/privacy" target="_blank" rel="noopener noreferrer" className="as-link">Privacy Policy</a>
      </span>
    </label>
  );
}

type Step =
  | { at: "checking" }
  | { at: "email"; badLink?: boolean }
  | { at: "sent"; now: boolean; email: string; badLink?: boolean } // now: the link is on its way; else the request waits for room
  | { at: "password"; email: string }
  | { at: "ready"; email: string; signedIn: boolean }
  | { at: "account"; name: string }; // this browser is signed in: maybe a Google or Apple account, or another address than the link's

export default function AppSignup() {
  useSystemTheme(true); // the app's sign-in page before this one follows the phone
  const [search] = useSearchParams();
  const token = search.get("token") ?? "";
  const signupEnabled = useSignupEnabled();
  const [step, setStep] = useState<Step>({ at: "checking" });

  // A good link is a new account on purpose, also in a signed-in browser. Without one, someone signed in has an account already.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const link = token ? await backend.signupTokenLookup(token).catch(() => null) : null;
      const me = link ? null : await backend.whoami().catch(() => null);
      if (cancelled) return;
      setStep(link ? { at: "password", email: link.email } : me ? { at: "account", name: me.username } : { at: "email", badLink: token !== "" });
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  // The next page's heading takes the focus, so a screen reader says where the person is now. Not on the first page.
  const before = useRef(step.at);
  useEffect(() => {
    const first = before.current === "checking" || before.current === step.at;
    before.current = step.at;
    if (first) return;
    const h = document.querySelector<HTMLElement>(".as h1");
    h?.setAttribute("tabindex", "-1");
    h?.focus();
  }, [step.at]);

  // signup_start: the form is open (not when sign-ups are closed, not for someone signed in already).
  const started = useRef(false);
  const open = step.at === "email" || step.at === "password";
  useEffect(() => {
    if (!open || signupEnabled !== true || started.current) return;
    started.current = true;
    track("signup_start", { method: "email" });
  }, [open, signupEnabled]);

  if (signupEnabled === false) {
    return (
      <AppSheet back>
        <h1>Sign-ups are closed on this server</h1>
        <p className="as-lead">Ask the administrator for an account, then sign in.</p>
      </AppSheet>
    );
  }
  if (signupEnabled === null || step.at === "checking") {
    return (
      <AppSheet>
        <AppLoading>{token ? "Checking your link…" : "Loading…"}</AppLoading>
      </AppSheet>
    );
  }
  switch (step.at) {
    case "email":
      return <EmailStep badLink={step.badLink === true} onSent={(now, email) => setStep({ at: "sent", now, email, badLink: step.badLink })} />;
    case "sent":
      return <SentStep now={step.now} email={step.email} badLink={step.badLink === true} again={() => setStep({ at: "email", badLink: step.badLink })} />;
    case "password":
      return <PasswordStep token={token} email={step.email} onDone={(signedIn) => setStep({ at: "ready", email: step.email, signedIn })} />;
    case "ready":
      return (
        <AppSheet>
          <Icon svg={doneIcon} size={44} className="as-art as-done" />
          <h1>Your account is ready</h1>
          <p className="as-lead">Open the Rivolt app and sign in. If a page is still open in the app, close it first.</p>
          <p className="as-note">
            If it asks how to sign in, tap “Continue with email”, then “Sign in”, and use <strong>{step.email}</strong> with the password you just set.
          </p>
          {step.signedIn && (
            <p className="as-note">
              Not on your iPhone? You can <a href="/onboarding" className="as-link">carry on in this browser</a>.
            </p>
          )}
        </AppSheet>
      );
    case "account":
      return (
        <AppSheet>
          <h1>You have an account</h1>
          <p className="as-lead">This browser is signed in as {step.name}.</p>
          <p className="as-lead">Open the Rivolt app and sign in. If a page is still open in the app, close it first.</p>
          <p className="as-note">If it asks how to sign in, choose the way you signed in here.</p>
        </AppSheet>
      );
  }
}

function EmailStep({ badLink, onSent }: { badLink: boolean; onSent: (now: boolean, email: string) => void }) {
  const [email, setEmail] = useState(readSigninEmail);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const res = await backend.requestSignup({ email: email.trim(), ...from });
      onSent(res?.auto_approved === true, email.trim());
    } catch (err) {
      setError(why(err));
      setBusy(false);
    }
  }

  return (
    <AppSheet back>
      {!badLink && <EmailChoice open="create" />}
      <h1>{badLink ? "Get a new link" : "Create your account"}</h1>
      <p className="as-lead">
        {badLink
          ? "This link was used or has expired. We email you a new one to set your password."
          : "Any email works, not only your Rivian one. We email you a link to set a password."}
      </p>
      <form onSubmit={submit}>
        <AppField label="Email" type="email" name="email" autoComplete="email" autoCapitalize="none" required placeholder="you@example.com" value={email} error={error}
          onChange={(v) => { setEmail(v); rememberSigninEmail(v); setError(null); }} />
        <AppButton busy={busy} busyText="Sending…" disabled={!email.trim()}>Email me a sign-up link</AppButton>
      </form>
      {badLink && <p className="as-note">Already have an account? Open the Rivolt app and sign in.</p>}
    </AppSheet>
  );
}

// badLink: opened from a mailed link, so mostly in Safari, where no sign-in of the app is waiting: no Sign in link, it would end nowhere.
function SentStep({ now, email, badLink, again }: { now: boolean; email: string; badLink: boolean; again: () => void }) {
  return (
    <AppSheet>
      <Icon svg={emailIcon} size={44} className="as-art as-done" />
      <h1>{now ? "Check your inbox" : "Request received"}</h1>
      {now ? (
        <>
          <p className="as-lead">We sent a link to <strong>{email}</strong>. Open it to set your password.</p>
          <p className="as-lead">After you set your password, close this page and sign in from the app.</p>
        </>
      ) : (
        <p className="as-lead">We email <strong>{email}</strong> a link as soon as there's room.</p>
      )}
      <p className="as-note" data-signup-have-account>
        No mail? Look in your spam folder. You may already have an account: {badLink ? "open the Rivolt app and sign in." : <EmailSignInLink className="as-link" />}
      </p>
      <p className="as-note">
        <button type="button" className="as-link" onClick={again}>Use another email</button>
      </p>
    </AppSheet>
  );
}

function PasswordStep({ token, email, onDone }: { token: string; email: string; onDone: (signedIn: boolean) => void }) {
  const terms = useDesignPreview("signup_v2"); // off: the app asks for the terms after the sign-in
  const termsVersion = getConfig().termsVersion;
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [shown, setShown] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const good = passwordRules.every((r) => r.test(password)) && password === again && (!terms || ticked);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !good) return;
    setError(null);
    setBusy(true);
    try {
      const res = await backend.signup({ signup_token: token, display_name: name.trim() || undefined, password, ...from });
      if (res.signed_in) {
        // The box ticked here is the account's own acceptance (a failure falls back to the question after the sign-in). The session stays: when
        // the app's sheet shares this browser's sign-in, only a confirm is left there.
        if (terms && termsVersion) await backend.acceptTerms(termsVersion).catch(() => undefined);
      } else {
        // An earlier account must not stay signed in here in place of the new one.
        await backend.logout().catch(() => undefined);
      }
      onDone(res.signed_in === true);
    } catch (err) {
      setError(why(err));
      setBusy(false);
    }
  }

  return (
    <AppSheet>
      <h1>Set your password</h1>
      <p className="as-lead">For your new account <strong>{email}</strong>.</p>
      <form onSubmit={submit}>
        {/* For the password manager: which address the new password belongs to. */}
        <input type="email" name="email" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
        <AppField label="Your name (optional)" type="text" autoComplete="name" value={name} onChange={setName} />
        <AppPassword label="Password" autoComplete="new-password" value={password} shown={shown} onShow={() => setShown(!shown)} onChange={(v) => { setPassword(v); setError(null); }} />
        <ul className="as-rules">
          {passwordRules.map((r) => {
            const ok = r.test(password);
            return (
              <li key={r.id} data-ok={ok}>
                <Icon svg={ok ? doneIcon : ruleOpenIcon} label={ok ? "Met:" : "Not met:"} />
                {r.label}
              </li>
            );
          })}
        </ul>
        <AppPassword label="Password again" autoComplete="new-password" value={again} shown={shown} onChange={setAgain}
          error={again.length > 0 && !password.startsWith(again) ? "The two passwords don't match." : null} />
        {terms && <Terms ticked={ticked} onChange={setTicked} />}
        {error && <p role="alert" className="as-bad">{error}</p>}
        <AppButton busy={busy} busyText="Creating account…" disabled={!good}>Create account</AppButton>
      </form>
    </AppSheet>
  );
}
