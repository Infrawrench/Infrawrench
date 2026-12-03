import { useCallback, useEffect, useState } from "react";
import { useGT } from "gt-react";
import {
  CRYPTO_DISMISSAL_REASON_MAX_LENGTH,
  QUANTUM_STATUSES,
  type CodeCryptoAssetFilters,
  type CodeCryptoAssetListResponse,
  type CodeCryptoAssetRow,
  type CodeCryptoRepository,
  type CodeCryptoRepositoryCreate,
  type CodeCryptoRepositoryListResponse,
  type CodeCryptoScan,
  type CodeCryptoSettings,
  type CodeCryptoSettingsPatch,
  type GithubRepoRef,
  type QuantumStatus,
} from "@infrawrench/client-core";

import { GithubRepoPicker, type GithubRepoOption } from "../issue-filing/github.js";
import { SECONDARY_BUTTON } from "../settings/styles.js";
import {
  STATUS_BADGE_CLASSES,
  errorText,
  formatInstant,
  useCryptoLabels,
  type CryptoLabels,
} from "./labels.js";

/**
 * The GitHub repositories section's transport. A host leaves out what the
 * caller may not do, and the section renders without that control: `scan`,
 * `dismiss` and `restore` need `resources:write`; `manage` (the list of
 * repositories and the settings) needs `org:settings:write`.
 */
export interface CryptoCodeClient {
  repositories(): Promise<CodeCryptoRepositoryListResponse>;
  assets(filters?: CodeCryptoAssetFilters): Promise<CodeCryptoAssetListResponse>;
  /** Ask for a scan of a repository's default branch. Rejects with the server's sentence on a 409. */
  scan?: ((repositoryId: string) => Promise<CodeCryptoRepository>) | undefined;
  dismiss?: ((repositoryId: string, assetKey: string, reason: string) => Promise<void>) | undefined;
  restore?: ((repositoryId: string, assetKey: string) => Promise<void>) | undefined;
  manage?:
    | {
        /** The repositories the organisation's GitHub App installations can see: the picker's options. */
        githubRepos(): Promise<GithubRepoOption[]>;
        add(input: CodeCryptoRepositoryCreate): Promise<CodeCryptoRepository>;
        setEnabled(repositoryId: string, enabled: boolean): Promise<CodeCryptoRepository>;
        remove(repositoryId: string): Promise<void>;
        getSettings(): Promise<CodeCryptoSettings>;
        updateSettings(patch: CodeCryptoSettingsPatch): Promise<CodeCryptoSettings>;
      }
    | undefined;
}

export interface GitHubRepositoriesSectionProps {
  client: CryptoCodeClient;
  /** Open a file on GitHub. */
  openExternal: (url: string) => void;
}

const HEAD = "px-3 py-2 text-left text-xs font-medium text-on-surface-tertiary whitespace-nowrap";
const CELL = "px-3 py-2.5 align-top";
const SELECT =
  "rounded-lg border border-border bg-surface-raised px-2 py-1 text-xs text-on-surface-secondary";
const TEXT_BUTTON =
  "text-xs text-on-surface-tertiary hover:text-on-surface-secondary disabled:opacity-50";
const PILL = "inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium";

/** What a scan left out, as a tooltip: each cap and each skipped reason with its count. */
function scanGaps(scan: CodeCryptoScan): string {
  const skipped = Object.entries(scan.skippedCounts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([reason, count]) => `${reason}: ${count}`);
  return [...scan.capsHit, ...skipped].join("\n");
}

