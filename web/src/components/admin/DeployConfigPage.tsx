import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { agoFrom } from "../../lib/adminFormat";
import { cellText, deployConfig, deployView, releaseName, type DeployChange, type DeployRelease, type DeployView } from "../../lib/adminDeployConfig";
import { Card, ErrorBox, Spinner } from "../ui";

// Settings › Deploy (/admin/settings/deploy): one line on whether every server part runs the same release with the settings Git gives it,
// what each release changed, and one table of settings by server part. Read only: the values live in Git.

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
      {view && view.releases.length > 0 && <Changes releases={view.releases} />}
      {view && view.columns.length > 0 && <Settings view={view} />}
      {q.data && q.data.reports.length >= q.data.max && <p className="text-xs text-neutral-400">Only the latest {q.data.max} pods are read.</p>}
    </div>
  );
}

const WORDS = { added: "Added", removed: "Removed", changed: "Changed" } as const;

function ChangeList({ changes }: { changes: DeployChange[] }) {
  if (!changes.length) return <p className="text-xs text-neutral-400">No setting changed.</p>;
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

function Changes({ releases }: { releases: DeployRelease[] }) {
  const [latest, ...older] = releases;
  return (
    <Card title={`What changed in ${releaseName(latest.version)}`}>
      <div data-deploy-changes className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
        <p className="text-xs text-neutral-400">
          First pod started <time dateTime={latest.since} title={new Date(latest.since).toLocaleString()}>{agoFrom(latest.since)}</time>.
        </p>
        <ChangeList changes={latest.changes} />
        {older.map((r) => (
          <details key={r.version}>
            <summary className="cursor-pointer text-xs text-neutral-300">
              {releaseName(r.version)}: {r.changes.length === 1 ? "1 change" : `${r.changes.length} changes`}
            </summary>
            <div className="pt-1">
              <ChangeList changes={r.changes} />
            </div>
          </details>
        ))}
      </div>
    </Card>
  );
}

function Settings({ view }: { view: DeployView }) {
  const [search, setSearch] = useState("");
  const want = search.trim().toLowerCase();
  const names = view.names.filter((n) => !want || n.toLowerCase().includes(want) || view.columns.some((c) => cellText(c.vars.get(n)).toLowerCase().includes(want)));
  const marked = new Set(view.warnings.filter((w) => w.name).map((w) => `${w.column} ${w.name}`));
  const standby = view.columns.filter((c) => !c.reporting);
  return (
    <Card title="Settings">
      <div className="min-w-0 space-y-2">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search settings or values"
          aria-label="Search settings or values"
          className="w-full max-w-sm rounded-md border border-neutral-700 bg-transparent px-2 py-1 text-sm text-neutral-200 placeholder:text-neutral-400"
        />
        <p className="text-xs text-neutral-400">
          The values live in Git (the Helm values in rivolt-infra); change them there.
          {standby.length > 0 && ` ${standby.map((c) => c.title).join(", ")}: standby, runs no pods, shown as Git gives it.`}
        </p>
        <div role="region" aria-label="Settings by server part" tabIndex={0} className="max-h-[70vh] overflow-auto">
          <table className="w-max min-w-full border-separate border-spacing-0 text-left text-xs">
            <thead className="text-neutral-400">
              <tr>
                <th scope="col" className="sticky left-0 top-0 z-20 w-32 bg-neutral-900 py-1 pr-3 font-normal sm:w-72">Setting</th>
                {view.columns.map((c) => (
                  <th key={c.key} scope="col" data-column={c.key} className="sticky top-0 z-10 bg-neutral-900 py-1 pr-3 font-normal">
                    {c.title}
                    <span className="block text-[10px]">{c.reporting ? (c.pods.length === 1 ? "1 pod" : `${c.pods.length} pods`) : "standby"}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {names.map((name) => (
                <tr key={name} data-var={name} className="text-neutral-200">
                  <th scope="row" className="sticky left-0 z-10 w-32 max-w-32 border-t border-neutral-800 bg-neutral-900 py-1 pr-3 align-top font-mono font-normal [overflow-wrap:anywhere] sm:w-72 sm:max-w-72">
                    {name.replace(/^RIVOLT_/, "")}
                  </th>
                  {view.columns.map((c) => {
                    const v = c.vars.get(name);
                    const off = marked.has(`${c.key} ${name}`);
                    return (
                      <td key={c.key} data-off={off || undefined} className={`max-w-40 sm:max-w-48 border-t border-neutral-800 py-1 pr-3 align-top [overflow-wrap:anywhere] ${off ? "text-amber-200" : ""}`}>
                        {!v ? <span className="text-neutral-500">—</span> : v.value != null ? <span className="font-mono">{v.value}</span> : <span className="text-neutral-400">{cellText(v)}</span>}
                        {off && <span className="ml-1 rounded-full border border-amber-700 px-1.5 text-[10px]">off</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-neutral-400">
          {names.length} of {view.names.length} settings. Names are shown without their RIVOLT_ prefix.
        </p>
      </div>
    </Card>
  );
}
