/**
 * A branch's versions and the diffs between them, the branch page's state,
 * and what has no repository in its path: the review inbox.
 *
 * Versions are recorded by the repository's Durable Object and copied to
 * Postgres by the queue consumer (`events/versions.ts`); everything here
 * reads those rows, and asks the head repository's reader for the diffs.
 */
import { agentSecretFiles, secretFilesFields } from "./secrets";
import { HttpApiBuilder } from "effect/http-api";
import { CI_AGENT_KIND } from "@infrawrench/client-core";
import {
  type Diff,
  GitApi,
  conflict,
  forbidden,
  notFound,
  unprocessable,
} from "@infrawrench/git-contract";
import { tellChats } from "../../chat/events";
import { pageKeys } from "../../db/branch-pages";
import { decodeCursor, pageSize } from "../../db/cursor";
import { settleAnswered } from "../../db/instructions";
import type { PullRequestWithThread } from "../../db/pulls";
import {
  type VersionRow,
  carryOpenFindings,
  changesSince,
  claimTraceEntries,
  getAgentLink,
  getReviewedMark,
  insertVersion,
  keepLineage,
  openInstructionCount,
  pendingTraceCount,
  reviewInbox,
  setReviewedMark,
  unsettledAnsweredInstructionCount,
  versionsForPull,
} from "../../db/review";
import { type RepoReader, RepoReaderError, type VersionSide } from "../../repo/reader";
import { prepareAgent } from "../../review/trace";
import { pageOr404 } from "../branch-page";
import { type RepoCx, locatorOf, op, repoOp } from "../context";
import { headRepositoryOf, mayProposeTo } from "../repos";
import { iso, isoOrNull, peopleById } from "../views/repositories";
import { branchPageState, versionViews } from "../views/review";

/** The version a path names: a number, or `latest`. */
const versionOr404 = (versions: readonly VersionRow[], selector: string): VersionRow => {
  const found =
    selector === "latest"
      ? versions.at(-1)
      : versions.find((version) => version.number === Number(selector));
  if (!found) throw notFound("No such version");
  return found;
};

const sideOf = (version: VersionRow): VersionSide => ({
  tipOid: version.tipOid,
  baseOid: version.baseOid,
});

/**
 * Where a page's versions are read: its head repository, which has
 * every version's commit (kept by the version's ref) and each one's base (an
 * ancestor of it). A fork that is gone, or that the base's readers may no
 * longer be shown, leaves the base repository, which has the heads it was
 * given.
 */
const versionReader = async (cx: RepoCx, found: PullRequestWithThread): Promise<RepoReader> => {
  const head = await headRepositoryOf(cx, found.pull.headRepositoryId);
  return head && mayProposeTo(cx.repo, head.repo) ? cx.reader(locatorOf(head.repo)) : cx.git;
};

/** What a diff that needs a pruned version's commit answers when nothing reaches it any more. */
const versionPruned = (version: VersionRow) =>
  unprocessable(
    `The commits of v${version.number} are no longer kept: they were removed thirty days after the branch was merged or deleted`,
    "version_pruned",
  );

/**
 * The whole change of a merged page, read from what it was merged as: the
 * merge commit or the squash against its first parent, which is the base
 * branch as the merge found it. Null where that is not one commit's diff (a
 * rebase lands several) or the commit can no longer be read.
 */
const mergedChange = async (
  cx: RepoCx,
  { pull }: PullRequestWithThread,
  options: Parameters<RepoReader["commitDiff"]>[1],
): Promise<Diff | null> => {
  if (pull.mergeCommitOid === null) return null;
  if (pull.mergeMethod !== "merge" && pull.mergeMethod !== "squash") return null;
  try {
    return await cx.git.commitDiff(pull.mergeCommitOid, options);
  } catch (error) {
    if (error instanceof RepoReaderError && error.code === "ref_not_found") return null;
    throw error;
  }
};

