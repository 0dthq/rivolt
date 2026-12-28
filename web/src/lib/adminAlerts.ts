// How the admin pages treat a firing alert by its severity. "info" is a quiet note: nothing for the owner to do, so
// it is shown but raises no status. Everything else, an unknown or missing severity included, asks for a look.
// A note carries no start time: the alert's stored start moves when Prometheus or Alertmanager restarts.
export type FiringAlert = { name: string; severity: string; since: string; summary?: string };

export const isNote = (a: FiringAlert): boolean => a.severity === "info";
export const isCritical = (a: FiringAlert): boolean => a.severity === "critical" || a.severity === "page";

// Plain words for notes whose own summary is too long for a row; null falls back to the summary.
const FRIENDLY: Record<string, (summary: string) => string | null> = {
  RivoltRivianAccessRefused: (summary) => {
    const n = /access to (\d+) vehicle/.exec(summary)?.[1];
    return n ? `${n} ${n === "1" ? "truck" : "trucks"}: Rivian refuses access` : null;
  },
};

export function noteText(a: FiringAlert): string {
  return FRIENDLY[a.name]?.(a.summary ?? "") ?? (a.summary || a.name);
}
