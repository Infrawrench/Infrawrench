import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  GithubLink,
  GithubRepositoryChoice,
  GithubSyncResult,
  GithubSyncStep,
} from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { AppLink, useGo } from "../../components/AppLink";
import { Badge, type BadgeTone } from "../../components/Badge";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/controls";
import { Checkbox, Field, Input, Textarea } from "../../components/forms";
import { Icon } from "../../components/icons";
import { Panel } from "../../components/Panel";
import { RelativeTime } from "../../components/people";
import { SettingsSection } from "../../components/SideNav";
import { EmptyState, InlineError, Loading, QueryView } from "../../components/states";
import { useRepoRef } from "../../layout/RepoLayout";
import { plural } from "../../lib/format";
import { paths } from "../../lib/paths";
import { GITHUB_OUTCOME_TEXT, type GithubOutcome } from "../settings/github";

const patternsOf = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

interface Options {
  syncCode: boolean;
  syncIssues: boolean;
  syncPullRequests: boolean;
  syncStatuses: boolean;
  githubMayUpdateProtected: boolean;
  exclude: string;
}

const DEFAULT_OPTIONS: Options = {
  syncCode: true,
  syncIssues: true,
  syncPullRequests: true,
  syncStatuses: true,
  githubMayUpdateProtected: false,
  exclude: "",
};

function OptionFields({
  options,
  onChange,
}: {
  options: Options;
  onChange: (options: Options) => void;
}) {
  const set = <K extends keyof Options>(key: K, value: Options[K]) =>
    onChange({ ...options, [key]: value });
  return (
    <div className="space-y-2">
      <Checkbox
        label="Branches and tags"
        checked={options.syncCode}
        onChange={(event) => set("syncCode", event.target.checked)}
      />
      <Checkbox
        label="Issues and comments"
        checked={options.syncIssues}
        onChange={(event) => set("syncIssues", event.target.checked)}
      />
      <Checkbox
        label="Pull requests as branch pages"
        checked={options.syncPullRequests}
        onChange={(event) => set("syncPullRequests", event.target.checked)}
      />
      <Checkbox
        label="Commit statuses and check runs"
        checked={options.syncStatuses}
        onChange={(event) => set("syncStatuses", event.target.checked)}
      />
      <Checkbox
        label="Let changes on GitHub move branches protected here"
        checked={options.githubMayUpdateProtected}
        onChange={(event) => set("githubMayUpdateProtected", event.target.checked)}
      />
      <Field
        label="Exclude"
        hint="One pattern a line, such as dependabot/** or refs/tags/nightly-*"
        optional
      >
        {(control) => (
          <Textarea
            {...control}
            rows={3}
            value={options.exclude}
            spellCheck={false}
            onChange={(event) => set("exclude", event.target.value)}
            className="max-w-lg font-mono"
          />
        )}
      </Field>
    </div>
  );
}

const choiceKey = (choice: Pick<GithubRepositoryChoice, "installationId" | "id">): string =>
  `${choice.installationId}:${choice.id}`;