function RepositoryState({ repository }: { repository: CodeCryptoRepository }) {
  const gt = useGT();
  const { lastScan, runningScan } = repository;
  const lines: string[] = [];
  if (!repository.enabled) lines.push(gt("Scanning is off"));
  if (runningScan)
    lines.push(gt("Scanning {commit}…", { commit: runningScan.commitSha.slice(0, 7) }));
  else if (repository.scanRequestedAt) lines.push(gt("Waiting to scan…"));
  if (lastScan) {
    lines.push(
      gt("Scanned {commit} on {when}", {
        commit: lastScan.commitSha.slice(0, 7),
        when: formatInstant(lastScan.finishedAt ?? lastScan.startedAt),
      }),
    );
  } else if (!runningScan && !repository.scanRequestedAt) {
    lines.push(gt("Not scanned yet"));
  }
  return (
    <>
      {lines.map((line) => (
        <span key={line} className="block text-xs text-on-surface-secondary">
          {line}
        </span>
      ))}
      {lastScan && lastScan.capsHit.length > 0 && (
        <span className={`${PILL} mt-1 bg-amber-500/10 text-warning`} title={scanGaps(lastScan)}>
          {gt("Partial scan")}
        </span>
      )}
      {repository.lastError && (
        <span className="block max-w-md break-words text-xs text-danger">
          {repository.lastError}
        </span>
      )}
    </>
  );
}

