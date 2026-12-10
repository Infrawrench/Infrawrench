/**
 * The agent behind a branch, starting work from an ask, and a repository's
 * review settings.
 *
 * Starting work makes the branch at the base's commit and opens its page as
 * a draft whose body is the ask. The branch has nothing of its own yet,
 * so the storage records no version for it (`repo/do/versions.ts`); the
 * agent's first push is version 1.
 *
 * Naming an agent can also start it (`review/agent-connect.ts`): a T3 Code
 * thread is launched in the caller's environment, and an Infrawrench agent's
 * link carries where the app starts its session. A T3 Code thread's state is
 * read from its environment when the agent is asked for (`externalRefs`
 * `threadStatus`), and only there: the branch page's state stays a read of
 * Postgres.
 */
import { agentSecretFiles, secretFilesFields } from "./secrets";
import { HttpApiBuilder } from "effect/http-api";
import {
  GitApi,
  REVIEWER_KINDS,
  STATIC_CHECK_KINDS,
  type StaticCheckOptions,
  badRequest,
  conflict,
  isValidRefName,
  ok,
  unprocessable,
} from "@infrawrench/git-contract";
import { principalActor } from "../../auth/principal";
import { listProtectedBranches, protectionFor } from "../../db/policy";
import { createPullRequest } from "../../db/pulls";
import { type IssueRow, getThread } from "../../db/threads";
import {
  type ReviewSettingsValue,
  getAgentLink,
  getReviewSettings,
  removeAgentLink,
  updateAgentLinkRefs,
  updateReviewSettings,
} from "../../db/review";
import { connectAgent, prepareAgent } from "../../review/agent-connect";
import { acceptsReviewPointOptions, allReviewPointOptions } from "../../review/points";
import {
  acceptsStaticCheckOptions,
  enabledStaticChecks,
  isStaticCheckKind,
  staticCheckOptionsOf,
} from "../../static-checks/index";
import { getEnvironment, t3Deps } from "../../t3/environments";
import { T3_REFS, configureThreadModel, threadState } from "../../t3/work";
import { refuseT3 } from "./t3";
import { RepoReaderError } from "../../repo/reader";
import { mintAgentToken } from "../agent-token";
import { pageOr404 } from "../branch-page";
import { repoOp } from "../context";
import { mayPush } from "../protection";
import { noteMentions } from "../thread-edits";
import { pageDetail } from "../views/branch-pages";
import { agentLinkView } from "../views/review";

