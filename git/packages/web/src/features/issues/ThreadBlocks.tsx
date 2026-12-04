/**
 * What a thread waits on and what waits on it, in the column beside it: an
 * issue's and a branch page's alike, in this repository or another. While a
 * thread it waits on is open, a branch page cannot merge. Someone who may
 * edit (its author, or triage) adds a blocker by `#12`, `owner/name#12`, a
 * branch, or an address, and removes one. A blocker in a repository the
 * reader cannot read is shown as that and nothing more.
 */
import { type FormEvent, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { ThreadBlockLink, ThreadBlocks } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate } from "../../api/queries";
import { Button } from "../../components/Button";
import { Input } from "../../components/forms";
import { Icon } from "../../components/icons";
import { InlineError } from "../../components/states";
import { ThreadMentionLink } from "../../components/ThreadRef";
import { useRepoRef } from "../../layout/RepoLayout";
import { parseBlockerInput } from "./blocker-input";
import { Section } from "./ThreadSidebar";

const refresh = () => {
  void invalidate("issues");
  void invalidate("branches");
};

function LinkRow({
  link,
  onRemove,
  removing,
}: {
  link: ThreadBlockLink;
  onRemove?: (() => void) | undefined;
  removing?: boolean;
}) {
  const repo = useRepoRef();
  return (
    <li className="flex min-w-0 items-start gap-1.5">
      {link.thread !== null ? (
        <ThreadMentionLink here={repo} mention={link.thread} stacked className="flex-1" />
      ) : (
        <span className="inline-flex min-w-0 flex-1 items-center gap-1 text-on-surface-muted">
          <Icon name="lock" size={12} />
          <span className="truncate">An open thread you cannot see</span>
        </span>
      )}
      {onRemove ? (
        <button
          type="button"
          aria-label={
            link.thread !== null ? `Stop waiting on ${link.thread.title}` : "Stop waiting on it"
          }
          disabled={removing}
          onClick={onRemove}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded text-on-surface-muted hover:bg-surface-sunken hover:text-on-surface disabled:opacity-60"
        >
          <Icon name="x" size={12} />
        </button>
      ) : null}
    </li>
  );
}

export function ThreadBlocksSection({ number, blocks }: { number: number; blocks: ThreadBlocks }) {
  const repo = useRepoRef();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const params = { ...repo, number };
  const add = useMutation({
    mutationFn: (payload: NonNullable<ReturnType<typeof parseBlockerInput>>) =>
      api.issues.addBlock({ params, payload }),
    onSuccess: () => {
      setText("");
      setAdding(false);
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (blockId: string) => api.issues.removeBlock({ params: { ...params, blockId } }),
    onSuccess: refresh,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseBlockerInput(text);
    if (parsed === null) {
      setProblem("Write #12, owner/name#12, a branch, or paste a link");
      return;
    }
    setProblem(null);
    add.mutate(parsed);
  };

  return (
    <>
      <Section
        title="Blocked by"
        picker={
          blocks.canEdit ? (
            <button
              type="button"
              aria-label="Add a thread this waits on"
              aria-expanded={adding}
              onClick={() => setAdding((open) => !open)}
              className="inline-flex size-6 items-center justify-center rounded text-on-surface-muted hover:bg-surface-sunken hover:text-on-surface"
            >
              <Icon name="plus" size={13} />
            </button>
          ) : undefined
        }
      >
        {blocks.blockedBy.length === 0 ? (
          "Nothing"
        ) : (
          <ul className="space-y-1">
            {blocks.blockedBy.map((link) => (
              <LinkRow
                key={link.id}
                link={link}
                removing={remove.isPending}
                onRemove={blocks.canEdit ? () => remove.mutate(link.id) : undefined}
              />
            ))}
          </ul>
        )}
        {adding ? (
          <form onSubmit={submit} className="mt-2 space-y-1.5">
            <Input
              autoFocus
              value={text}
              onChange={(event) => setText(event.target.value)}
              aria-label="The thread this waits on"
              placeholder="#12, owner/name#12, a branch or a link"
              className="w-full text-xs"
            />
            <div className="flex gap-1.5">
              <Button size="sm" variant="primary" type="submit" busy={add.isPending}>
                Add
              </Button>
              <Button size="sm" type="button" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : null}
        {problem !== null ? (
          <p role="alert" className="mt-1 text-xs text-danger">
            {problem}
          </p>
        ) : null}
        <InlineError error={add.error ?? remove.error} />
      </Section>
      {blocks.blocking.length > 0 ? (
        <Section title="Blocking">
          <ul className="space-y-1">
            {blocks.blocking.map((link) => (
              <LinkRow key={link.id} link={link} />
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}
