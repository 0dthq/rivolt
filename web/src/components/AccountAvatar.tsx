// The account's mark in the header and at the top of Settings: a circle with the first letter of the name the person signed in with, the
// same on the web and in the iPhone app. No picture and no upload. Until the name is known (or when it has no letter or digit) the circle
// shows the plain figure, so the button never jumps or goes empty.
export function accountInitial(name?: string | null): string | null {
  const m = (name ?? "").trim().match(/[\p{L}\p{N}]/u);
  return m ? m[0].toLocaleUpperCase() : null;
}

export function AccountAvatar({ name, size = 32, active = false }: { name?: string | null; size?: number; active?: boolean }) {
  const initial = accountInitial(name);
  return (
    <span
      data-account-avatar
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.44) }}
      className={`flex shrink-0 select-none items-center justify-center rounded-full font-semibold leading-none transition-colors ${
        active
          ? "bg-emerald-500/20 text-emerald-300 ring-2 ring-emerald-500/70"
          : "bg-neutral-800 text-neutral-100 ring-1 ring-neutral-700 group-hover:bg-neutral-700"
      }`}
    >
      {initial ?? (
        <svg width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="8" r="4" />
          <path d="M4 20c0-3.6 3.6-6 8-6s8 2.4 8 6" />
        </svg>
      )}
    </span>
  );
}
