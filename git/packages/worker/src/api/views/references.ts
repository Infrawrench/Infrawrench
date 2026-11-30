/**
 * Threads as a `#12` names them (`ThreadReference`): drawn by the UI with
 * their state and title, offered when someone types `#`, and the issues a
 * branch page's description closes.
 */
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { type ThreadReference, closingNumbers } from "@infrawrench/git-contract";
import { gitIssues, gitPullRequests } from "@infrawrench/server-core/db/schema";
import { pageKeys } from "../../db/branch-pages";
import { db } from "../../db/client";
import { pullRequestsFor } from "../../db/pulls";
import type { IssueRow } from "../../db/threads";
import type { RepoCx } from "../context";

/** The most numbers one lookup answers: a text's `#12`s past these stay plain links. */
export const REFERENCE_LOOKUP_LIMIT = 50;

/** The most threads offered for what someone typed after `#`. */
export const REFERENCE_SEARCH_LIMIT = 8;

/** Thread rows as references, in the order given. */
export const referenceViews = async (rows: readonly IssueRow[]): Promise<ThreadReference[]> => {
  const pulls = await pullRequestsFor(rows.filter((row) => row.isPullRequest).map((row) => row.id));
  const keys = await pageKeys([...pulls.values()]);
  return rows.flatMap((row): ThreadReference[] => {
    const pull = pulls.get(row.id);
    if (row.isPullRequest) {
      const key = pull ? keys.get(pull.issueId) : undefined;
      // A page whose key cannot be worked out names nothing a reader can open.
      if (!pull || key === undefined) return [];
      return [
        {
          number: row.number,
          title: row.title,
          branch: key,
          state: pull.mergedAt ? "merged" : row.state,
          stateReason: null,
          draft: pull.draft,
        },
      ];
    }
    return [
      {
        number: row.number,
        title: row.title,
        branch: null,
        state: row.state,
        stateReason: row.stateReason,
        draft: false,
      },
    ];
  });
};

/** The repository's threads with these numbers; a number that names nothing is left out. */
export const referencesByNumber = async (
  cx: RepoCx,
  numbers: readonly number[],
): Promise<ThreadReference[]> => {
  const wanted = [...new Set(numbers)].slice(0, REFERENCE_LOOKUP_LIMIT);
  if (wanted.length === 0) return [];
  const rows = await db
    .select()
    .from(gitIssues)
    .where(
      and(eq(gitIssues.repositoryId, cx.repo.repository.id), inArray(gitIssues.number, wanted)),
    );
  const byNumber = new Map(rows.map((row) => [row.number, row]));
  return referenceViews(wanted.flatMap((number) => byNumber.get(number) ?? []));
};

/** `%` and `_` are literal in what a person typed. */
const likePattern = (text: string): string => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * The threads someone may mean by what they typed after `#`: a number, words
 * of a title, part of a branch's name. Open ones first, then the most
 * recently updated. Nothing typed offers the newest.
 */
export const searchReferences = async (cx: RepoCx, q: string): Promise<ThreadReference[]> => {
  const text = q.trim().replace(/^#/, "").slice(0, 200);
  const words = text.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  const number = /^\d{1,9}$/.test(text) ? Number(text) : null;
  const matches = words.map(
    (word) =>
      sql`(lower(${gitIssues.title}) like ${likePattern(word)} or lower(coalesce(${gitPullRequests.headRef}, '')) like ${likePattern(word)})`,
  );
  const rows = await db
    .select({ thread: gitIssues })
    .from(gitIssues)
    .leftJoin(gitPullRequests, eq(gitPullRequests.issueId, gitIssues.id))
    .where(
      and(
        eq(gitIssues.repositoryId, cx.repo.repository.id),
        matches.length === 0
          ? undefined
          : number !== null
            ? or(eq(gitIssues.number, number), and(...matches))
            : and(...matches),
      ),
    )
    .orderBy(
      ...(number !== null ? [sql`${gitIssues.number} = ${number} desc`] : []),
      sql`${gitIssues.state} = 'open' desc`,
      desc(gitIssues.updatedAt),
    )
    .limit(REFERENCE_SEARCH_LIMIT);
  return referenceViews(rows.map((row) => row.thread));
};

/** The issues (never pages) a branch page's description closes, in the order it names them. */
export const closedIssues = async (
  cx: RepoCx,
  page: Pick<IssueRow, "body" | "number">,
): Promise<ThreadReference[]> => {
  const numbers = closingNumbers(page.body).filter((number) => number !== page.number);
  const found = await referencesByNumber(cx, numbers);
  return found.filter((reference) => reference.branch === null);
};
