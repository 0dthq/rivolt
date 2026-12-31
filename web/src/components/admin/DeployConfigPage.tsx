import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { agoFrom } from "../../lib/adminFormat";
import { deployConfig, deployView, releaseName, settingRows, type DeployChange, type DeployRelease, type DeployView } from "../../lib/adminDeployConfig";
import { Card, ErrorBox, Spinner } from "../ui";

// Settings › Deploy (/admin/settings/deploy): one line on whether every server part runs the same release with the settings Git gives it,
// what each release changed, and one table of each setting's value, by server part where they differ. Read only: the values live in Git.

export function DeployConfigPage() {
  const q = useQuery({ queryKey: ["admin", "config", "deploy"], queryFn: deployConfig.get, retry: 0 });
  const view = useMemo(() => (q.data ? deployView(q.data) : null), [q.data]);
  const reloading = useRef(false);
  // aria-disabled, not disabled, while it reloads: a disabled button drops keyboard focus. The ref stops a second reload.
  const refresh = () => {
    if (reloading.current || q.isFetching) return;
    reloading.current = true;
    void q.refetch().finally(() => {
      reloading.current = false;
    });
  };
  return (
    <div data-admin-deploy className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          {view && (
            <p data-deploy-headline data-off={view.warnings.length > 0} className={`text-base font-medium ${view.warnings.length ? "text-amber-200" : "text-neutral-100"}`}>
              {view.headline}
            </p>
          )}
        </div>
        <button type="button" aria-disabled={q.isFetching} onClick={refresh} className="rounded-md border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:border-neutral-500 aria-disabled:opacity-40">
          {q.isFetching && !q.isLoading ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {q.isLoading && <Spinner />}
      {q.isError && <ErrorBox title="Couldn't load the deploy config" detail={String((q.error as Error).message)} />}
      {view && view.warnings.length > 0 && (
        <ul data-deploy-warnings className="space-y-1 text-sm text-amber-200">
          {view.warnings.map((w) => (
            <li key={w.text}>{w.text}</li>
          ))}
        </ul>
      )}
      {view && view.columns.length > 0 && <Changes releases={view.releases} from={view.from} />}
      {view && view.columns.length > 0 && <Settings view={view} />}
      {q.data && q.data.reports.length >= q.data.max && <p className="text-xs text-neutral-400">Only the latest {q.data.max} pods are read.</p>}
    </div>
  );
}

const WORDS = { added: "Added", removed: "Removed", changed: "Changed" } as const;

function ChangeList({ changes }: { changes: DeployChange[] }) {
  return (
    <ul className="space-y-1 text-xs text-neutral-200">
      {changes.map((c) => (
        <li key={`${c.name} ${c.kind} ${c.from} ${c.to}`} data-change={c.name}>
          {WORDS[c.kind]} <span className="font-mono">{c.name}</span>
          {c.kind === "changed" ? `: ${c.from} to ${c.to}` : c.kind === "added" ? `: ${c.to}` : ""}
          <span className="text-neutral-400"> ({c.parts.join(", ")})</span>
        </li>
      ))}
    </ul>
  );
}

// Only a release that changed a setting is listed, newest first; past the fifth they sit under one line.
const SHOWN = 5;

const onDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function Release({ release }: { release: DeployRelease }) {
  return (
    <div data-deploy-release className="space-y-1">
      <p className="text-xs text-neutral-400">
        <span className="font-medium text-neutral-200">{releaseName(release.version)}</span>, {release.again ? "changed on " : "first pod started "}
        <time dateTime={release.since} title={new Date(release.since).toLocaleString()}>{release.again ? onDay(release.since) : agoFrom(release.since)}</time>
        {release.again && ", same version"}
      </p>
      <ChangeList changes={release.changes} />
    </div>
  );
}

function Changes({ releases, from }: { releases: DeployRelease[]; from?: string }) {
  const changed = releases.filter((r) => r.changes.length);
  const older = changed.slice(SHOWN);
  return (
    <Card title="What changed">
      <div data-deploy-changes className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
        {!changed.length && <p className="text-xs text-neutral-400">No start-up setting changed{from ? ` since ${onDay(from)}` : ""}. Feature switches aren't listed here.</p>}
        {changed.slice(0, SHOWN).map((r) => (
          <Release key={`${r.version} ${r.since}`} release={r} />
        ))}
        {older.length > 0 && (
          <details>
            <summary className="cursor-pointer text-xs text-neutral-300">Earlier releases</summary>
            <div className="space-y-3 pt-2">
              {older.map((r) => (
                <Release key={`${r.version} ${r.since}`} release={r} />
              ))}
            </div>
          </details>
        )}
        {changed.length > 0 && <p className="text-xs text-neutral-400">Feature switches aren't listed here.</p>}
      </div>
    </Card>
  );
}

function Settings({ view }: { view: DeployView }) {
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState(false);
  const want = search.trim().toLowerCase();
  const all = useMemo(() => settingRows(view), [view]);
  const rows = all.filter((r) => (!only || r.differs || r.off) && (!want || r.name.toLowerCase().includes(want) || r.lines.some((l) => l.text.toLowerCase().includes(want))));
  return (
    <Card title="Settings">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search settings or values"
            aria-label="Search settings or values"
            className="w-full max-w-sm rounded-md border border-neutral-700 bg-transparent px-2 py-1 text-sm text-neutral-200 placeholder:text-neutral-400"
          />
          <label className="flex items-center gap-2 text-xs text-neutral-300">
            <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />
            Only differences
          </label>
        </div>
        <p className="text-xs text-neutral-400">
          Change these in Git (rivolt-infra).
          {view.columns.some((c) => !c.reporting) && " The cloud standby runs no pods; its values come from Git."}
        </p>
        <table data-deploy-table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs">
          <thead className="text-neutral-400">
            <tr>
              <th scope="col" className="w-2/5 py-1 pr-3 font-normal">
                Setting
              </th>
              <th scope="col" className="py-1 font-normal">
                Value
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name} data-var={r.name} className="text-neutral-200">
                <th scope="row" className="border-t border-neutral-800 py-1 pr-3 align-top font-mono font-normal break-words">
                  <SettingName name={r.name} />
                </th>
                <td className="border-t border-neutral-800 py-1 align-top break-words">
                  {r.lines.map((l) => (
                    <div key={`${l.text} ${l.hidden} ${l.off} ${l.git}`} data-line data-off={l.off || undefined} className={l.off ? "text-amber-200" : ""}>
                      <Value text={l.text} hidden={l.hidden} />
                      {l.parts.length > 0 && <span className={l.off ? "" : "text-neutral-400"}> {l.parts.join(", ")}</span>}
                      {l.off && (
                        <span className="ml-1 rounded-md border border-amber-700 px-1.5 text-[10px]">
                          {" "}
                          {l.git === undefined ? "pods differ" : l.git === "" ? "Git sets it" : <>Git says <Pieces text={l.git} /></>}
                        </span>
                      )}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-neutral-400">
          {rows.length} of {all.length} settings.
        </p>
      </div>
    </Card>
  );
}

// SettingName breaks a long name after an underscore.
function SettingName({ name }: { name: string }) {
  const parts = name.split("_");
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>
          <span data-name-part>{i < parts.length - 1 ? `${p}_` : p}</span>
          <wbr />
        </Fragment>
      ))}
    </>
  );
}

// Pieces breaks a long value after a / . or , and not inside a word.
function Pieces({ text }: { text: string }) {
  return (
    <>
      {(text.match(/[^/.,]*[/.,]*/g) ?? []).filter(Boolean).map((piece, i) => (
        <Fragment key={i}>
          <span data-item>{piece}</span>
          <wbr />
        </Fragment>
      ))}
    </>
  );
}

// Value: a list over three lines is folded.
function Value({ text, hidden }: { text: string; hidden: boolean }) {
  const list = !hidden && text.includes(",");
  const box = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const e = box.current;
    if (!list || open || !e) return;
    const measure = () => setLong(e.scrollHeight > e.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(e);
    return () => watch.disconnect();
  }, [list, open, text]);
  if (hidden) return <span className="text-neutral-400">{text}</span>;
  if (!list)
    return (
      <span className="font-mono">
        <Pieces text={text} />
      </span>
    );
  return (
    <span className="block">
      <span ref={box} data-value className={`font-mono ${open ? "block" : "line-clamp-3"}`}>
        <Pieces text={text} />
      </span>
      {long && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-neutral-400 underline">
          {open ? "Show less" : "Show all"}
        </button>
      )}
    </span>
  );
}