export const VersionsHandlers = HttpApiBuilder.group(GitApi, "versions", (handlers) =>
  handlers
    .handle(
      "list",
      repoOp(async (cx, { params }) => {
        const found = await pageOr404(cx, params.branch);
        const [versions, mark] = await Promise.all([
          versionsForPull(found.pull),
          cx.userId ? getReviewedMark(found.pull.issueId, cx.userId) : null,
        ]);
        const latest = versions.at(-1) ?? null;
        return {
          branch: found.pull.headRef,
          versions: await versionViews(found.pull.issueId, versions),
          latest: latest?.number ?? null,
          viewerReviewed:
            mark && latest && mark.lineage === latest.lineage ? mark.versionNumber : null,
        };
      }),
    )
    .handle(
      "get",
      repoOp(async (cx, { params }) => {
        const found = await pageOr404(cx, params.branch);
        const versions = await versionsForPull(found.pull);
        const wanted = versionOr404(versions, params.version);
        // All of them, so `rebased` has the version before to compare with.
        const views = await versionViews(found.pull.issueId, versions);
        return views.find((view) => view.number === wanted.number)!;
      }),
    )
    .handle(
      "diff",
      repoOp(async (cx, { params, query }) => {
        const found = await pageOr404(cx, params.branch);
        const versions = await versionsForPull(found.pull);
        const to = versionOr404(versions, params.version);
        const selector = query.from ?? "base";
        let from: VersionRow | null = null;
        if (selector === "previous") {
          from = versions.find((version) => version.number === to.number - 1) ?? null;
        } else if (selector === "reviewed") {
          const mark = cx.userId ? await getReviewedMark(found.pull.issueId, cx.userId) : null;
          from =
            mark && mark.lineage === to.lineage
              ? (versions.find((version) => version.number === mark.versionNumber) ?? null)
              : null;
          // Reviewed past the version asked for: nothing of it is new to them.
          if (from && from.number > to.number) from = to;
        } else if (selector !== "base") {
          from = versions.find((version) => version.number === Number(selector)) ?? null;
          if (!from) throw unprocessable("There is no such version to compare from");
          if (from.number > to.number) {
            throw unprocessable("The version to compare from comes after the one asked for");
          }
        }
        const reader = await versionReader(cx, found);
        const options = {
          cursor: query.cursor,
          limit: pageSize(query.limit),
          path: query.path,
          context: query.context,
          whitespace: query.whitespace,
        };
        // A pruned version's ref is gone: its commit is read only while something else reaches it.
        const pruned = to.prunedAt !== null || (from !== null && from.prunedAt !== null);
        try {
          const answer = await reader.versionDiff(
            {
              from: from ? sideOf(from) : null,
              to: sideOf(to),
              ...(pruned ? { reachableOnly: true } : {}),
            },
            options,
          );
          return {
            ...answer.diff,
            kind: from ? ("interdiff" as const) : ("whole" as const),
            from: from?.number ?? null,
            to: to.number,
            rebased: answer.rebased,
            exact: answer.exact,
            source: "versions" as const,
          };
        } catch (error) {
          if (!pruned || !(error instanceof RepoReaderError) || error.code !== "ref_not_found") {
            throw error;
          }
        }
        // What was merged is the last version's whole change, and the merge still has it.
        const merged =
          from === null && found.pull.mergedAt !== null && to.tipOid === found.pull.headOid
            ? await mergedChange(cx, found, options)
            : null;
        if (merged === null)
          throw versionPruned(from !== null && from.prunedAt !== null ? from : to);
        return {
          ...merged,
          kind: "whole" as const,
          from: null,
          to: to.number,
          rebased: false,
          exact: true,
          source: "merge" as const,
        };
      }),
    )
    .handle(
      "markReviewed",
      repoOp(async (cx, { params }) => {
        const found = await pageOr404(cx, params.branch);
        const version = versionOr404(await versionsForPull(found.pull), params.version);
        const mark = await setReviewedMark(found.pull.issueId, cx.userId!, version);
        return { version: mark.versionNumber, reviewedAt: iso(mark.reviewedAt) };
      }),
    )
    .handle(
      "branchState",
      repoOp(async (cx, { params }) => {
        const found = await pageOr404(cx, params.branch);
        const listing = agentSecretFiles(cx, found.pull.headOid);
        const state = await branchPageState(cx, found);
        return { ...state, ...(await secretFilesFields(listing)) };
      }),
    )
    .handle(
      "complete",
      repoOp(async (cx, { params, payload }) => {
        const found = await pageOr404(cx, params.branch);
        const { principal } = cx;
        if (principal.kind === "job") {
          // Agent marker tokens are checked by `pageOr404` (`ownPageOnly`).
          // Agent session tokens (`ref`) are held to their own branch here.
          // Plain CI job tokens cannot finish a revision.
          if (principal.agentRef == null && principal.ref == null) {
            throw forbidden("A CI job token cannot finish a branch revision");
          }
          if (
            principal.ref != null &&
            (found.pull.headRepositoryId !== cx.repo.repository.id ||
              principal.ref !== `refs/heads/${found.pull.headRef}`)
          ) {
            throw forbidden("This token finishes revisions on its own branch only");
          }
        }
        const { thread, pull } = found;
        if (thread.state !== "open" || pull.mergedAt !== null) {
          throw unprocessable("This branch page is not open: there is no revision in progress");
        }
        if (pull.headRepositoryId !== cx.repo.repository.id) {
          throw unprocessable("This branch is a fork's: finish the revision on the fork");
        }
        if (!pull.headRefExists) {
          throw unprocessable("This branch page's branch is gone");
        }
        if (pull.headRef === cx.repo.repository.defaultBranch) {
          throw unprocessable("The default branch has no versions");
        }
        if (payload.agent?.kind.trim().toLowerCase() === CI_AGENT_KIND) {
          throw unprocessable(
            `An agent of kind \`${CI_AGENT_KIND}\` is Infrawrench CI's own: name the agent another kind`,
          );
        }

        const [pendingTraces, unsettledInstructions] = await Promise.all([
          pendingTraceCount(cx.repo.repository.id, pull.headRef),
          unsettledAnsweredInstructionCount(pull.issueId),
        ]);
        if (pendingTraces === 0 && unsettledInstructions === 0) {
          throw unprocessable(
            "Nothing is waiting for a version: record a trace or mark an instruction answered first",
          );
        }

        let stored;
        try {
          stored = await cx.git.recordVersionAtHead({
            branch: pull.headRef,
            expectedTipOid: pull.headOid,
          });
        } catch (error) {
          if (error instanceof RepoReaderError) {
            if (error.code === "head_moved") throw conflict(error.message);
            if (error.code === "ref_not_found") {
              throw unprocessable("This branch page's branch is gone");
            }
            if (error.code === "invalid_ref") throw unprocessable(error.message);
          }
          throw error;
        }

        const [existingVersions, linkedAgent] = await Promise.all([
          versionsForPull(pull),
          getAgentLink(pull.issueId),
        ]);
        const prev = existingVersions.at(-1) ?? null;
        let baseOid: string | null = null;
        let commitsCount: number | null = null;
        let additions: number | null = null;
        let deletions: number | null = null;
        let changedFiles: number | null = null;
        if (prev && prev.tipOid === stored.tipOid && prev.targetRef === pull.baseRef) {
          baseOid = prev.baseOid;
          commitsCount = prev.commitsCount;
          additions = prev.additions;
          deletions = prev.deletions;
          changedFiles = prev.changedFiles;
        } else {
          try {
            const comparison = await cx.git.compare({
              base: pull.baseRef,
              head: stored.tipOid,
            });
            baseOid = comparison.mergeBaseOid;
            commitsCount = comparison.ahead;
            additions = comparison.stats.additions;
            deletions = comparison.stats.deletions;
            changedFiles = comparison.stats.filesChanged;
          } catch (error) {
            if (!(error instanceof RepoReaderError)) throw error;
          }
        }

        const agent =
          prepareAgent(payload.agent) ??
          (linkedAgent ? { kind: linkedAgent.kind, name: linkedAgent.displayName } : null);
        // Never older than the entries and instruction answers recorded right before this call.
        const createdAt = new Date(Math.max(stored.at, Date.now()));
        const row = await insertVersion({
          repositoryId: cx.repo.repository.id,
          branch: pull.headRef,
          lineage: stored.lineage,
          number: stored.number,
          tipOid: stored.tipOid,
          baseOid,
          targetRef: pull.baseRef,
          previousOid: stored.previousOid,
          forced: false,
          pusherUserId: cx.userId,
          pusherKind: principal.kind,
          agent,
          pullRequestId: pull.issueId,
          commitsCount,
          additions,
          deletions,
          changedFiles,
          createdAt,
        });
        if (!row) {
          throw conflict("That version was already recorded");
        }
        await keepLineage(cx.repo.repository.id, pull.headRef, row.lineage, row.createdAt);
        const [settledTraces, settled] = await Promise.all([
          claimTraceEntries(row),
          settleAnswered(row),
        ]);
        await carryOpenFindings(pull.issueId, row.number);
        await tellChats(cx.env, {
          pullRequestId: pull.issueId,
          kind: "version_pushed",
          detail: { version: row.number },
          once: `${row.lineage}.${row.number}`,
          byUserId: cx.userId,
          at: row.createdAt,
        });
        const [allVersions, remainingOpenInstructions] = await Promise.all([
          versionsForPull(pull),
          openInstructionCount(pull.issueId),
        ]);
        const views = await versionViews(pull.issueId, allVersions);
        const view = views.find((v) => v.number === row.number)!;
        return {
          version: view,
          settledTraces,
          settledInstructions: settled.length,
          remainingOpenInstructions,
        };
      }),
    ),
);

