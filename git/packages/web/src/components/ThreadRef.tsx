/**
 * A thread named in text (`#12`), drawn as what it is: its state's glyph and
 * its title, linking to the issue or the branch's page. A branch's page is
 * never shown by its number, only by its title, with its branch in the
 * tooltip.
 */
import { useQuery } from "@tanstack/react-query";
import type { ThreadReference } from "@infrawrench/git-contract";
import { queries } from "../api/queries";
import { paths, type RepoRef } from "../lib/paths";
import { AppLink } from "./AppLink";
import { ThreadStateIcon, issueKind, pageKind, threadKindLabel } from "./StatusIcons";

/** How long a text's references are kept before they are asked for again. */
const REFERENCES_STALE_MS = 60_000;

/** The glyph of a referenced thread's state. */
export const referenceKind = (reference: ThreadReference) =>
  reference.branch === null
    ? issueKind(reference.state === "open" ? "open" : "closed", reference.stateReason)
    : pageKind(reference.state, reference.draft);

/** Where a referenced thread is. */
export const referenceHref = (repo: RepoRef, reference: ThreadReference): string =>
  reference.branch === null
    ? paths.issue(repo, reference.number)
    : paths.branchPage(repo, reference.branch);

/**
 * The threads these numbers name, by number: undefined until the answer is
 * in (and when there is nothing to ask), and without the numbers that name
 * nothing.
 */
export function useThreadReferences(
  repo: RepoRef,
  numbers: readonly number[],
): ReadonlyMap<number, ThreadReference> | undefined {
  const answer = useQuery({
    ...queries.issues.references({
      params: { owner: repo.owner, repo: repo.repo },
      query: { numbers: numbers.join(",") },
    }),
    enabled: numbers.length > 0,
    staleTime: REFERENCES_STALE_MS,
    retry: false,
  });
  if (answer.data === undefined) return undefined;
  return new Map(answer.data.items.map((item) => [item.number, item]));
}

/** One referenced thread, inline in text. */
export function ThreadRefChip({ repo, reference }: { repo: RepoRef; reference: ThreadReference }) {
  const kind = referenceKind(reference);
  const tip =
    reference.branch === null
      ? `${threadKindLabel(kind)} #${reference.number}: ${reference.title}`
      : `${threadKindLabel(kind)} ${reference.branch}: ${reference.title}`;
  return (
    <AppLink
      href={referenceHref(repo, reference)}
      title={tip}
      className="thread-ref inline-flex max-w-[min(100%,32rem)] items-center gap-1 rounded border border-border bg-surface-inset px-1.5 align-[-0.2em] leading-[1.45] text-on-surface no-underline hover:border-on-surface-muted"
    >
      <ThreadStateIcon kind={kind} size={12} />
      <span className="min-w-0 truncate font-medium">{reference.title}</span>
      {reference.branch === null ? (
        <span className="shrink-0 text-on-surface-muted">#{reference.number}</span>
      ) : null}
    </AppLink>
  );
}

/**
 * `#12` in rendered text: the chip once the thread is known, a plain link
 * while it is asked for, and plain text when it names nothing here.
 */
export function ThreadRefLink({
  repo,
  number,
  known,
}: {
  repo: RepoRef;
  number: number;
  known: ReadonlyMap<number, ThreadReference> | undefined;
}) {
  if (known === undefined) {
    return <AppLink href={paths.issue(repo, number)}>#{number}</AppLink>;
  }
  const reference = known.get(number);
  if (reference === undefined) return <span>#{number}</span>;
  return <ThreadRefChip repo={repo} reference={reference} />;
}
