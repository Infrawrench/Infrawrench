/**
 * One-click bulk setup for two-way GitHub sync across all repositories in an
 * Ombud namespace. Used both right after claiming on `/claim` and directly via
 * `/settings/github?namespace=<ns>&source=<githubOwner>`.
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { GithubBulkLinkResult, GithubRepositoryChoice } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { AppLink, useGo } from "../../components/AppLink";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { Input } from "../../components/forms";
import { Icon } from "../../components/icons";
import { InlineError, Loading } from "../../components/states";
import { paths } from "../../lib/paths";

interface MatchedRepo {
  readonly ombudRepo: string;
  readonly visibility: "public" | "private";
  readonly github: GithubRepositoryChoice | null;
}

/**
 * Match Ombud repository names to reachable GitHub repositories. When `source`
 * is specified, prefers exact matches under that GitHub owner; otherwise uses
 * unique name matches across reachable admin repositories.
 */
export function matchRepositories(
  ombudRepos: ReadonlyArray<{ readonly name: string; readonly visibility: "public" | "private" }>,
  githubChoices: ReadonlyArray<GithubRepositoryChoice>,
  source: string,
): MatchedRepo[] {
  const normalizedSource = source.trim().toLowerCase();
  const byOwnerAndName = new Map<string, GithubRepositoryChoice>();
  const byName = new Map<string, GithubRepositoryChoice[]>();

  for (const choice of githubChoices) {
    byOwnerAndName.set(`${choice.owner.toLowerCase()}/${choice.name.toLowerCase()}`, choice);
    const list = byName.get(choice.name.toLowerCase()) ?? [];
    list.push(choice);
    byName.set(choice.name.toLowerCase(), list);
  }

  return ombudRepos.map((repo) => {
    const lowerName = repo.name.toLowerCase();
    let github: GithubRepositoryChoice | null = null;
    if (normalizedSource !== "") {
      github = byOwnerAndName.get(`${normalizedSource}/${lowerName}`) ?? null;
    } else {
      const candidates = byName.get(lowerName) ?? [];
      const adminCandidates = candidates.filter((c) => c.admin);
      if (adminCandidates.length === 1) {
        github = adminCandidates[0]!;
      } else if (candidates.length === 1) {
        github = candidates[0]!;
      }
    }
    return {
      ombudRepo: repo.name,
      visibility: repo.visibility,
      github,
    };
  });
}

