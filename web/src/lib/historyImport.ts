import { ApiError, type ImportPreview, type ImportSource } from "./api";

// maxFileMB and maxFiles are what the server takes for this source (ElectraFi: 1 GiB a request, any number of files).
export type SourceInfo = { id: ImportSource; label: string; how: string[]; files: string; help: string; accept: string; maxMB: number; maxTotal?: boolean; maxFiles?: number };

// What each source needs, in plain words. The export steps are the source app's own; the help link is its page.
export const SOURCES: SourceInfo[] = [
  {
    id: "electrafi",
    label: "ElectraFi",
    how: ["In ElectraFi, open Settings, Account, Advanced, then Download ElectraFi Data.", "You get CSV files of drives and charges, by month.", "Add all of them here at once. TeslaFi files work too."],
    files: "CSV files, as many as you have",
    help: "/moving-from-electrafi",
    accept: ".csv,text/csv",
    maxMB: 1024,
    maxTotal: true,
  },
  {
    id: "tezlab",
    label: "TezLab",
    how: ["In TezLab, open Settings and choose Export data.", "Download the drives file and the charges file.", "Add both files here."],
    files: "Drives and charges files",
    help: "https://help.tezlabapp.com",
    accept: ".csv,.xlsx,text/csv",
    maxMB: 50,
    maxFiles: 4,
  },
  {
    id: "abrp",
    label: "A Better Routeplanner",
    how: ["In ABRP, open your account and choose Export data.", "Download the trips file.", "Add it here."],
    files: "One file",
    help: "https://abetterrouteplanner.com/help",
    accept: ".csv,.xlsx,text/csv",
    maxMB: 50,
    maxFiles: 4,
  },
  {
    id: "rivnly",
    label: "Rivnly",
    how: ["In Rivnly, open Settings, then Data.", "Export your drives and your charging sessions as CSV.", "Add both files here."],
    files: "Drives and charges files",
    help: "https://rivnly.com",
    accept: ".csv,text/csv",
    maxMB: 50,
    maxFiles: 4,
  },
  {
    id: "csv",
    label: "Other tools (CSV, or a copy as ZIP)",
    how: ["Save your drives or your charges as a CSV file with a header line, or download your copy of your data as a ZIP.", "Add one file, then say which column is which."],
    files: "One CSV or ZIP file",
    help: "",
    accept: ".csv,.zip,text/csv,application/zip",
    maxMB: 50,
    maxFiles: 1,
  },
];

// The Imports list gets the batch's own source name from the server ("tezlab_import"), which is not the id the picker uses.
const BATCH_SOURCE_LABELS: Record<string, string> = {
  tezlab_import: "TezLab",
  abrp_import: "A Better Routeplanner",
  rivnly_import: "Rivnly",
  csv_import: "Your own file",
  electrafi_import: "ElectraFi",
};
export function importSourceLabel(source: string): string {
  return BATCH_SOURCE_LABELS[source] ?? SOURCES.find((s) => s.id === source)?.label ?? source;
}

// limitError says why the chosen files are more than the server takes, "" when they are not.
export function limitError(s: SourceInfo, sizes: number[]): string {
  const max = s.maxMB * 1024 * 1024;
  if (s.maxTotal && sizes.reduce((a, b) => a + b, 0) > max) return "These files are over 1 GB together. Add fewer at a time.";
  if (!s.maxTotal && sizes.some((n) => n > max)) return `A file is over ${s.maxMB} MB.`;
  if (s.maxFiles && sizes.length > s.maxFiles) return `Add at most ${s.maxFiles} files.`;
  return "";
}