/** Connect first, then pick a repository the person's GitHub account administers. */
function LinkForm({ installUrl }: { installUrl: string | null }) {
  const repo = useRepoRef();
  const go = useGo();
  const connection = useQuery({ ...queries.githubAccount.get(), staleTime: 0 });
  const connected = connection.data?.account != null;
  const choices = useQuery({
    ...queries.githubAccount.repositories(),
    enabled: connected,
    staleTime: 0,
  });
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [options, setOptions] = useState<Options>(DEFAULT_OPTIONS);
  const connect = useMutation({
    mutationFn: async () => {
      const { authorizeUrl } = await api.githubAccount.connect({
        payload: { returnTo: paths.repoSettings(repo, "github") },
      });
      go(authorizeUrl);
    },
  });
  const link = useMutation({
    mutationFn: (choice: GithubRepositoryChoice) =>
      api.githubLink.create({
        params: repo,
        payload: {
          installationId: choice.installationId,
          githubRepositoryId: choice.id,
          syncCode: options.syncCode,
          syncIssues: options.syncIssues,
          syncPullRequests: options.syncPullRequests,
          syncStatuses: options.syncStatuses,
          githubMayUpdateProtected: options.githubMayUpdateProtected,
          exclude: patternsOf(options.exclude),
        },
      }),
    onSuccess: () => void invalidate("githubLink"),
  });
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (choices.data?.repositories ?? []).filter((choice) =>
      `${choice.owner}/${choice.name}`.toLowerCase().includes(needle),
    );
  }, [choices.data, filter]);
  const chosen = shown.find((choice) => choiceKey(choice) === picked) ?? null;

  if (connection.isPending) return <Loading />;
  if (!connected) {
    return (
      <EmptyState
        action={
          <Button variant="primary" busy={connect.isPending} onClick={() => connect.mutate()}>
            Connect GitHub
          </Button>
        }
      >
        Connect your GitHub account to pick a repository
        <InlineError error={connect.error ?? connection.error} />
      </EmptyState>
    );
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (chosen && chosen.admin && !chosen.linked) link.mutate(chosen);
  };
  return (
    <form onSubmit={submit} className="space-y-3 px-3 py-3">
      <Field label="GitHub repository">
        {(control) => (
          <Input
            {...control}
            value={filter}
            placeholder="Filter"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setFilter(event.target.value)}
            className="max-w-sm"
          />
        )}
      </Field>
      <QueryView query={choices}>
        {() =>
          shown.length === 0 ? (
            <p className="text-xs text-on-surface-muted">No repositories</p>
          ) : (
            <ul
              role="listbox"
              aria-label="GitHub repositories"
              className="max-h-64 overflow-y-auto rounded border border-border"
            >
              {shown.map((choice) => {
                const key = choiceKey(choice);
                const disabled = !choice.admin || choice.linked;
                return (
                  <li key={key} className="border-t border-border first:border-t-0">
                    <label
                      className={`flex items-center gap-2 px-2.5 py-1.5 text-xs ${disabled ? "text-on-surface-faint" : "cursor-pointer text-on-surface hover:bg-surface-sunken"}`}
                    >
                      <input
                        type="radio"
                        name="github-repository"
                        value={key}
                        disabled={disabled}
                        checked={picked === key}
                        onChange={() => setPicked(key)}
                        className="accent-[var(--color-accent)]"
                      />
                      <span className="font-mono">
                        {choice.owner}/{choice.name}
                      </span>
                      {choice.private ? <Badge tone="outline">Private</Badge> : null}
                      {choice.linked ? <Badge tone="outline">Linked</Badge> : null}
                      {!choice.admin ? <Badge tone="outline">Not an admin</Badge> : null}
                    </label>
                  </li>
                );
              })}
            </ul>
          )
        }
      </QueryView>
      {installUrl !== null ? (
        <a
          href={installUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-on-surface-secondary hover:underline"
        >
          Add repositories to the GitHub App
          <Icon name="externalLink" size={11} />
        </a>
      ) : null}
      <OptionFields options={options} onChange={setOptions} />
      <div className="flex items-center justify-end gap-2">
        <InlineError error={link.error} />
        <Button
          type="submit"
          variant="primary"
          busy={link.isPending}
          disabled={chosen === null || !chosen.admin || chosen.linked}
        >
          Link
        </Button>
      </div>
    </form>
  );
}

const statusOf = (link: GithubLink): { label: string; tone: BadgeTone } => {
  if (!link.enabled) return { label: "Off", tone: "outline" };
  if (link.running) return { label: "Syncing", tone: "notice" };
  if (link.lastStatus === "error") return { label: "Failed", tone: "danger" };
  if (link.pending) return { label: "Waiting", tone: "outline" };
  if (link.lastStatus === "ok") return { label: "In sync", tone: "success" };
  return { label: "Not run", tone: "outline" };
};

/** What a run under way is doing, as the end of "Syncing …". */
const STEP_TEXT: Record<GithubSyncStep, string> = {
  code: "branches and tags",
  githubThreads: "GitHub's issues and pull requests",
  githubComments: "GitHub's comments",
  localThreads: "issues and branch pages here",
  localComments: "comments here",
  localStatuses: "commit statuses",
};

