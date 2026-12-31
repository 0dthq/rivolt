import type { OIDCProvider } from "../lib/api";
import googleG from "../assets/google-g.png";
import { Icon, emailIcon } from "../icons";

// The Apple logo (the mark Apple's Sign in with Apple guidelines ask for beside "Continue with Apple"; simple-icons, CC0).
const APPLE_LOGO =
  "M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701";

// GitHub's mark (octicons mark-github). Google's G is a picture from its own sign-in assets; both as on the app's first page (internal/api/app_signin_page.go).
const GITHUB_LOGO =
  "M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656";

export const isApple = (p: Pick<OIDCProvider, "name">): boolean => p.name.toLowerCase() === "apple";

const SHAPE = "flex w-full items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition";

// ProviderButton: one "Continue with …" button for an identity provider the server lists. Every provider gets the same width, height and
// type size (Apple's rules ask for equal prominence); Apple's own is white with black text and its logo, outlined so it holds on the
// light theme as well as the dark. The wording is Apple's: "Continue with Apple".
export function ProviderButton({ provider, onClick, disabled }: { provider: OIDCProvider; onClick: () => void; disabled?: boolean }) {
  if (isApple(provider)) {
    return (
      <button
        type="button"
        data-provider="apple"
        onClick={onClick}
        disabled={disabled}
        className={`${SHAPE} border border-neutral-400 bg-white text-black hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" className="shrink-0">
          <path d={APPLE_LOGO} />
        </svg>
        Continue with Apple
      </button>
    );
  }
  return (
    <button
      type="button"
      data-provider={provider.name}
      onClick={onClick}
      disabled={disabled}
      className={`${SHAPE} border border-neutral-800 bg-neutral-900 text-neutral-100 hover:border-emerald-700 hover:bg-neutral-850 disabled:cursor-not-allowed disabled:opacity-40`}
    >
      Continue with {provider.display_name}
    </button>
  );
}

// The email form is our own sign-in server's.
export const isEmail = (p: Pick<OIDCProvider, "name">): boolean => p.name.toLowerCase() === "hydra";

function Mark({ name }: { name: string }) {
  switch (name.toLowerCase()) {
    case "apple":
      return <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="currentColor" className="-mt-[3px] shrink-0"><path d={APPLE_LOGO} /></svg>;
    case "google":
      return <img src={googleG} alt="" width="20" height="20" className="shrink-0" />;
    case "github":
      return <svg aria-hidden="true" viewBox="0 0 16 16" width="20" height="20" fill="currentColor" className="shrink-0"><path d={GITHUB_LOGO} /></svg>;
    case "hydra":
      return <Icon svg={emailIcon} size={20} />;
    default:
      return null;
  }
}

// The same button in the look of the app's sign-in pages (styles/app-sheet.css), with the provider's mark.
export function AppProviderButton({ provider, onClick, disabled }: { provider: OIDCProvider; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" data-provider={provider.name.toLowerCase()} className="as-b" onClick={onClick} disabled={disabled}>
      <Mark name={provider.name} />
      Continue with {provider.display_name}
    </button>
  );
}
