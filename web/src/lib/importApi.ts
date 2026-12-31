import { api, ApiError, type ImportChoices, type ImportEvent, type ImportPreview, type ImportRecord } from "./api";

function importForm(files: File[], c: ImportChoices): FormData {
  const fd = new FormData();
  fd.append("source", c.source);
  fd.append("vehicle_id", c.vehicleID);
  fd.append("tz", c.tz);
  if (c.distanceUnit) fd.append("distance_unit", c.distanceUnit);
  if (c.energyUnit) fd.append("energy_unit", c.energyUnit);
  if (c.packKWh && c.packKWh > 0) fd.append("pack_kwh", String(c.packKWh));
  if (c.vehicle) fd.append("vehicle", c.vehicle);
  if (c.kind) fd.append("kind", c.kind);
  // "_" names are the card's own (the file picked in a ZIP); with no picks yet the server is asked for the columns.
  const picks = Object.entries(c.columns ?? {}).filter(([k, v]) => v !== "" && !k.startsWith("_"));
  if (picks.length > 0) fd.append("columns", JSON.stringify(Object.fromEntries(picks.map(([k, v]) => [k, Number(v)]))));
  if (c.entry) fd.append("entry", c.entry);
  for (const f of files) fd.append("file", f, f.name);
  return fd;
}

async function readImportJSON<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep text
  }
  if (!res.ok) {
    const err = new ApiError(res.status, body);
    const ra = Number(res.headers.get("Retry-After"));
    if (ra > 0) err.retryAfter = ra;
    throw err;
  }
  return body as T;
}

type Done = { id?: string; drives: number; charges: number; failed?: string };

// readLines hands each line of a streamed NDJSON body to line, parsed.
async function readLines(body: ReadableStream<Uint8Array>, line: (ev: Record<string, unknown>) => void) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const one = (l: string) => {
    if (!l.trim()) return;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(l);
    } catch {
      return;
    }
    line(ev);
  };
  for (;;) {
    const { value, done: eof } = await reader.read();
    if (value) {
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        one(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    }
    if (eof) break;
  }
  one(buf);
}

// refused is a commit or preview the server turned down before it streamed anything.
async function refused(res: Response): Promise<{ err: ApiError; coded: boolean }> {
  const text = await res.text().catch(() => "");
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON: a gateway page, or a plain-text error
  }
  const coded = !!body && typeof body === "object" && typeof (body as { code?: unknown }).code === "string";
  const err = new ApiError(res.status, body);
  const ra = Number(res.headers.get("Retry-After"));
  if (ra > 0) err.retryAfter = ra;
  return { err, coded };
}

// ElectraFi's files are imported one by one, each its own entry in Imports; a file that fails is taken back by the server and the others
// stay. The result adds them up, and failed says what was left out.
async function electrafiCommit(files: File[], c: ImportChoices, onEvent?: (e: ImportEvent) => void): Promise<Done> {
  const lost = () => new ApiError(500, { error: "The connection dropped.", code: "stopped" });
  let res: Response;
  try {
    res = await fetch("/api/import/electrafi", { method: "POST", body: importForm(files, c) });
  } catch {
    throw lost();
  }
  if (!res.ok) {
    const { err } = await refused(res);
    throw res.status >= 500 ? lost() : err;
  }
  if (!res.body) throw lost();
  let out: Done | null = null;
  let failed = "";
  try {
    await readLines(res.body, (ev) => {
      if (ev.event === "done") {
        const rs = (ev.files ?? []) as { Drives: number; Charges: number }[];
        out = { drives: rs.reduce((n, r) => n + r.Drives, 0), charges: rs.reduce((n, r) => n + r.Charges, 0), failed: String(ev.error ?? "") || undefined };
      } else if (ev.event === "error" && ev.file === undefined) failed = String(ev.error ?? "import failed"); // the server's last word; a file's own error is not
      else if (ev.event === "progress") onEvent?.({ type: "progress", file: String(ev.file ?? ""), rows: Number(ev.rows ?? 0) });
    });
  } catch {
    throw lost();
  }
  if (out) return out;
  if (failed) throw new ApiError(500, { error: failed, code: "file_failed" });
  throw lost();
}

// The history import's calls: only its card needs them, so they are not in lib/api, which every page loads.
export const importApi = {
  // History import. Files are sent twice (preview, then commit); nothing is staged on the server.
  importPreview: async (files: File[], c: ImportChoices): Promise<ImportPreview> => {
    const url = c.source === "electrafi" ? "/api/import/electrafi/preview" : "/api/import/preview";
    const res = await fetch(url, { method: "POST", body: importForm(files, c) });
    return readImportJSON<ImportPreview>(res);
  },
  importCommit: async (files: File[], c: ImportChoices, sha256: string, onEvent?: (e: ImportEvent) => void): Promise<Done> => {
    if (c.source === "electrafi") return electrafiCommit(files, c, onEvent);
    const fd = importForm(files, c);
    fd.append("sha256", sha256);
    // Once the files are sent the server may have started writing, so a lost connection or a gateway error (524) is "stopped", not a plain
    // failure: the caller looks in Imports before suggesting a retry. importID is the id from the stream's first line, when one arrived.
    let importID = "";
    const stopped = (msg: string) => new ApiError(500, { error: msg, code: "stopped", id: importID || undefined });
    let res: Response;
    try {
      res = await fetch("/api/import/commit", { method: "POST", body: fd });
    } catch {
      throw stopped("The connection dropped.");
    }
    if (!res.ok) {
      const r = await refused(res);
      if (res.status >= 500 && !r.coded) throw stopped("The server did not answer.");
      throw r.err;
    }
    if (!res.body) throw new ApiError(500, "no response body");
    let done: { id: string; drives: number; charges: number } | null = null;
    let err: string | null = null;
    try {
      await readLines(res.body, (ev) => {
        if (typeof ev.id === "string") importID = ev.id;
        if (ev.type === "done") done = ev as unknown as { id: string; drives: number; charges: number };
        else if (ev.type === "error") err = String(ev.error ?? "import failed");
        else onEvent?.(ev as unknown as ImportEvent);
      });
    } catch {
      throw stopped("The connection dropped.");
    }
    if (err) throw new ApiError(500, { error: err, code: "stopped", id: importID });
    if (!done) throw stopped("The import stopped before it finished.");
    return done as { id: string; drives: number; charges: number };
  },
  listImports: async () => (await api.get<{ imports: ImportRecord[] }>("/api/imports")).imports ?? [],
  undoImport: (id: string) => api.post<{ drives: number; charges: number }>(`/api/imports/${encodeURIComponent(id)}/undo`, {}),
};