/** The ask's first line, without Markdown's heading marks, as a title. */
const titleFrom = (ask: string): string => {
  const line =
    ask
      .split("\n")
      .map((each) => each.replace(/^#+\s*/, "").trim())
      .find((each) => each !== "") ?? "Work";
  return line.length > 256 ? `${line.slice(0, 255)}…` : line;
};

/** The most a page's body holds (the contract's `StartWork.ask`). */
const BODY_LIMIT = 262_144;

/**
 * The body of a page started from an issue: the person's ask, or the issue's
 * description when they gave none, and the line that closes the issue when
 * the page merges into the default branch (`closeIssuesClosedBy`). The
 * description is cut, never the line, when the two do not fit.
 */
export const issueAsk = (issue: Pick<IssueRow, "number" | "body">, ask?: string): string => {
  const closing = `Closes #${issue.number}.`;
  const description = (ask ?? issue.body ?? "").trim();
  if (description === "") return closing;
  return `${description.slice(0, BODY_LIMIT - closing.length - 2).trimEnd()}\n\n${closing}`;
};

/** A branch name from a title: `work/add-rate-limits`. */
const branchFrom = (title: string): string => {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return `work/${slug === "" ? "branch" : slug}`;
};

/** Names tried for a generated branch before giving up. */
const NAME_ATTEMPTS = 6;

export const AgentsHandlers = HttpApiBuilder.group(GitApi, "agents", (handlers) =>
  handlers
    .handle(
      "get",
      repoOp(async (cx, { params }) => {
        const found = await pageOr404(cx, params.branch);
        const row = await getAgentLink(found.pull.issueId);
        if (!row) return { agent: null };
        const agent = await agentLinkView(row);
        // What a T3 Code thread is doing, asked of its environment and kept a few
        // seconds. Only for somebody signed in: a visitor to a public repository
        // does not get to make this site call a person's machine.
        const live =
          row.kind === "t3" && cx.userId !== null
            ? await threadState(cx.env, row.pullRequestId)
            : null;
        if (live === null) return { agent };
        const refs: Record<string, string> = {
          ...agent.externalRefs,
          [T3_REFS.threadStatus]: live.status,
        };
        if (live.error !== null) refs[T3_REFS.threadError] = live.error;
        // Reflect a model change made directly in T3 Code, or a linked thread's model.
        if (
          live.providerId !== null &&
          live.modelId !== null &&
          (refs[T3_REFS.modelProvider] !== live.providerId || refs[T3_REFS.model] !== live.modelId)
        ) {
          refs[T3_REFS.modelProvider] = live.providerId;
          refs[T3_REFS.model] = live.modelId;
          delete refs[T3_REFS.modelName];
          delete refs[T3_REFS.reasoning];
          delete refs[T3_REFS.modelPickedBy];
        }
        return { agent: { ...agent, externalRefs: refs } };
      }),
    )
    .handle(
      "set",
      repoOp(async (cx, { params, payload }) => {
        const found = await pageOr404(cx, params.branch);
        return { agent: await agentLinkView(await connectAgent(cx, found, payload)) };
      }),
    )
    .handle(
      "setModel",
      repoOp(async (cx, { params, payload }) => {
        const found = await pageOr404(cx, params.branch);
        const row = await getAgentLink(found.pull.issueId);
        if (!row || row.kind !== "t3") {
          throw unprocessable("This branch has no T3 Code agent");
        }
        const threadId = row.externalRefs[T3_REFS.thread];
        if (!threadId) {
          throw unprocessable("The branch's T3 Code thread has not started yet");
        }
        if (!row.t3EnvironmentId || cx.userId === null || row.connectedByUserId !== cx.userId) {
          throw unprocessable(
            "Only the person whose T3 Code environment this thread runs in can change its model",
          );
        }
        const environment = await getEnvironment(cx.userId, row.t3EnvironmentId);
        if (!environment) {
          throw unprocessable("The branch's T3 Code environment was removed");
        }
        if (environment.status !== "connected") {
          throw unprocessable("Sign in to that T3 Code environment first");
        }
        let updated = row;
        let result: Awaited<ReturnType<typeof configureThreadModel>>;
        try {
          result = await configureThreadModel(
            t3Deps(cx.env, cx.request),
            environment,
            threadId,
            payload.model,
            {
              resume: payload.resume === true,
              onConfigured: async (configured) => {
                const set: Record<string, string> = {
                  [T3_REFS.modelProvider]: configured.providerId,
                  [T3_REFS.model]: configured.modelId,
                  [T3_REFS.modelName]: configured.name,
                  ...(configured.reasoningLevel === null
                    ? {}
                    : { [T3_REFS.reasoning]: configured.reasoningLevel }),
                };
                const drop = [
                  T3_REFS.modelPickedBy,
                  ...(configured.reasoningLevel === null ? [T3_REFS.reasoning] : []),
                ];
                updated = (await updateAgentLinkRefs(found.pull.issueId, set, drop)) ?? updated;
              },
            },
          );
        } catch (error) {
          return refuseT3(error);
        }
        const agent = await agentLinkView(updated);
        return {
          agent:
            result.status === null
              ? agent
              : {
                  ...agent,
                  externalRefs: { ...agent.externalRefs, [T3_REFS.threadStatus]: result.status },
                },
        };
      }),
    )
    .handle(
      "remove",
      repoOp(async (cx, { params }) => {
        const found = await pageOr404(cx, params.branch);
        await removeAgentLink(found.pull.issueId);
        return ok;
      }),
    )
    .handle(
      "token",
      repoOp(async (cx, { params }) => mintAgentToken(cx, await pageOr404(cx, params.branch))),
    )
    .handle(
      "startWork",
      repoOp(async (cx, { payload }) => {
        const { repository } = cx.repo;
        const baseName = payload.base ?? repository.defaultBranch;
        const base = await cx.git.getBranch(baseName);
        if (!base) throw unprocessable(`There is no branch named ${baseName}`, "ref_not_found");
        // Listed while the rest is done: the branch starts at the base's commit.
        const listing = agentSecretFiles(cx, base.commit.oid);
        // Not waited for when what follows refuses.
        listing.catch(() => undefined);
        const issue =
          payload.issue === undefined ? null : await getThread(repository.id, payload.issue);
        if (payload.issue !== undefined && (issue === null || issue.isPullRequest)) {
          throw unprocessable(`There is no issue #${payload.issue}`, "issue_not_found");
        }
        if (issue !== null && issue.state !== "open") {
          throw unprocessable(`Issue #${issue.number} is closed`, "issue_closed");
        }
        const ask = issue === null ? payload.ask : issueAsk(issue, payload.ask);
        if (ask === undefined) {
          throw badRequest("Say what is being asked for, or name an issue", "ask_missing");
        }
        const title = payload.title ?? issue?.title ?? titleFrom(ask);
        if (payload.branch !== undefined && !isValidRefName(payload.branch)) {
          throw badRequest("That is not a valid branch name", "name_invalid");
        }
        // Whatever the agent can refuse, it refuses before a branch exists.
        const prepared = payload.agent ? await prepareAgent(cx, payload.agent) : undefined;
        const rules = await listProtectedBranches(repository.id);
        const generated = branchFrom(title);
        let branch: string | null = null;
        for (let attempt = 0; attempt < NAME_ATTEMPTS && branch === null; attempt++) {
          const name =
            payload.branch ?? (attempt === 0 ? generated : `${generated}-${attempt + 1}`);
          if (!mayPush(protectionFor(rules, name), cx.access, cx.userId)) {
            throw unprocessable("A protected-branch rule reserves that name", "protected_branch");
          }
          try {
            await cx.git.createBranch({
              name,
              from: base.commit.oid,
              actor: principalActor(cx.principal),
            });
            branch = name;
          } catch (error) {
            if (!(error instanceof RepoReaderError) || error.code !== "ref_exists") throw error;
            // A name the person chose is theirs to change; a generated one is tried again.
            if (payload.branch !== undefined) {
              throw conflict(`There is already a branch named ${name}`, "ref_exists");
            }
          }
        }
        if (branch === null) throw conflict("Could not find a free branch name", "ref_exists");

        const created = await createPullRequest({
          repositoryId: repository.id,
          title,
          body: ask,
          authorUserId: cx.userId,
          labelIds: [],
          assigneeUserIds: [],
          milestoneId: null,
          baseRef: baseName,
          headRepositoryId: repository.id,
          headRef: branch,
          headOid: base.commit.oid,
          baseOid: base.commit.oid,
          mergeBaseOid: base.commit.oid,
          draft: true,
          commitsCount: 0,
          additions: 0,
          deletions: 0,
          changedFiles: 0,
        });
        await cx.git.setPullRef({
          number: created.thread.number,
          headRepositoryId: repository.id,
          oid: base.commit.oid,
        });
        await noteMentions(created.thread, `${title}\n${ask}`, cx.userId);
        const agent = payload.agent
          ? await connectAgent(cx, created, payload.agent, prepared)
          : null;
        return {
          page: await pageDetail(cx, created),
          branch,
          agent: agent ? await agentLinkView(agent) : null,
          ...(await secretFilesFields(listing)),
        };
      }),
    ),
);

const settingsView = (settings: ReviewSettingsValue) => ({
  reviewAgentsEnabled: settings.reviewAgentsEnabled,
  reviewerKinds: [...settings.reviewerKinds],
  mustFixBlocksMerge: settings.mustFixBlocksMerge,
  conflictsToAgent: settings.conflictsToAgent,
  ciFailuresToAgent: settings.ciFailuresToAgent,
  availableReviewerKinds: [...REVIEWER_KINDS],
  staticChecks: enabledStaticChecks(settings.staticChecks),
  availableStaticChecks: [...STATIC_CHECK_KINDS],
  // Each check's options as a run would read them: what is stored over its defaults.
  staticCheckOptions: Object.fromEntries(
    STATIC_CHECK_KINDS.map((kind) => [
      kind,
      staticCheckOptionsOf(kind, settings.staticCheckOptions),
    ]),
  ) as StaticCheckOptions,
  // Each point's options as a run would read them: what is stored over its defaults.
  reviewPointOptions: allReviewPointOptions(settings.reviewPointOptions),
});

/** The static checks a settings update names, as stored. 400 for a kind this server does not run. */
const chosenStaticChecks = (kinds: readonly string[]): string[] => {
  const unknown = kinds.find((kind) => !isStaticCheckKind(kind));
  if (unknown !== undefined) throw badRequest(`There is no static check \`${unknown}\``);
  return [...new Set(kinds)];
};

/** A settings update's static check options laid over what is stored. 400 for options a check refuses. */
const mergedStaticCheckOptions = (
  stored: Readonly<Record<string, unknown>>,
  update: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...stored };
  for (const [kind, value] of Object.entries(update)) {
    if (value === undefined) continue;
    if (!isStaticCheckKind(kind) || !acceptsStaticCheckOptions(kind, value)) {
      throw badRequest(`The static check \`${kind}\` does not take those options`);
    }
    next[kind] = value;
  }
  return next;
};

/** The same for review points: a point with no options Schema takes none. */
const mergedReviewPointOptions = (
  stored: Readonly<Record<string, unknown>>,
  update: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...stored };
  for (const [kind, value] of Object.entries(update)) {
    if (!acceptsReviewPointOptions(kind, value)) {
      throw badRequest(`The reviewer \`${kind}\` does not take those options`);
    }
    next[kind] = value;
  }
  return next;
};

