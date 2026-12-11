/**
 * "CI failed: fix it or say why not": a branch page on git.infrawrench.com
 * whose checks fail on its head is handed to the agent behind it as a
 * `ci_failure` instruction (`git_instructions`). The agent either fixes the
 * branch and pushes, or decides the failure is not the branch's (a flaky
 * test, an outage, a failure the base has too), records why, and marks the
 * instruction answered without changing anything.
 *
 * Commit statuses are written in two places, the app's CI (`ci/status.ts`
 * `writeGitCommitStatus`) and the forge's status API, and a page's head
 * moves when the forge's queue consumer synchronises a push. Each calls
 * {@link sendFailedChecksToAgents} after its write, like
 * `ready-when-checks-pass.ts`. This module only queues the row; delivery is
 * the forge's (`worker/src/review/instructions.ts` `deliverInstructions`):
 * the forge's own callers deliver at once, and the forge's sweep (every two
 * minutes) delivers what the app queued.
 *
 * - **An option, on by default**: `git_review_settings.ci_failures_to_agent`.
 *   A page with no agent named is left alone: there is nobody to tell.
 * - **Once the head's checks have settled.** Nothing is sent while a check
 *   on the head is still pending, so the agent hears about every failure of
 *   a run in one instruction rather than one per job. Only `failure` sends:
 *   `error` is a check that did not finish (cancelled, not run), which says
 *   nothing about the code; an errored check is listed beside a failure.
 * - **Once per head.** The head is claimed on the pull request row
 *   (`ci_failure_sent_head_oid`, one conditional update), so the many
 *   statuses of one run, or two writers racing, send one instruction.
 * - **The newest head wins.** Sending for a new head withdraws the forge's
 *   own `ci_failure` instructions still open for an older one: the agent
 *   works from what is failing now.
 * - **Settled by itself.** When every check on the head passes, the forge's
 *   open `ci_failure` instructions are answered by the version at the head
 *   when it was pushed after them (the agent's fix), and withdrawn when it
 *   was not (a rerun passed: it was flaky). One a person sent is left for
 *   them.
 *
 * Light on purpose, like the rest of `git/`: the forge's Worker imports it.
 */
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { gitBaseUrl } from "../ci/source.js";
import { db } from "../db/client.js";
import {
  type GitStatusState,
  gitAgentLinks,
  gitBranchVersions,
  gitCommitStatuses,
  gitInstructions,
  gitIssues,
  gitNamespaces,
  gitPullRequests,
  gitRepositories,
  gitReviewSettings,
} from "../db/schema.js";

/** One status on the head, as the instruction names it. */
export interface HeadStatus {
  readonly context: string;
  readonly state: GitStatusState;
  readonly description: string | null;
  readonly targetUrl: string | null;
  readonly ciRunId: string | null;
}

/** What looking at a head's checks came to. */
export type CiChecksVerdict = "none" | "pending" | "passed" | "failed" | "errored";

/**
 * Where a head's checks stand: `pending` while any is, `failed` when one
 * failed, `errored` when none failed but one did not finish, `passed` when
 * every one succeeded, `none` with no checks at all.
 */
export const checksVerdict = (statuses: readonly Pick<HeadStatus, "state">[]): CiChecksVerdict => {
  if (statuses.length === 0) return "none";
  if (statuses.some((status) => status.state === "pending")) return "pending";
  if (statuses.some((status) => status.state === "failure")) return "failed";
  if (statuses.some((status) => status.state === "error")) return "errored";
  return "passed";
};

/** The most checks an instruction lists by name. */
export const MAX_LISTED_CHECKS = 30;

const short = (oid: string): string => oid.slice(0, 12);

/** One line of a description, at most `max` characters. */
const oneLine = (text: string, max = 200): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

/** A check's link: the forge's own page of the run behind it, else what its reporter gave. */
const checkLink = (
  status: HeadStatus,
  repository: { readonly owner: string; readonly name: string },
  origin: string,
): string | null => {
  if (status.ciRunId !== null) {
    return `${origin}/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/ci/runs/${encodeURIComponent(status.ciRunId)}`;
  }
  return status.targetUrl !== null && /^https?:\/\//i.test(status.targetUrl)
    ? status.targetUrl
    : null;
};

