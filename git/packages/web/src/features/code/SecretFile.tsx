/**
 * A secret file on the code pages. Its committed blob is a pointer (a whole
 * secret file) or a skeleton whose values are tokens (a structured one); the
 * page shows that, never the pointer's text, and a reader may reveal it.
 *
 * Revealed text lives in the component's state and nowhere else: not in the
 * query cache, not in the address, not in a log. It goes when the view does.
 */
import { useCallback, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { CommitSummary, FileBlob } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate } from "../../api/queries";
import { AppLink } from "../../components/AppLink";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/controls";
import { CodeView } from "../../components/CodeView";
import { Icon } from "../../components/icons";
import { RelativeTime } from "../../components/people";
import { InlineError } from "../../components/states";
import { showBidi } from "../../lib/bidi";
import { languageOfPath } from "../../lib/highlight";
import { paths, type RepoRef } from "../../lib/paths";
import { useReveal } from "../../lib/reveal";
import { shortOid } from "../../lib/format";
import { decodeSecretContent } from "../../lib/secret-files";
import { blobQuery } from "./requests";

/** The lock a listed secret file has beside its name. */
export function SecretMark({ size = 12 }: { size?: number }) {
  return (
    <span role="img" aria-label="Secret file" title="Secret file" className="inline-flex">
      <Icon name="lock" size={size} className="text-on-surface-muted" />
    </span>
  );
}

interface RevealedFile {
  readonly text: string | null;
  readonly purged: boolean;
  readonly missing: boolean;
}

function RevealButton({
  busy,
  onClick,
  label,
}: {
  busy: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <Button size="sm" busy={busy} onClick={onClick} aria-label={label}>
      <Icon name="eye" size={12} />
      Reveal
    </Button>
  );
}

/** The reveal's controls: Reveal, or Hide beside a mark that the text is shown. */
export function RevealControls({
  shown,
  busy,
  onReveal,
  onHide,
  name,
}: {
  shown: boolean;
  busy: boolean;
  onReveal: () => void;
  onHide: () => void;
  name: string;
}) {
  return shown ? (
    <>
      <Badge tone="warning">
        <Icon name="unlock" size={10} />
        Revealed
      </Badge>
      <Button size="sm" variant="ghost" onClick={onHide} aria-label={`Hide ${name}`}>
        Hide
      </Button>
    </>
  ) : (
    <RevealButton busy={busy} onClick={onReveal} label={`Reveal ${name}`} />
  );
}

/**
 * A secret file's body on its page: what it is, its skeleton with each value
 * masked, or its plaintext once revealed. Purged shows to everyone, with
 * nothing to reveal.
 */
export function SecretBlobBody({
  repo,
  blob,
  lastCommit,
}: {
  repo: RepoRef;
  blob: FileBlob;
  lastCommit: CommitSummary | null;
}) {
  const secret = blob.secret!;
  const commit = blob.ref.commitOid;
  const load = useCallback(async (): Promise<RevealedFile> => {
    const answer = await api.secrets.resolve({
      params: repo,
      payload: { commit, paths: [blob.path] },
    });
    const file = answer.files[0];
    return {
      text: file?.content == null ? null : decodeSecretContent(file.content),
      purged: file?.purged ?? false,
      missing: file?.missing ?? false,
    };
  }, [repo.owner, repo.repo, commit, blob.path]);
  const { reveal, show, hide } = useReveal(
    load,
    `${repo.owner}/${repo.repo}:${commit}:${blob.path}`,
  );

  if (secret.purged) {
    return (
      <p className="flex items-center justify-center gap-2 px-4 py-10 text-xs text-on-surface-muted">
        <Icon name="lock" size={14} />
        Purged
      </p>
    );
  }

  const canReveal = secret.readable;
  const shown = reveal.state === "shown" ? reveal.value : null;
  const controls = canReveal ? (
    <RevealControls
      shown={shown !== null}
      busy={reveal.state === "busy"}
      onReveal={show}
      onHide={hide}
      name={blob.name}
    />
  ) : null;
  const failure = reveal.state === "failed" ? <InlineError error={reveal.error} /> : null;

  if (shown !== null) {
    return (
      <>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-on-surface-muted">
          {shown.missing ? <span>Some of it is not stored here</span> : null}
          <span className="flex-1" />
          {controls}
        </div>
        {shown.text === null ? (
          <p className="px-3 py-6 text-center text-xs text-on-surface-muted">
            {shown.purged ? "Purged" : "Nothing of it is stored here"}
          </p>
        ) : shown.text === "" ? (
          <p className="px-3 py-6 text-center text-xs text-on-surface-muted">Empty file</p>
        ) : (
          <CodeView
            text={shown.text}
            language={languageOfPath(blob.path)}
            label={`Contents of ${blob.name}`}
            masked
          />
        )}
      </>
    );
  }

  if (secret.mode === "file") {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-10 text-xs text-on-surface-muted">
        <p className="flex items-center gap-2 font-medium text-on-surface">
          <Icon name="lock" size={14} className="text-on-surface-muted" />
          Secret file
        </p>
        {lastCommit !== null ? (
          <p className="flex max-w-full items-center gap-1.5">
            <AppLink
              href={paths.commit(repo, lastCommit.oid)}
              className="truncate text-on-surface-secondary hover:underline"
            >
              {showBidi(lastCommit.summary)}
            </AppLink>
            <RelativeTime iso={lastCommit.committer.when} />
          </p>
        ) : null}
        {controls}
        {failure}
      </div>
    );
  }

  return (
    <>
      {controls !== null || failure !== null ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5">
          {failure}
          <span className="flex-1" />
          {controls}
        </div>
      ) : null}
      <CodeView
        text={blob.text ?? ""}
        language={languageOfPath(blob.path)}
        label={`Contents of ${blob.name}`}
        masked
      />
    </>
  );
}

/**
 * A secret file's version in its history: "Purged" once it is, and for an
 * administrator "Purge this version", asked once more before it is done.
 * Nothing for a commit where the path is not a secret file (or not there).
 */
export function SecretVersion({
  repo,
  commitOid,
  path,
  canPurge,
}: {
  repo: RepoRef;
  commitOid: string;
  path: string;
  canPurge: boolean;
}) {
  const blob = useQuery({ ...blobQuery(repo, commitOid, path), retry: false });
  const [confirming, setConfirming] = useState(false);
  const purge = useMutation({
    mutationFn: () => api.secrets.purge({ params: repo, payload: { commit: commitOid, path } }),
    onSuccess: () => {
      setConfirming(false);
      // A purge forgets what other versions share with this one too: every version asks again.
      void invalidate("contents", "blob");
    },
  });
  const secret = blob.data?.secret ?? null;
  if (secret === null) return null;
  if (secret.purged) {
    return (
      <Badge tone="outline">
        <Icon name="lock" size={10} />
        Purged
      </Badge>
    );
  }
  if (!canPurge) return null;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Purge ${name} at ${shortOid(commitOid)}`}
        onClick={() => setConfirming(true)}
      >
        Purge this version
      </Button>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Purge this version"
        confirmLabel="Purge"
        busy={purge.isPending}
        onConfirm={() => purge.mutate()}
      >
        <p>
          Everything <span className="font-mono">{showBidi(path)}</span> holds at{" "}
          <span className="font-mono">{shortOid(commitOid)}</span> is forgotten for good, values
          other versions share with it included. The commit stays.
        </p>
        <InlineError error={purge.error} />
      </ConfirmDialog>
    </>
  );
}