export function browserTZ(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function fmtDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const drivesText = (n: number) => plural(n, "drive", "drives");
export const chargesText = (n: number) => plural(n, "charge", "charges");
// "12 drives and 4 charges", without the one there is none of.
export const addedText = (drives: number, charges: number) => [drives ? drivesText(drives) : "", charges ? chargesText(charges) : ""].filter(Boolean).join(" and ");

export function addedSummary(drives: number, charges: number): string {
  return `Added ${drivesText(drives)}, ${chargesText(charges)}.`;
}

// The line under the wizard once an import has finished. The import can be undone from the Imports list while the wizard still shows it, so the
// banner follows the record: "Added" until the record says undone, then "Removed".
export function doneBanner(result: { drives: number; charges: number }, undoneAt?: string): { text: string; undone: boolean } {
  if (undoneAt) return { text: `Removed ${drivesText(result.drives)}, ${chargesText(result.charges)}.`, undone: true };
  return { text: addedSummary(result.drives, result.charges), undone: false };
}

export function undoWarning(drives: number, charges: number): string {
  return `This removes ${drivesText(drives)} and ${chargesText(charges)}. Notes or tags you added to them go too.`;
}

const SKIP_REASONS: Record<string, string> = {
  overlaps_live: "already recorded by your vehicle",
  overlaps_existing: "already in Rivolt",
  unreadable_rows: "rows that could not be read",
};
export function skipLabel(reason: string): string {
  return SKIP_REASONS[reason] ?? reason.replace(/_/g, " ");
}

const WARNINGS: Record<string, string> = {
  brings_back_deleted_history: "This brings back history you deleted earlier.",
  ambiguous_local_times: "Some times fall where the clocks change and could be read two ways.",
  positions_left_out: "Positions in this file are left out.",
};
export function warningText(code: string): string {
  return WARNINGS[code] ?? "";
}

export function previewEmpty(p: ImportPreview): boolean {
  return p.new_drives + p.new_charges === 0;
}

export type ImportFailure = {
  text: string;
  // header: the file's first line, names only (never a row value).
  header?: string[];
  // need: what the file does not say and the person must choose: distance_unit, energy_unit, timezone, vehicle.
  need?: string[];
  vehicles?: string[];
  // importID: the import a stopped commit had started, to look up in Imports.
  importID?: string;
};

// importFailure turns a preview or commit failure into one plain sentence, keyed on the server's code.
export function importFailure(err: unknown): ImportFailure {
  if (!(err instanceof ApiError)) return { text: "Something went wrong. Try again." };
  const b = (err.body && typeof err.body === "object" ? err.body : {}) as { id?: string; code?: string; error?: string; header?: string[]; need?: string[]; vehicles?: string[] };
  switch (b.code) {
    case "need_columns":
      // The picker itself asks; there is nothing wrong to report.
      return { text: "" };
    case "need_choice":
      return { text: "The file does not say everything we need. Choose below.", need: b.need ?? [], vehicles: b.vehicles };
    case "unknown_columns":
      // The server's sentence names the columns the file needs, with example headers.
      return { text: b.error || "We don't recognize this file's columns.", header: b.header };
    case "bad_file":
      // ElectraFi's preview says which file and why.
      return { text: b.error || "We don't recognize this file's columns.", header: b.header };
    case "bad_tz":
      return { text: "We don't know that time zone. Use a name like America/Chicago." };
    case "file_failed":
      return { text: `Nothing was imported. ${b.error ?? ""}`.trim() };
    case "too_many_bad_rows":
      return { text: "Too many rows in this file could not be read, so nothing was imported." };
    case "too_big":
      return { text: `That file is too big. Export a shorter range.` };
    case "preview_stale":
      return { text: "The file changed since the preview. Start again." };
    case "already_imported":
      return { text: "These files were already imported. Undo that import first to import them again." };
    case "rate_limited":
      return { text: "Too many imports just now. Try again in a few minutes." };
    case "in_progress":
      return { text: `Another import of yours is running. Wait for it, then press Import again${err.retryAfter ? ` (about ${err.retryAfter} seconds)` : ""}.` };
    case "busy":
      return { text: err.retryAfter ? `Busy right now. Try again in ${err.retryAfter} seconds.` : "Busy right now. Try again soon." };
    case "stopped":
      return b.id
        ? { text: "The import stopped part way.", importID: b.id }
        : { text: "We lost the connection, so we cannot tell whether the import went through. Trying again is safe: what is already there is not added twice." };
    case "vehicle_not_found":
      return { text: "That vehicle was not found. Pick it again." };
  }
  if (err.status === 404) return { text: "Importing history is not available here." };
  return { text: "Something went wrong. Try again." };
}

// undoUnknown: the undo confirmation when the import's counts are not at hand.
export const undoUnknown = "This removes everything that import added. Notes or tags you added to them go too.";

// Battery at start and end as far as they are known: a missing one is stored as 0 and says nothing.
export function batterySpan(start: number, end: number, between = " to "): string {
  const pct = (v: number) => `${Math.round(v)}%`;
  if (start && end) return `${between === "→" ? Math.round(start) : pct(start)}${between}${pct(end)}`;
  return start ? `from ${pct(start)}` : end ? `to ${pct(end)}` : "";
}