const checkLine = (
  status: HeadStatus,
  repository: { readonly owner: string; readonly name: string },
  origin: string,
): string => {
  const link = checkLink(status, repository, origin);
  const description = status.description ? `: ${oneLine(status.description)}` : "";
  return `- \`${status.context}\`${description}${link === null ? "" : ` (${link})`}`;
};

const listed = (
  rows: readonly HeadStatus[],
  repository: { readonly owner: string; readonly name: string },
  origin: string,
): string[] => {
  const lines = rows.slice(0, MAX_LISTED_CHECKS).map((row) => checkLine(row, repository, origin));
  if (rows.length > MAX_LISTED_CHECKS) lines.push(`- and ${rows.length - MAX_LISTED_CHECKS} more`);
  return lines;
};

/**
 * What the agent is told about a head's failing checks, and the reviewer's
 * words after it when a person sent it. Null when no check on it failed.
 */
export const ciFailureBody = (
  input: {
    readonly headRef: string;
    readonly headOid: string;
    /** The branch's version at the head, when it has one. */
    readonly versionNumber: number | null;
    readonly repository: { readonly owner: string; readonly name: string };
    readonly statuses: readonly HeadStatus[];
    /** The forge's origin; `GIT_BASE_URL` when left out. */
    readonly origin?: string;
  },
  extra = "",
): string | null => {
  const origin = input.origin ?? gitBaseUrl();
  const failed = input.statuses.filter((status) => status.state === "failure");
  if (failed.length === 0) return null;
  const errored = input.statuses.filter((status) => status.state === "error");
  const at = `${short(input.headOid)}${input.versionNumber === null ? "" : ` (v${input.versionNumber})`}`;
  const runs = [
    ...new Set(
      [...failed, ...errored].map((row) => row.ciRunId).filter((id): id is string => id !== null),
    ),
  ];
  const api = `${origin}/api/repos/${encodeURIComponent(input.repository.owner)}/${encodeURIComponent(input.repository.name)}/ci/runs/`;
  return [
    `Checks failed: ${failed.length === 1 ? "1 check" : `${failed.length} checks`} on \`${input.headRef}\` at ${at}.`,
    `Failed:\n\n${listed(failed, input.repository, origin).join("\n")}`,
    errored.length > 0
      ? `Did not finish (cancelled or not run, which may not be the code):\n\n${listed(errored, input.repository, origin).join("\n")}`
      : "",
    runs.length > 0
      ? `Each run's page has every job's output; \`GET ${api}<run id>\` answers the same as JSON with this machine's Git credential for the forge as a Bearer token. A job's \`::must-fix\` and \`::should-fix\` notes are also in \`list_findings\`.`
      : "",
    [
      "Read the failing output and decide whether this branch caused it:",
      "",
      "- **It did**: fix the code (or the test, when the test is what is wrong), run the failing check locally, and push. Record what you changed and the check passing.",
      "- **It did not** (a flaky test, an outage, a failure the base branch has too): change nothing. Record a `decision` with the root cause saying why it is not this branch's, with the `evidence` (everything of importance you would tell the user in chat), mark this instruction answered, and call `mark_revision_done` so the revision finishes without a push.",
    ].join("\n"),
    extra,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
};

/** An open page of the repository at `sha`, with an agent named. */
interface WatchedPage {
  readonly issueId: string;
  readonly headRef: string;
  readonly headRepositoryId: string | null;
}

/** A repository's `ci_failures_to_agent`: on when it has no settings row. */
export const ciFailuresToAgentEnabled = async (repositoryId: string): Promise<boolean> => {
  const [row] = await db
    .select({ on: gitReviewSettings.ciFailuresToAgent })
    .from(gitReviewSettings)
    .where(eq(gitReviewSettings.repositoryId, repositoryId))
    .limit(1);
  return row?.on ?? true;
};

/** The head's statuses, oldest first. */
export const headStatuses = (repositoryId: string, sha: string): Promise<HeadStatus[]> =>
  db
    .select({
      context: gitCommitStatuses.context,
      state: gitCommitStatuses.state,
      description: gitCommitStatuses.description,
      targetUrl: gitCommitStatuses.targetUrl,
      ciRunId: gitCommitStatuses.ciRunId,
    })
    .from(gitCommitStatuses)
    .where(and(eq(gitCommitStatuses.repositoryId, repositoryId), eq(gitCommitStatuses.sha, sha)))
    .orderBy(gitCommitStatuses.createdAt, gitCommitStatuses.context);

/** The repository's owner and name, for links. */
export const repositoryNames = async (
  repositoryId: string,
): Promise<{ owner: string; name: string } | null> => {
  const [row] = await db
    .select({ owner: gitNamespaces.slug, name: gitRepositories.name })
    .from(gitRepositories)
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
    .where(eq(gitRepositories.id, repositoryId))
    .limit(1);
  return row ?? null;
};

/** The branch's newest version at `sha`, by the page or by its head branch. */
export const versionAtHead = async (
  page: WatchedPage,
  sha: string,
): Promise<{ id: string; number: number; createdAt: Date } | null> => {
  const [row] = await db
    .select({
      id: gitBranchVersions.id,
      number: gitBranchVersions.number,
      createdAt: gitBranchVersions.createdAt,
    })
    .from(gitBranchVersions)
    .where(
      and(
        eq(gitBranchVersions.tipOid, sha),
        or(
          eq(gitBranchVersions.pullRequestId, page.issueId),
          page.headRepositoryId === null
            ? undefined
            : and(
                eq(gitBranchVersions.repositoryId, page.headRepositoryId),
                eq(gitBranchVersions.branch, page.headRef),
              ),
        ),
      ),
    )
    .orderBy(desc(gitBranchVersions.createdAt))
    .limit(1);
  return row ?? null;
};

/**
 * Claim sending the failures of `sha` to the page's agent: false when they
 * were sent already, or the head has moved on. One conditional update, so
 * two writers looking at the same head send once.
 */
export const claimCiFailureReport = async (issueId: string, sha: string): Promise<boolean> => {
  const updated = await db
    .update(gitPullRequests)
    .set({ ciFailureSentHeadOid: sha })
    .where(
      and(
        eq(gitPullRequests.issueId, issueId),
        eq(gitPullRequests.headOid, sha),
        sql`${gitPullRequests.ciFailureSentHeadOid} is distinct from ${sha}`,
      ),
    )
    .returning({ issueId: gitPullRequests.issueId });
  return updated.length > 0;
};

/** The forge's own `ci_failure` instructions still with the page's agent. */
const openForgeCiFailures = (issueId: string) =>
  db
    .select({ id: gitInstructions.id, createdAt: gitInstructions.createdAt })
    .from(gitInstructions)
    .where(
      and(
        eq(gitInstructions.pullRequestId, issueId),
        eq(gitInstructions.source, "ci_failure"),
        isNull(gitInstructions.createdByUserId),
        inArray(gitInstructions.status, ["queued", "delivered"]),
      ),
    );

const withdraw = async (ids: readonly string[], at: Date): Promise<void> => {
  if (ids.length === 0) return;
  await db
    .update(gitInstructions)
    .set({ status: "dismissed", dismissedByUserId: null, dismissedAt: at, updatedAt: at })
    .where(
      and(
        inArray(gitInstructions.id, [...ids]),
        inArray(gitInstructions.status, ["queued", "delivered"]),
      ),
    );
};

/** Every check on the page's head passed: the forge's open `ci_failure` instructions are settled. */
const settlePassed = async (page: WatchedPage, sha: string): Promise<void> => {
  const open = await openForgeCiFailures(page.issueId);
  if (open.length === 0) return;
  const version = await versionAtHead(page, sha);
  const at = new Date();
  // Only a version pushed after the failure was sent can be the fix for it.
  const answered = version === null ? [] : open.filter((row) => version.createdAt >= row.createdAt);
  if (version !== null && answered.length > 0) {
    await db
      .update(gitInstructions)
      .set({
        status: "answered",
        answeredInVersionId: version.id,
        answeredInVersionNumber: version.number,
        answeredAt: at,
        deliveredAt: sql`coalesce(${gitInstructions.deliveredAt}, ${at.toISOString()}::timestamp)`,
        updatedAt: at,
      })
      .where(
        and(
          inArray(
            gitInstructions.id,
            answered.map((row) => row.id),
          ),
          inArray(gitInstructions.status, ["queued", "delivered"]),
        ),
      );
  }
  const answeredIds = new Set(answered.map((row) => row.id));
  await withdraw(
    open.filter((row) => !answeredIds.has(row.id)).map((row) => row.id),
    at,
  );
};

/**
 * Look at the checks on `sha` in the repository (a base repository: a
 * fork's page's statuses are its base's) and hand them to the agent of every
 * open page whose head it is, when they have settled and one failed; settle
 * the forge's earlier instructions when they all passed. Returns the pages
 * that got a new instruction, for the caller to deliver
 * (`deliverInstructions`) when it can.
 */
export const sendFailedChecksToAgents = async (
  repositoryId: string,
  sha: string,
): Promise<string[]> => {
  const pages: WatchedPage[] = await db
    .select({
      issueId: gitPullRequests.issueId,
      headRef: gitPullRequests.headRef,
      headRepositoryId: gitPullRequests.headRepositoryId,
    })
    .from(gitPullRequests)
    .innerJoin(gitIssues, eq(gitIssues.id, gitPullRequests.issueId))
    .innerJoin(gitAgentLinks, eq(gitAgentLinks.pullRequestId, gitPullRequests.issueId))
    .where(
      and(
        eq(gitPullRequests.repositoryId, repositoryId),
        eq(gitPullRequests.headOid, sha),
        eq(gitPullRequests.headRefExists, true),
        isNull(gitPullRequests.mergedAt),
        eq(gitIssues.state, "open"),
      ),
    );
  if (pages.length === 0) return [];
  if (!(await ciFailuresToAgentEnabled(repositoryId))) return [];

  const statuses = await headStatuses(repositoryId, sha);
  const verdict = checksVerdict(statuses);
  if (verdict === "passed") {
    for (const page of pages) await settlePassed(page, sha);
    return [];
  }
  if (verdict !== "failed") return [];

  const repository = await repositoryNames(repositoryId);
  if (repository === null) return [];
  const sent: string[] = [];
  for (const page of pages) {
    const version = await versionAtHead(page, sha);
    const body = ciFailureBody({
      headRef: page.headRef,
      headOid: sha,
      versionNumber: version?.number ?? null,
      repository,
      statuses,
    });
    if (body === null) continue;
    const queued = await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(gitPullRequests)
        .set({ ciFailureSentHeadOid: sha })
        .where(
          and(
            eq(gitPullRequests.issueId, page.issueId),
            eq(gitPullRequests.headOid, sha),
            sql`${gitPullRequests.ciFailureSentHeadOid} is distinct from ${sha}`,
          ),
        )
        .returning({ issueId: gitPullRequests.issueId });
      if (!claimed) return false;
      const at = new Date();
      // What an older head failed on is behind the agent now: this one replaces it.
      await tx
        .update(gitInstructions)
        .set({ status: "dismissed", dismissedByUserId: null, dismissedAt: at, updatedAt: at })
        .where(
          and(
            eq(gitInstructions.pullRequestId, page.issueId),
            eq(gitInstructions.source, "ci_failure"),
            isNull(gitInstructions.createdByUserId),
            inArray(gitInstructions.status, ["queued", "delivered"]),
          ),
        );
      await tx.insert(gitInstructions).values({
        id: crypto.randomUUID(),
        repositoryId,
        pullRequestId: page.issueId,
        source: "ci_failure",
        reviewCommentId: null,
        findingId: null,
        body,
        // The forge's own: no person sent it.
        createdByUserId: null,
      });
      return true;
    });
    if (queued) sent.push(page.issueId);
  }
  return sent;
};

/**
 * {@link sendFailedChecksToAgents} for a writer that must not fail because
 * of it (a status is written either way): logs and moves on.
 */
export const sendFailedChecksToAgentsQuietly = async (
  repositoryId: string,
  sha: string,
): Promise<string[]> => {
  try {
    return await sendFailedChecksToAgents(repositoryId, sha);
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown";
    console.warn(`[git] could not send failing checks on ${repositoryId}@${sha}: ${reason}`);
    return [];
  }
};