function AssetTable({
  client,
  repository,
  labels,
  openExternal,
  reloadKey,
  onChanged,
}: {
  client: CryptoCodeClient;
  repository: CodeCryptoRepository;
  labels: CryptoLabels;
  openExternal: (url: string) => void;
  reloadKey: number;
  onChanged: () => void;
}) {
  const gt = useGT();
  const [status, setStatus] = useState<QuantumStatus | "">("");
  const [showDismissed, setShowDismissed] = useState(false);
  const [data, setData] = useState<CodeCryptoAssetListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<readonly string[]>([]);

  useEffect(() => {
    let cancelled = false;
    client
      .assets({
        repositoryId: repository.id,
        status: status || undefined,
        dismissed: showDismissed ? true : undefined,
      })
      .then((answer) => {
        if (cancelled) return;
        setData(answer);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [client, repository.id, status, showDismissed, reloadKey]);

  async function run(key: string, action: () => Promise<void>): Promise<void> {
    setPending((keys) => [...keys, key]);
    setError(null);
    try {
      await action();
      setDismissing(null);
      setReason("");
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending((keys) => keys.filter((k) => k !== key));
    }
  }

  const hasAction = showDismissed ? client.restore !== undefined : client.dismiss !== undefined;

  return (
    <div className="border-t border-border bg-surface-raised/40 px-3 py-3">
      <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
        <select
          aria-label={gt("Filter by status")}
          value={status}
          onChange={(e) => setStatus(e.target.value as QuantumStatus | "")}
          className={SELECT}
        >
          <option value="">{gt("Any status")}</option>
          {QUANTUM_STATUSES.map((s) => (
            <option key={s} value={s}>
              {labels.status(s)}
            </option>
          ))}
        </select>
        <label className="inline-flex items-center gap-1.5 text-xs text-on-surface-secondary">
          <input
            type="checkbox"
            checked={showDismissed}
            onChange={(e) => {
              setShowDismissed(e.target.checked);
              setDismissing(null);
            }}
          />
          {gt("Show dismissed")}
        </label>
      </div>
      {error != null && (
        <p role="alert" className="mb-2 text-xs text-danger">
          {error}
        </p>
      )}
      {data === null && error == null && (
        <p role="status" className="text-sm text-on-surface-faint">
          {gt("Loading…")}
        </p>
      )}
      {data !== null && data.assets.length === 0 && (
        <p className="text-sm text-on-surface-faint">
          {showDismissed
            ? gt("Nothing is dismissed.")
            : status !== ""
              ? gt("Nothing matches these filters.")
              : gt("No public-key cryptography was found in this repository.")}
        </p>
      )}
      {data !== null && data.assets.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={HEAD}>
                  {gt("File")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Algorithm")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Usage")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Status")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Priority")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Source")}
                </th>
                {hasAction && (
                  <th scope="col" className={HEAD}>
                    <span className="sr-only">{gt("Actions")}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {data.assets.map((asset: CodeCryptoAssetRow) => {
                const busy = pending.includes(asset.key);
                const editing = dismissing === asset.key && !asset.dismissal;
                const leaked = asset.detail.leakedPrivateKey === true;
                const match = typeof asset.detail.match === "string" ? asset.detail.match : "";
                return (
                  <tr key={asset.key} className="border-b border-border last:border-b-0">
                    <td className={CELL}>
                      <button
                        type="button"
                        onClick={() => openExternal(asset.url)}
                        className="cursor-pointer break-all text-left font-mono text-xs text-on-surface hover:underline"
                      >
                        {asset.location.kind === "file"
                          ? `${asset.location.path}:${asset.location.line}`
                          : asset.key}
                      </button>
                      {leaked ? (
                        <span className={`${PILL} mt-1 block w-fit bg-red-500/10 text-danger`}>
                          {gt("Private key committed")}
                        </span>
                      ) : (
                        match !== "" && (
                          <span className="block max-w-md truncate font-mono text-[11px] text-on-surface-faint">
                            {match}
                          </span>
                        )
                      )}
                      {asset.dismissal && (
                        <span className="block max-w-md text-xs text-on-surface-faint">
                          {gt("Dismissed {date}", {
                            date: formatInstant(asset.dismissal.dismissedAt),
                          })}
                          {asset.dismissal.dismissedBy
                            ? gt(" by {who}", { who: asset.dismissal.dismissedBy })
                            : ""}
                          {asset.dismissal.reason ? `: ${asset.dismissal.reason}` : ""}
                        </span>
                      )}
                      {editing && (
                        <span className="mt-2 flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            autoFocus
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            maxLength={CRYPTO_DISMISSAL_REASON_MAX_LENGTH}
                            placeholder={gt("Why is this acceptable? (optional)")}
                            aria-label={gt("Reason for dismissing {algorithm}", {
                              algorithm: asset.label,
                            })}
                            className="min-w-56 flex-1 rounded-lg border border-border bg-surface-raised px-2 py-1 text-xs text-on-surface"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const dismiss = client.dismiss;
                              if (dismiss) {
                                void run(asset.key, () =>
                                  dismiss(repository.id, asset.key, reason),
                                );
                              }
                            }}
                            className="rounded-lg border border-border px-2 py-1 text-xs text-on-surface hover:bg-surface-overlay disabled:opacity-50"
                          >
                            {busy ? gt("Dismissing…") : gt("Confirm")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDismissing(null);
                              setReason("");
                            }}
                            className={TEXT_BUTTON}
                          >
                            {gt("Cancel")}
                          </button>
                        </span>
                      )}
                    </td>
                    <td className={`${CELL} whitespace-nowrap font-mono text-xs text-on-surface`}>
                      {asset.label}
                    </td>
                    <td className={`${CELL} whitespace-nowrap text-xs text-on-surface-secondary`}>
                      {labels.usage(asset.usage)}
                    </td>
                    <td className={`${CELL} whitespace-nowrap`}>
                      <span className={`${PILL} ${STATUS_BADGE_CLASSES[asset.status]}`}>
                        {labels.status(asset.status)}
                      </span>
                    </td>
                    <td
                      className={`${CELL} whitespace-nowrap text-xs tabular-nums text-on-surface-secondary`}
                      title={labels.priority(asset.priority)}
                    >
                      {asset.priority}
                    </td>
                    <td className={`${CELL} whitespace-nowrap`}>
                      <span className="rounded-md border border-border px-2 py-0.5 text-xs text-on-surface-tertiary">
                        {labels.source(asset.source)}
                      </span>
                    </td>
                    {hasAction && (
                      <td className={`${CELL} whitespace-nowrap text-right`}>
                        {asset.dismissal ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const restore = client.restore;
                              if (restore) {
                                void run(asset.key, () => restore(repository.id, asset.key));
                              }
                            }}
                            className={TEXT_BUTTON}
                          >
                            {busy ? gt("Restoring…") : gt("Restore")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setDismissing(asset.key);
                              setReason("");
                            }}
                            className={TEXT_BUTTON}
                          >
                            {gt("Dismiss")}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {data.totalCount > data.assets.length && (
            <p className="border-t border-border px-3 py-2 text-xs text-on-surface-faint">
              {gt("Showing {shown} of {total}.", {
                shown: data.assets.length,
                total: data.totalCount,
              })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Quantum readiness for GitHub repositories: the repositories listed for
 * scanning, what the static scanner found on each one's default branch, and
 * the controls a caller's permissions allow. Mounted in `CryptoPanel`'s
 * `githubRepositories` slot by the host.
 *
 * Every asset here is a static finding and is labelled as one. A scan that
 * hit a cap says so on its row. Nothing polls: the section reloads after its
 * own writes and on Refresh, which is how a queued scan's result is read.
 */
export function GitHubRepositoriesSection({
  client,
  openExternal,
}: GitHubRepositoriesSectionProps) {
  const gt = useGT();
  const labels = useCryptoLabels();
  const [list, setList] = useState<CodeCryptoRepositoryListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [options, setOptions] = useState<GithubRepoOption[] | null>(null);
  const [adding, setAdding] = useState<GithubRepoRef | null>(null);
  const [settings, setSettings] = useState<CodeCryptoSettings | null>(null);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  const manage = client.manage;

  useEffect(() => {
    let cancelled = false;
    client
      .repositories()
      .then((answer) => {
        if (cancelled) return;
        setList(answer);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [client, reloadKey]);

  useEffect(() => {
    if (!manage) return;
    let cancelled = false;
    manage
      .githubRepos()
      .then((repos) => {
        if (!cancelled) setOptions(repos);
      })
      .catch(() => {
        if (!cancelled) setOptions([]);
      });
    manage
      .getSettings()
      .then((answer) => {
        if (!cancelled) setSettings(answer);
      })
      .catch(() => {
        // The toggle is simply not shown when the settings cannot be read.
      });
    return () => {
      cancelled = true;
    };
  }, [manage]);

  async function run(key: string, action: () => Promise<unknown>): Promise<void> {
    setBusy(key);
    setActionError(null);
    try {
      await action();
      reload();
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const repositories = list?.repositories ?? [];
  const listed = new Set(repositories.map((r) => r.repo.toLowerCase()));
  const addable = options?.filter((o) => !listed.has(o.fullName.toLowerCase())) ?? null;
  const hasActions = client.scan !== undefined || manage !== undefined;

  return (
    <section className="mb-8">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-on-surface">
          {gt("GitHub repositories")}
          {list !== null && (
            <span className="ml-2 font-normal tabular-nums text-on-surface-faint">
              {repositories.length}
            </span>
          )}
        </h2>
        <button type="button" onClick={reload} className={TEXT_BUTTON}>
          {gt("Refresh")}
        </button>
      </div>

      {error != null && (
        <p role="alert" className="mb-2 text-xs text-danger">
          {list === null
            ? gt("Couldn't load the repositories: {error}", { error })
            : gt("Couldn't refresh; showing the last loaded repositories. {error}", { error })}
        </p>
      )}
      {actionError != null && (
        <p role="alert" className="mb-2 text-xs text-danger">
          {actionError}
        </p>
      )}
      {list === null && error == null && (
        <p role="status" className="text-sm text-on-surface-faint">
          {gt("Loading…")}
        </p>
      )}
      {list !== null && !list.appConfigured && (
        <p className="mb-2 text-sm text-on-surface-faint">
          {gt("This server has no GitHub App, so repositories are not scanned.")}
        </p>
      )}
      {list !== null && repositories.length === 0 && (
        <p className="mb-2 text-sm text-on-surface-faint">{gt("No repository is scanned yet.")}</p>
      )}

      {repositories.length > 0 && (
        <ul className="mb-3 rounded-xl border border-border">
          {repositories.map((repository) => {
            const expanded = open === repository.id;
            const scanBusy = busy === `scan:${repository.id}`;
            const waiting = repository.runningScan !== null || repository.scanRequestedAt !== null;
            return (
              <li key={repository.id} className="border-b border-border last:border-b-0">
                <div className="flex flex-wrap items-start gap-x-6 gap-y-2 px-3 py-2.5">
                  <div className="min-w-48 flex-1">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : repository.id)}
                      className="cursor-pointer text-left font-medium text-on-surface hover:underline"
                    >
                      {repository.repo}
                    </button>
                    {repository.defaultBranch && (
                      <span className="ml-2 font-mono text-xs text-on-surface-faint">
                        {repository.defaultBranch}
                      </span>
                    )}
                    {repository.leakedPrivateKeys > 0 && (
                      <span className={`${PILL} ml-2 bg-red-500/10 text-danger`}>
                        {repository.leakedPrivateKeys === 1
                          ? gt("1 private key committed")
                          : gt("{count} private keys committed", {
                              count: repository.leakedPrivateKeys,
                            })}
                      </span>
                    )}
                  </div>
                  <div className="min-w-48">
                    <RepositoryState repository={repository} />
                  </div>
                  <div className="flex items-center gap-4 text-xs tabular-nums text-on-surface-secondary">
                    <span title={labels.status("vulnerable")}>
                      <span
                        className={`${PILL} ${STATUS_BADGE_CLASSES.vulnerable}`}
                        aria-label={gt("{count} vulnerable", {
                          count: repository.counts.byStatus.vulnerable,
                        })}
                      >
                        {repository.counts.byStatus.vulnerable}
                      </span>
                    </span>
                    <span title={labels.status("unknown")}>
                      <span
                        className={`${PILL} ${STATUS_BADGE_CLASSES.unknown}`}
                        aria-label={gt("{count} unknown", {
                          count: repository.counts.byStatus.unknown,
                        })}
                      >
                        {repository.counts.byStatus.unknown}
                      </span>
                    </span>
                    <span
                      title={gt("Dismissed")}
                      aria-label={gt("{count} dismissed", {
                        count: repository.dismissedCount,
                      })}
                    >
                      {repository.dismissedCount}
                    </span>
                  </div>
                  {hasActions && (
                    <div className="flex items-center gap-3">
                      {client.scan && (
                        <button
                          type="button"
                          disabled={scanBusy || waiting || !repository.enabled}
                          onClick={() => {
                            const scan = client.scan;
                            if (scan) {
                              void run(`scan:${repository.id}`, () => scan(repository.id));
                            }
                          }}
                          className={TEXT_BUTTON}
                        >
                          {scanBusy ? gt("Asking…") : gt("Scan now")}
                        </button>
                      )}
                      {manage && (
                        <>
                          <button
                            type="button"
                            disabled={busy === `enable:${repository.id}`}
                            onClick={() =>
                              void run(`enable:${repository.id}`, () =>
                                manage.setEnabled(repository.id, !repository.enabled),
                              )
                            }
                            className={TEXT_BUTTON}
                          >
                            {repository.enabled ? gt("Turn off") : gt("Turn on")}
                          </button>
                          <button
                            type="button"
                            disabled={busy === `remove:${repository.id}`}
                            onClick={() =>
                              void run(`remove:${repository.id}`, async () => {
                                await manage.remove(repository.id);
                                setOpen((current) => (current === repository.id ? null : current));
                              })
                            }
                            className={TEXT_BUTTON}
                          >
                            {gt("Remove")}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                {expanded && (
                  <AssetTable
                    client={client}
                    repository={repository}
                    labels={labels}
                    openExternal={openExternal}
                    reloadKey={reloadKey}
                    onChanged={reload}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {manage && list?.appConfigured && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="block min-w-[16rem] flex-1">
              <span className="mb-1 block text-xs text-on-surface-tertiary">
                {gt("Add a repository")}
              </span>
              <GithubRepoPicker repos={addable} value={adding} onChange={setAdding} />
            </label>
            <button
              type="button"
              disabled={!adding || busy === "add"}
              onClick={() => {
                if (!adding) return;
                void run("add", async () => {
                  await manage.add({
                    installationId: adding.installationId,
                    repo: adding.fullName,
                  });
                  setAdding(null);
                });
              }}
              className={SECONDARY_BUTTON}
            >
              {busy === "add" ? gt("Adding…") : gt("Scan this repository")}
            </button>
          </div>
          {settings !== null && (
            <label className="inline-flex items-center gap-2 text-sm text-on-surface-secondary">
              <input
                type="checkbox"
                checked={settings.prCheckEnabled}
                disabled={busy === "settings"}
                onChange={(e) => {
                  const prCheckEnabled = e.target.checked;
                  void run("settings", async () => {
                    setSettings(await manage.updateSettings({ prCheckEnabled }));
                  });
                }}
              />
              {gt("Report new RSA or elliptic-curve cryptography in pull request checks")}
            </label>
          )}
        </div>
      )}
    </section>
  );
}
