/**
 * A thread named in text (`#12`), drawn as what it is: its state's glyph and
 * its title, linking to the issue or the branch's page. A branch's page is
 * never shown by its number, only by its title, with its branch in the
 * tooltip.
 */
import { useQuery } from "@tanstack/react-query";
import type { ThreadMention, ThreadReference } from "@infrawrench/git-contract";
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

/** The glyph of a thread that may be in another repository. */
export const mentionKind = (mention: ThreadMention) =>
  mention.branch === null
    ? issueKind(mention.state === "open" ? "open" : "closed", null)
    : pageKind(mention.state, false);

/** Where a thread that may be in another repository is. */
export const mentionHref = (mention: ThreadMention): string => {
  const repo = { owner: mention.repository.owner, repo: mention.repository.name };
  return mention.branch === null
    ? paths.issue(repo, mention.number)
    : paths.branchPage(repo, mention.branch);
};

/**
 * A thread named by a link between threads (one waiting on another): its
 * state's glyph, its title, and, when it is in another repository than
 * `here`, that repository. An issue keeps its number; a branch's page is
 * named by its branch, never its number. `stacked` puts what is beside the
 * title on a line of its own, for a narrow column.
 */
export function ThreadMentionLink({
  here,
  mention,
  stacked = false,
  className = "",
}: {
  here: RepoRef;
  mention: ThreadMention;
  stacked?: boolean;
  className?: string;
}) {
  const elsewhere =
    mention.repository.owner !== here.owner || mention.repository.name !== here.repo;
  const where = elsewhere ? `${mention.repository.owner}/${mention.repository.name}` : "";
  const suffix = mention.branch === null ? `${where}#${mention.number}` : where;
  const title = (
    <AppLink
      href={mentionHref(mention)}
      title={mention.branch ?? undefined}
      className={`min-w-0 truncate font-medium text-on-surface hover:underline ${stacked ? "block" : ""}`}
    >
      {mention.title}
    </AppLink>
  );
  if (stacked) {
    const detail = suffix !== "" ? suffix : (mention.branch ?? "");
    return (
      <span className={`flex min-w-0 items-start gap-1.5 ${className}`}>
        <span className="mt-0.5 shrink-0">
          <ThreadStateIcon kind={mentionKind(mention)} size={12} />
        </span>
        <span className="min-w-0 flex-1">
          {title}
          {detail !== "" ? (
            <span className="block truncate font-mono text-[11px] text-on-surface-muted">
              {detail}
            </span>
          ) : null}
        </span>
      </span>
    );
  }
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 align-middle ${className}`}>
      <ThreadStateIcon kind={mentionKind(mention)} size={12} />
      {title}
      {suffix !== "" ? <span className="shrink-0 text-on-surface-muted">{suffix}</span> : null}
    </span>
  );
}