export function BulkGithubSync({
  namespace,
  initialSource,
  onSkip,
  skipLabel = "Open namespace",
}: {
  namespace: string;
  initialSource?: string | undefined;
  onSkip?: (() => void) | undefined;
  skipLabel?: string;
}) {
  const go = useGo();
  const [source, setSource] = useState(initialSource ?? "");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [initializedSelection, setInitializedSelection] = useState(false);
  const [result, setResult] = useState<GithubBulkLinkResult | null>(null);

  const connection = useQuery({ ...queries.githubAccount.get(), staleTime: 0 });
  const connected = connection.data?.account !== null && connection.data?.account !== undefined;

  const ombudRepos = useQuery({
    ...queries.repositoryLists.listForNamespace({
      params: { namespace },
      query: { limit: 100 },
    }),
    staleTime: 0,
  });

  const githubRepos = useQuery({
    ...queries.githubAccount.repositories(),
    enabled: connected,
    staleTime: 0,
  });

  const matches = useMemo(
    () =>
      matchRepositories(ombudRepos.data?.items ?? [], githubRepos.data?.repositories ?? [], source),
    [ombudRepos.data?.items, githubRepos.data?.repositories, source],
  );

  const linkable = useMemo(
    () => matches.filter((m) => m.github !== null && m.github.admin && !m.github.linked),
    [matches],
  );

  // Pre-select all linkable matched repositories once loaded (and whenever source filter changes).
  useEffect(() => {
    if (!connected || !ombudRepos.data || !githubRepos.data) return;
    if (!initializedSelection) {
      setSelected(new Set(linkable.map((m) => m.ombudRepo)));
      setInitializedSelection(true);
    }
  }, [connected, ombudRepos.data, githubRepos.data, initializedSelection, linkable]);

  const connect = useMutation({
    mutationFn: async () => {
      const { authorizeUrl } = await api.githubAccount.connect({
        payload: { returnTo: paths.githubSync(namespace, source.trim() || undefined) },
      });
      go(authorizeUrl);
    },
  });

  const bulkLink = useMutation({
    mutationFn: async () => {
      const items = linkable
        .filter((m) => selected.has(m.ombudRepo) && m.github !== null)
        .map((m) => ({
          repo: m.ombudRepo,
          installationId: m.github!.installationId,
          githubRepositoryId: m.github!.id,
        }));
      return api.githubAccount.bulkLink({
        payload: {
          namespace,
          links: items,
          syncCode: true,
          syncIssues: true,
          syncPullRequests: true,
          syncStatuses: true,
        },
      });
    },
    onSuccess: async (data) => {
      setResult(data);
      await invalidate("githubAccount");
    },
  });

  if (connection.isLoading) return <Loading shape="rows" count={2} />;
  if (connection.data && !connection.data.configured) {
    return (
      <div className="space-y-3 text-xs text-on-surface-muted">
        <p>GitHub sync is not configured on this instance.</p>
        {onSkip ? (
          <Button variant="primary" size="sm" onClick={onSkip}>
            {skipLabel}
          </Button>
        ) : null}
      </div>
    );
  }

  const toggle = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  if (result !== null) {
    return (
      <div className="space-y-3">
        <div className="rounded-lg border border-border bg-surface-raised p-3 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-success">
            <Icon name="check" size={14} />
            <span>
              Two-way GitHub sync enabled for {result.linked.length}{" "}
              {result.linked.length === 1 ? "repository" : "repositories"}
            </span>
          </div>
          <p className="mt-1 text-on-surface-muted">
            Branches, tags, issues, pull requests and commit statuses will now stay in sync both
            ways. Initial sync has started in the background.
          </p>
          {result.alreadyLinked.length > 0 ? (
            <p className="mt-2 text-on-surface-muted">
              Already linked: {result.alreadyLinked.join(", ")}
            </p>
          ) : null}
          {result.skipped.length > 0 ? (
            <ul className="mt-2 space-y-1 text-warning">
              {result.skipped.map((item) => (
                <li key={item.repo}>
                  <span className="font-mono">{item.repo}</span>: {item.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2">
          <AppLink
            href={paths.namespace(namespace)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-medium text-on-accent hover:bg-accent-hover"
          >
            <span>Open {namespace}</span>
            <Icon name="arrowRight" size={12} />
          </AppLink>
        </div>
      </div>
    );
  }

  if (!connected) {
    return (
      <div className="space-y-3">
        <p className="text-xs leading-relaxed text-on-surface-muted">
          Connect your GitHub account once to turn on two-way sync (code, issues, pull requests, and
          CI statuses) for all repositories in{" "}
          <code className="font-mono text-on-surface">{namespace}</code>.
        </p>
        <InlineError error={connect.error} />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            busy={connect.isPending}
            onClick={() => connect.mutate()}
          >
            Connect GitHub to enable sync
          </Button>
          {connection.data?.installUrl ? (
            <a
              href={connection.data.installUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-on-surface-secondary hover:underline"
            >
              <span>Install GitHub App</span>
              <Icon name="externalLink" size={11} />
            </a>
          ) : null}
          {onSkip ? (
            <Button variant="ghost" size="sm" onClick={onSkip}>
              {skipLabel}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  const chosenCount = linkable.filter((m) => selected.has(m.ombudRepo)).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-on-surface-muted">
          Connected as{" "}
          <span className="font-mono font-medium text-on-surface">
            @{connection.data?.account?.login}
          </span>
          . Select repositories to keep in two-way sync with GitHub.
        </p>
        <label className="flex items-center gap-1.5 text-xs text-on-surface-muted">
          <span>GitHub owner:</span>
          <Input
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
              setInitializedSelection(false);
            }}
            placeholder="any"
            spellCheck={false}
            autoComplete="off"
            className="h-7 w-36 font-mono text-xs"
          />
        </label>
      </div>

      {ombudRepos.isLoading || githubRepos.isLoading ? (
        <Loading shape="rows" count={3} />
      ) : (
        <div className="max-h-64 overflow-y-auto rounded-lg border border-border bg-surface-raised">
          {matches.length === 0 ? (
            <p className="p-3 text-xs text-on-surface-muted">
              No repositories found in <span className="font-mono">{namespace}</span> yet.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {matches.map((item) => {
                const canLink = item.github !== null && item.github.admin && !item.github.linked;
                return (
                  <li
                    key={item.ombudRepo}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  >
                    <label className="flex min-w-0 flex-1 items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={canLink && selected.has(item.ombudRepo)}
                        disabled={!canLink}
                        onChange={() => toggle(item.ombudRepo)}
                      />
                      <span className="min-w-0 truncate font-mono text-on-surface">
                        {item.ombudRepo}
                      </span>
                      {item.github ? (
                        <span className="truncate font-mono text-[11px] text-on-surface-muted">
                          &harr; {item.github.owner}/{item.github.name}
                        </span>
                      ) : null}
                    </label>
                    <div className="shrink-0">
                      {item.github === null ? (
                        <Badge tone="neutral">No GitHub match</Badge>
                      ) : item.github.linked ? (
                        <Badge tone="success">Linked</Badge>
                      ) : !item.github.admin ? (
                        <Badge tone="warning">Needs GH admin</Badge>
                      ) : (
                        <Badge tone="notice">Ready</Badge>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {matches.some((m) => m.github === null) && connection.data?.installUrl ? (
        <p className="text-[11px] text-on-surface-muted">
          Missing repositories?{" "}
          <a
            href={connection.data.installUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 text-on-surface-secondary underline"
          >
            Install or grant access on the GitHub App
            <Icon name="externalLink" size={10} />
          </a>{" "}
          then refresh.
        </p>
      ) : null}

      <InlineError error={ombudRepos.error ?? githubRepos.error ?? bulkLink.error} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        {onSkip ? (
          <Button variant="ghost" size="sm" onClick={onSkip}>
            {skipLabel}
          </Button>
        ) : (
          <AppLink
            href={paths.namespace(namespace)}
            className="text-xs text-on-surface-secondary hover:underline"
          >
            Open {namespace}
          </AppLink>
        )}
        <Button
          type="button"
          variant="primary"
          size="sm"
          busy={bulkLink.isPending}
          disabled={chosenCount === 0}
          onClick={() => bulkLink.mutate()}
        >
          Enable two-way sync ({chosenCount})
        </Button>
      </div>
    </div>
  );
}