export const ReviewSettingsHandlers = HttpApiBuilder.group(GitApi, "reviewSettings", (handlers) =>
  handlers
    .handle(
      "get",
      repoOp(async (cx) => settingsView(await getReviewSettings(cx.repo.repository.id))),
    )
    .handle(
      "update",
      repoOp(async (cx, { payload }) => {
        const stored =
          payload.staticCheckOptions !== undefined || payload.reviewPointOptions !== undefined
            ? await getReviewSettings(cx.repo.repository.id)
            : null;
        return settingsView(
          await updateReviewSettings(
            cx.repo.repository.id,
            {
              ...(payload.staticChecks !== undefined
                ? { staticChecks: chosenStaticChecks(payload.staticChecks) }
                : {}),
              ...(payload.staticCheckOptions !== undefined && stored
                ? {
                    staticCheckOptions: mergedStaticCheckOptions(
                      stored.staticCheckOptions,
                      payload.staticCheckOptions,
                    ),
                  }
                : {}),
              ...(payload.reviewPointOptions !== undefined && stored
                ? {
                    reviewPointOptions: mergedReviewPointOptions(
                      stored.reviewPointOptions,
                      payload.reviewPointOptions,
                    ),
                  }
                : {}),
              ...(payload.reviewAgentsEnabled !== undefined
                ? { reviewAgentsEnabled: payload.reviewAgentsEnabled }
                : {}),
              ...(payload.reviewerKinds !== undefined
                ? { reviewerKinds: [...new Set(payload.reviewerKinds)] }
                : {}),
              ...(payload.mustFixBlocksMerge !== undefined
                ? { mustFixBlocksMerge: payload.mustFixBlocksMerge }
                : {}),
              ...(payload.conflictsToAgent !== undefined
                ? { conflictsToAgent: payload.conflictsToAgent }
                : {}),
              ...(payload.ciFailuresToAgent !== undefined
                ? { ciFailuresToAgent: payload.ciFailuresToAgent }
                : {}),
            },
            cx.userId,
          ),
        );
      }),
    ),
);
