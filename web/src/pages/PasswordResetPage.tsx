import { useEffect, useState, type FormEvent } from "react";
import { useLocation } from "react-router-dom";
import { AppButton, AppField, AppLoading, AppNewPassword, AppSheet, useStepFocus } from "../components/AppSheet";
import { Icon, doneIcon, emailIcon } from "../icons";
import { ApiError, backend } from "../lib/api";
import { rejectedPassword } from "../lib/security";
import { apiMessage } from "../lib/signupForm";
import { useSignupEnabled } from "../lib/config";
import { readSigninEmail, rememberSigninEmail } from "../lib/signinDraft";
import { useSystemTheme } from "../lib/theme";

// "Forgot password?": /reset-password asks for a mail, and the mail opens it again with the link's token after the # (a browser sends that
// part to no server). from=app: the way back is the iPhone app, not this website.
type Step = "checking" | "offline" | "email" | "newlink" | "sent" | "password" | "done";
const gone = (err: unknown) => err instanceof ApiError && err.status === 410;
const RETRY = "That didn't work. Check your connection and try again.";

function why(err: unknown): string {
  if (!(err instanceof ApiError)) return RETRY;
  const body = (err.body ?? {}) as { error?: string; reason_code?: string };
  if (body.error === "password_rejected") return rejectedPassword(null, body.reason_code);
  if (body.error === "sign_out_incomplete") return "Your new password is set, but signing out your devices didn't finish. Press the button again.";
  return err.status >= 500 ? RETRY : apiMessage(err);
}

// The mailed link opened in the tab that asked for it changes only the part after the #: that starts the page anew.
export default function PasswordResetPage() {
  const { hash } = useLocation();
  return <Reset key={hash} token={hash.slice(1)} />;
}

function Reset({ token }: { token: string }) {
  useSystemTheme(true);
  const { search } = useLocation();
  const app = new URLSearchParams(search).get("from") === "app";
  const signupEnabled = useSignupEnabled();
  const [step, setStep] = useState<Step>(token ? "checking" : "email");
  const [email, setEmail] = useState(readSigninEmail);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useStepFocus(step);

  useEffect(() => {
    if (step !== "checking") return;
    let cancelled = false;
    backend.passwordResetCheck(token).then(
      (r) => {
        if (cancelled) return;
        setEmail(r.email);
        setStep("password");
      },
      (err: unknown) => {
        if (!cancelled) setStep(gone(err) ? "newlink" : "offline");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [step, token]);

  async function run(e: FormEvent, call: () => Promise<unknown>, next: Step) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await call();
      setStep(next);
    } catch (err) {
      if (gone(err)) setStep("newlink");
      else setError(why(err));
    }
    setBusy(false);
  }

  switch (step) {
    case "checking":
      return <AppSheet><AppLoading>Checking your link…</AppLoading></AppSheet>;
    case "offline":
      return (
        <AppSheet>
          <h1>Your link couldn't be checked</h1>
          <p className="as-lead">Check your connection and try again.</p>
          <button type="button" data-main className="as-b" onClick={() => setStep("checking")}>Try again</button>
        </AppSheet>
      );
    case "email":
    case "newlink":
      return (
        <AppSheet back={app}>
          <h1>{step === "email" ? "Forgot your password?" : "Get a new link"}</h1>
          <p className="as-lead">
            {step === "email" ? "We email you a link to set a new one." : "This link was used, was replaced by a newer one, or has expired. We email you a new one."}
          </p>
          <form onSubmit={(e) => run(e, () => backend.passwordResetRequest({ email: email.trim(), ...(app ? { from: "app" as const } : {}) }), "sent")}>
            <AppField label="Email" type="email" name="email" autoComplete="username" autoCapitalize="none" required placeholder="you@example.com" value={email} error={error}
              onChange={(v) => { setEmail(v); rememberSigninEmail(v); setError(null); }} />
            <AppButton busy={busy} busyText="Sending…" disabled={!email.trim()}>Email me a link</AppButton>
          </form>
          {!app && <p className="as-note"><a href="/login" className="as-link">Back to sign in</a></p>}
        </AppSheet>
      );
    case "sent":
      return (
        <AppSheet>
          <Icon svg={emailIcon} size={44} className="as-art as-done" />
          <h1>Check your inbox</h1>
          <p className="as-lead">If <strong>{email.trim()}</strong> has a Rivolt account, we just sent an email to it. The link in it works for 30 minutes.</p>
          {app && <p className="as-lead">After you set your new password, close this page and sign in from the app.</p>}
          <p className="as-note">No mail? Look in your spam folder, or check the address. Still nothing? Write to support@rivolt.dev.</p>
          <p className="as-note"><button type="button" className="as-link" onClick={() => setStep("email")}>Use another email</button></p>
        </AppSheet>
      );
    case "password":
      return (
        <AppSheet>
          <h1>Set a new password</h1>
          <p className="as-lead">For your account <strong>{email}</strong>. This signs you out on every device.</p>
          <form onSubmit={(e) => run(e, () => backend.passwordReset(token, password), "done")}>
            {/* For the password manager: which address the new password belongs to. */}
            <input type="email" name="email" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
            <AppNewPassword onChange={(v) => { setPassword(v); setError(null); }} />
            {error && <p role="alert" className="as-bad">{error}</p>}
            <AppButton busy={busy} busyText="Saving…" disabled={!password}>Set new password</AppButton>
          </form>
        </AppSheet>
      );
    case "done":
      return (
        <AppSheet>
          <Icon svg={doneIcon} size={44} className="as-art as-done" />
          <h1>Your new password is set</h1>
          {app ? (
            <>
              <p className="as-lead">Open the Rivolt app and sign in. If a page is still open in the app, close it first.</p>
              {/* With sign-ups closed there is no "Sign in" to choose, and maybe no "Continue with email". */}
              <p className="as-note">
                {signupEnabled === false ? "Use" : "Tap “Continue with email”, then “Sign in”, and use"} <strong>{email}</strong> with the new password.
              </p>
            </>
          ) : (
            <>
              <p className="as-lead">Sign in as <strong>{email}</strong> with the new password.</p>
              <a href="/login" data-main className="as-b">Sign in</a>
            </>
          )}
        </AppSheet>
      );
  }
}
