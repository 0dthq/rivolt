import type { ReactNode } from "react";
import { Icon, chargingSelectedIcon, pluggedInIcon } from "../icons";

// The truck picture with its plug state (a grey plug badge while plugged in and not charging; while power flows (> 0 kW) a soft
// green glow pulsing along the base (about 2 s) and a green bolt badge. Reduced motion keeps the glow, still. The badge is the screen reader's cue.
export function plugLabel(kw: number | null | undefined): string {
  return (kw ?? 0) > 0 ? `Charging, ${Math.round((kw as number) * 10) / 10} kW` : "Plugged in, not charging";
}

export function PlugPicture({ kw, className = "", children }: { kw: number | null | undefined; className?: string; children: ReactNode }) {
  const charging = (kw ?? 0) > 0;
  return (
    <div className={`relative ${className}`} data-testid="plug-picture" data-plug={charging ? "charging" : "plugged"}>
      {children}
      {charging && (
        <span
          aria-hidden="true"
          data-testid="plug-glow"
          className="pointer-events-none absolute inset-x-[12%] bottom-0 h-3 rounded-full bg-emerald-400/50 blur-md motion-safe:animate-pulse"
        />
      )}
      <span
        role="img"
        aria-label={plugLabel(kw)}
        data-testid="plug-badge"
        className={`absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full ${charging ? "bg-emerald-500/20 text-emerald-400" : "bg-neutral-700/60 text-neutral-300"}`}
      >
        <Icon svg={charging ? chargingSelectedIcon : pluggedInIcon} size={16} />
      </span>
    </div>
  );
}
