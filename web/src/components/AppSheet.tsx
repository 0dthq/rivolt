import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import Logo from "./Logo";
import { APP_EMAIL_SIGNIN, APP_EMAIL_SIGNUP, cameFromAppSignIn, rememberAppSheet, useLeaving } from "../lib/appSheet";
import "../styles/app-sheet.css";

// The parts the web pages of the iPhone app's sign-in sheet are made of (styles/app-sheet.css).

export function AppSheet({ children, back = false }: { children: ReactNode; back?: boolean }) {
  return (
    <div className="as">
      <main>
        <div className="as-top">
          <div className="as-brand">
            <Logo size={28} />
            Rivolt
          </div>
          {back && cameFromAppSignIn() && (
            <button type="button" className="as-back" onClick={() => window.history.back()}>
              Back
            </button>
          )}
        </div>
        {children}
      </main>
    </div>
  );
}

const Spin = () => <span className="as-spin" aria-hidden="true" />;

// The link to the email sign-in form. What was typed goes along: the caller keeps it with rememberSigninEmail.
export function EmailSignInLink({ className }: { className?: string }) {
  const [leaving, leave] = useLeaving();
  return (
    <a href={APP_EMAIL_SIGNIN} className={className} aria-busy={leaving} onClick={() => { rememberAppSheet(); leave(); }}>
      {leaving && !className ? <Spin /> : "Sign in"}
    </a>
  );
}

export function EmailChoice({ open }: { open: "create" | "signin" }) {
  return (
    <nav className="as-choice" aria-label="Create account or sign in">
      {open === "create" ? <span aria-current="page">Create account</span> : <a href={APP_EMAIL_SIGNUP}>Create account</a>}
      {open === "signin" ? <span aria-current="page">Sign in</span> : <EmailSignInLink />}
    </nav>
  );
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> & { label: string; onChange: (v: string) => void; error?: string | null };

export function AppField({ label, onChange, error, ...input }: FieldProps) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="as-field">{label}</label>
      <span className="as-in">
        <input {...input} id={id} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined} />
      </span>
      {error && <p role="alert" id={`${id}-e`} className="as-bad">{error}</p>}
    </div>
  );
}

// A password field with its own Show button. Shown is the caller's when two fields go together.
export function AppPassword({ label, value, onChange, error, autoComplete, shown, onShow }: {
  label: string; value: string; onChange: (v: string) => void; error?: string | null; autoComplete: string; shown?: boolean; onShow?: () => void;
}) {
  const id = useId();
  const [own, setOwn] = useState(false);
  const show = shown ?? own;
  return (
    <div>
      <label htmlFor={id} className="as-field">{label}</label>
      <span className="as-in">
        <input id={id} type={show ? "text" : "password"} autoComplete={autoComplete} autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={value}
          onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined} />
        {(shown === undefined || onShow) && (
          <button type="button" onClick={onShow ?? (() => setOwn(!own))}>{show ? "Hide" : "Show"}</button>
        )}
      </span>
      {error && <p role="alert" id={`${id}-e`} className="as-bad">{error}</p>}
    </div>
  );
}

export function AppButton({ busy = false, busyText, children, disabled }: { busy?: boolean; busyText: string; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="submit" data-main className="as-b" disabled={disabled || busy} aria-busy={busy}>
      {busy ? <><Spin />{busyText}</> : children}
    </button>
  );
}

export function AppLoading({ children }: { children: ReactNode }) {
  return <p role="status" className="as-lead flex items-center gap-3"><Spin />{children}</p>;
}