export const ReviewHandlers = HttpApiBuilder.group(GitApi, "review", (handlers) =>
  handlers.handle(
    "inbox",
    op(async (cx, { query }) => {
      const viewer = await cx.viewer();
      const page = await reviewInbox(
        { ...viewer, userId: cx.userId! },
        { cursor: decodeCursor(query.cursor), limit: pageSize(query.limit) },
      );
      const [person, changes, keys] = await Promise.all([
        peopleById(page.items.map((row) => row.authorUserId)),
        changesSince(
          page.items.map((row) => ({ pullRequestId: row.pullRequestId, at: row.reviewedAt })),
        ),
        pageKeys(page.items.map((row) => ({ issueId: row.pullRequestId }))),
      ]);
      return {
        items: page.items.map((row) => {
          const since = changes.get(row.pullRequestId);
          return {
            repository: {
              id: row.repositoryId,
              owner: row.owner,
              name: row.repositoryName,
              visibility: row.visibility,
            },
            key: keys.get(row.pullRequestId)!,
            number: row.number,
            title: row.title,
            branch: row.branch,
            draft: row.draft,
            author: person(row.authorUserId),
            agent:
              row.agentKind && row.agentName
                ? { kind: row.agentKind, displayName: row.agentName }
                : null,
            latestVersion: row.latestVersion,
            reviewedVersion: row.reviewedVersion,
            waitingSince: isoOrNull(new Date(row.waitingSince))!,
            changes: {
              versions: row.versions,
              comments: since?.comments ?? 0,
              findings: since?.findings ?? 0,
            },
            mustFixOpen: since?.mustFixOpen ?? 0,
          };
        }),
        nextCursor: page.nextCursor,
      };
    }),
  ),
);
