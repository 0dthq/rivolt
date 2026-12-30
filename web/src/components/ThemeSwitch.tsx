import { originOf, useThemeChoice, useThemeLocked, type ThemeChoice } from "../lib/theme";
import { Icon, themeAutoIcon, themeDarkIcon, themeLightIcon } from "../icons";

// The header's Auto / Light / Dark switch: one tap from every page. Shares useThemeChoice with
// Settings → Appearance, so the two stay in sync. "Auto" is the stored "system" choice.
const OPTIONS: { key: ThemeChoice; label: string; icon: string }[] = [
  { key: "system", label: "Auto", icon: themeAutoIcon },
  { key: "light", label: "Light", icon: themeLightIcon },
  { key: "dark", label: "Dark", icon: themeDarkIcon },
];

export function ThemeSwitch() {
  const [choice, setChoice] = useThemeChoice();
  const locked = useThemeLocked();
  const current = OPTIONS.find((o) => o.key === choice) ?? OPTIONS[0];
  const next = OPTIONS[(OPTIONS.indexOf(current) + 1) % OPTIONS.length];
  // A radio group is one tab stop; the arrow keys move the choice (and the focus) within it.
  const onArrow = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const to = OPTIONS[(OPTIONS.indexOf(current) + step + OPTIONS.length) % OPTIONS.length];
    const group = e.currentTarget.parentElement;
    void setChoice(to.key).then(() =>
      requestAnimationFrame(() => group?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()),
    );
  };
  if (locked) return null;
  return (
    <>
      <div
        role="radiogroup"
        aria-label="Theme"
        data-theme-switch
        className="-my-2 hidden shrink-0 rounded-full border border-neutral-800 bg-neutral-900/60 p-0.5 min-[360px]:inline-flex"
      >
        {OPTIONS.map((o) => (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={choice === o.key}
            aria-label={o.label}
            title={o.label}
            tabIndex={choice === o.key ? 0 : -1}
            onClick={(e) => setChoice(o.key, originOf(e.currentTarget))}
            onKeyDown={onArrow}
            className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
              choice === o.key ? "bg-neutral-700 text-emerald-300" : "text-neutral-400 hover:text-neutral-100"
            }`}
          >
            <Icon svg={o.icon} size={16} />
          </button>
        ))}
      </div>
      {/* Too narrow for three buttons (under 360 px: a small phone with large text, or Safari's aA 300 %): one button that cycles Auto, Light, Dark. */}
      <button
        type="button"
        data-theme-cycle
        aria-label={`Theme: ${current.label}. Switch to ${next.label}`}
        onClick={(e) => setChoice(next.key, originOf(e.currentTarget))}
        className="-my-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neutral-800 text-neutral-300 min-[360px]:hidden"
      >
        <Icon svg={current.icon} size={16} />
      </button>
    </>
  );
}