const summaryOf = (result: GithubSyncResult | null): string | null => {
  if (result === null) return null;
  const parts = [
    result.pulled > 0 ? `${plural(result.pulled, "ref")} from GitHub` : null,
    result.pushed > 0 ? `${plural(result.pushed, "ref")} to GitHub` : null,
    result.issues > 0 ? `${plural(result.issues, "thread")} written` : null,
    result.comments > 0 ? `${plural(result.comments, "comment")}` : null,
    result.statuses > 0 ? `${plural(result.statuses, "status", "statuses")} sent` : null,
    (result.skipped ?? 0) > 0 ? `${plural(result.skipped ?? 0, "item")} GitHub refused` : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? "Nothing to do" : parts.join(", ");
};

function LinkView({ link }: { link: GithubLink }) {
  const repo = useRepoRef();
  const [editing, setEditing] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [options, setOptions] = useState<Options>({
    syncCode: link.syncCode,
    syncIssues: link.syncIssues,
    syncPullRequests: link.syncPullRequests,
    syncStatuses: link.syncStatuses,
    githubMayUpdateProtected: link.githubMayUpdateProtected,
    exclude: link.exclude.join("\n"),
  });
  const done = () => void invalidate("githubLink");
  const sync = useMutation({
    mutationFn: () => api.githubLink.sync({ params: repo }),
    onSuccess: done,
  });
  const toggle = useMutation({
    mutationFn: () => api.githubLink.update({ params: repo, payload: { enabled: !link.enabled } }),
    onSuccess: done,
  });
  const save = useMutation({
    mutationFn: () =>
      api.githubLink.update({
        params: repo,
        payload: {
          syncCode: options.syncCode,
          syncIssues: options.syncIssues,
          syncPullRequests: options.syncPullRequests,
          syncStatuses: options.syncStatuses,
          githubMayUpdateProtected: options.githubMayUpdateProtected,
          exclude: patternsOf(options.exclude),
        },
      }),
    onSuccess: () => {
      setEditing(false);
      done();
    },
  });
  const unlink = useMutation({
    mutationFn: () => api.githubLink.delete({ params: repo }),
    onSuccess: () => {
      setUnlinking(false);
      done();
    },
  });
  const status = statusOf(link);
  const progress = link.running ? link.progress : null;
  const summary = summaryOf(link.lastResult);
  const soFar = progress === null ? null : summaryOf(progress.result);
  // Once a run is past the branches, its own conflicts replace the last run's.
  const conflicts =
    progress !== null && progress.step !== "code"
      ? progress.result.conflicts
      : (link.lastResult?.conflicts ?? []);
  const kept = [
    link.syncCode ? "branches and tags" : null,
    link.syncIssues ? "issues" : null,
    link.syncPullRequests ? "pull requests" : null,
    link.syncStatuses ? "statuses" : null,
  ].filter((part): part is string => part !== null);
  return (
    <Panel>
      <div className="flex flex-wrap items-start gap-3 px-3 py-2.5">
        <Icon name="refresh" size={16} className="mt-0.5 text-on-surface-muted" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="flex flex-wrap items-center gap-2 text-xs font-medium text-on-surface">
            <a
              href={link.url}
              target="_blank"
              rel="noreferrer"
              className="font-mono hover:underline"
            >
              {link.owner}/{link.name}
            </a>
            <Badge tone={status.tone}>{status.label}</Badge>
          </p>
          <p className="text-xs text-on-surface-muted">
            {kept.length === 0 ? "Nothing kept in step" : `Keeps ${kept.join(", ")} in step`}
          </p>
          <p className="text-xs text-on-surface-muted">
            {link.lastSyncedAt === null ? (
              "Never in sync"
            ) : (
              <>
                In sync <RelativeTime iso={link.lastSyncedAt} />
              </>
            )}
            {summary !== null ? ` · ${summary}` : ""}
            {link.nextAttemptAt !== null ? (
              <>
                {" "}
                · next try <RelativeTime iso={link.nextAttemptAt} />
              </>
            ) : null}
          </p>
          {progress !== null ? (
            <p className="text-xs text-on-surface" aria-live="polite">
              Syncing {STEP_TEXT[progress.step]}, started <RelativeTime iso={progress.startedAt} />
              {soFar !== null && soFar !== "Nothing to do" ? ` · so far ${soFar}` : ""}
            </p>
          ) : null}
          {link.lastError !== null && link.running ? (
            <p className="text-xs text-on-surface-muted">Last try: {link.lastError}</p>
          ) : link.lastError !== null ? (
            <p role="alert" className="text-xs text-danger">
              {link.lastError}
            </p>
          ) : null}
          {conflicts.length > 0 ? (
            <ul className="space-y-0.5 text-xs text-on-surface-muted" aria-label="Conflicts">
              {conflicts.map((entry) => (
                <li key={entry.ref} className="break-words">
                  <span className="font-mono">{entry.ref}</span>: {entry.reason}
                </li>
              ))}
            </ul>
          ) : null}
          <InlineError error={sync.error ?? toggle.error} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {link.enabled ? (
            <Button size="sm" busy={sync.isPending} onClick={() => sync.mutate()}>
              Sync now
            </Button>
          ) : null}
          <Button size="sm" onClick={() => setEditing((value) => !value)}>
            Edit
          </Button>
          <Button size="sm" busy={toggle.isPending} onClick={() => toggle.mutate()}>
            {link.enabled ? "Turn off" : "Turn on"}
          </Button>
          <Button size="sm" variant="danger" onClick={() => setUnlinking(true)}>
            Unlink
          </Button>
        </div>
      </div>
      {editing ? (
        <form
          className="space-y-3 border-t border-border px-3 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <OptionFields options={options} onChange={setOptions} />
          <div className="flex items-center justify-end gap-2">
            <InlineError error={save.error} />
            <Button onClick={() => setEditing(false)}>Cancel</Button>
            <Button type="submit" variant="primary" busy={save.isPending}>
              Save
            </Button>
          </div>
        </form>
      ) : null}
      <ConfirmDialog
        open={unlinking}
        onClose={() => setUnlinking(false)}
        title="Unlink from GitHub"
        confirmLabel="Unlink"
        busy={unlink.isPending}
        onConfirm={() => unlink.mutate()}
      >
        <p>
          This repository and <span className="font-mono">{`${link.owner}/${link.name}`}</span> keep
          what they have and stop following each other.
        </p>
        <InlineError error={unlink.error} />
      </ConfirmDialog>
    </Panel>
  );
}

const isBusy = (link: GithubLink | null | undefined): boolean =>
  link != null && link.enabled && (link.running || link.pending);

/** Settings > GitHub: the repository's link to one on GitHub, kept in step both ways. */
export function GithubPage({ outcome }: { outcome?: GithubOutcome }) {
  const repo = useRepoRef();
  const state = useQuery({
    ...queries.githubLink.get({ params: repo }),
    staleTime: 0,
    refetchInterval: (query) => (isBusy(query.state.data?.link) ? 3000 : false),
  });
  const connection = useQuery(queries.githubAccount.get());
  return (
    <SettingsSection title="GitHub">
      {outcome !== undefined && outcome !== "connected" ? (
        <p role="alert" className="text-xs text-danger">
          {GITHUB_OUTCOME_TEXT[outcome]}
        </p>
      ) : null}
      <QueryView query={state}>
        {({ configured, link }) =>
          !configured ? (
            <Panel>
              <EmptyState>GitHub sync is not set up on this site</EmptyState>
            </Panel>
          ) : link !== null ? (
            <LinkView link={link} />
          ) : (
            <Panel>
              <LinkForm installUrl={connection.data?.installUrl ?? null} />
            </Panel>
          )
        }
      </QueryView>
      {state.data?.configured && state.data.link === null && connection.data?.account ? (
        <p className="text-xs text-on-surface-muted">
          Connected as <span className="font-mono">{connection.data.account.login}</span> ·{" "}
          <AppLink href={paths.settings("github")} className="hover:underline">
            Settings
          </AppLink>
        </p>
      ) : null}
    </SettingsSection>
  );
}
