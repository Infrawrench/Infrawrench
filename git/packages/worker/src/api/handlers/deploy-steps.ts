/**
 * Deployment steps: what a person has to do by hand before a branch is
 * merged (`git_deploy_steps`, `db/deploy-steps.ts`), shown at the top of
 * its page.
 *
 * - **Who writes.** A person with `write` (a session, a personal token with
 *   `repo:write`, an API key) adds, rewords, ticks off and removes any step.
 *   The agent that wrote the branch, with its branch's marker token
 *   (`api/agent-token.ts`, held to its own page by `pageOr404`), adds steps
 *   and rewords and removes the ones an agent wrote; it never ticks one off,
 *   since a step is what the person does. No other job token reaches here.
 * - **Masked before stored**, like a trace entry: the secret files' values
 *   at the branch's head and anything that looks like a credential
 *   (`maskSecrets`), on the way into the row and never on the way out.
 * - **Bounded** by `DEPLOY_STEP_LIMITS`: a step's length, how many one call
 *   adds and how many a page holds.
 * - **Nothing here blocks a merge.** The page and its merge box say what is
 *   not done yet; the person decides.
 */
import { HttpApiBuilder } from "effect/http-api";
import {
  DEPLOY_STEP_LIMITS,
  type DeployStep,
  GitApi,
  badRequest,
  forbidden,
  notFound,
  unprocessable,
} from "@infrawrench/git-contract";
import type { PullRequestWithThread } from "../../db/pulls";
import {
  type DeployStepRow,
  deleteDeployStep,
  getDeployStep,
  insertDeploySteps,
  listDeploySteps,
  updateDeployStep,
} from "../../db/deploy-steps";
import { maskSecrets } from "../../review/masking";
import { maskValues, valuesToMaskWith } from "../../review/secret-values";
import { prepareAgent } from "../../review/trace";
import { agentRefOf } from "../agent-token";
import { pageOr404 } from "../branch-page";
import { tellChats } from "../../chat/events";
import { type RepoCx, repoOp } from "../context";
import { iso, isoOrNull, peopleById } from "../views/repositories";

export const deployStepViews = async (rows: readonly DeployStepRow[]): Promise<DeployStep[]> => {
  const person = await peopleById(rows.flatMap((row) => [row.authorUserId, row.doneByUserId]));
  return rows.map((row) => ({
    id: row.id,
    body: row.body,
    author: person(row.authorUserId),
    agent: row.agent
      ? { kind: row.agent.kind, name: row.agent.name, sessionRef: row.agent.sessionRef ?? null }
      : null,
    done: row.doneAt !== null,
    doneBy: person(row.doneByUserId),
    doneAt: isoOrNull(row.doneAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }));
};

const view = async (row: DeployStepRow): Promise<DeployStep> => (await deployStepViews([row]))[0]!;

/** Who is writing: the agent behind the branch, or a person (a session, a token or a key). */
type Writer = { readonly agent: true } | { readonly agent: false; readonly userId: string };

const writerOf = (cx: RepoCx): Writer => {
  if (agentRefOf(cx.principal) !== null) return { agent: true };
  const { principal } = cx;
  if (principal.kind === "user" || principal.kind === "api-key") {
    return { agent: false, userId: principal.userId };
  }
  throw forbidden("A person or the branch's agent writes its deployment steps");
};

/** A step an agent wrote: the only kind an agent's token rewords or removes. */
const byAnAgent = (row: DeployStepRow): boolean => row.authorUserId === null && row.agent !== null;

const openPage = (found: PullRequestWithThread): void => {
  if (found.thread.state !== "open") {
    throw unprocessable("This branch page is not open: its deployment steps are settled");
  }
};

/** A step's body as it is stored: trimmed, the secret files' values and anything like a credential masked. */
const maskStep = (body: string, values: readonly string[]): string => {
  const trimmed = body.trim();
  if (trimmed === "") throw badRequest("Say what has to be done");
  return maskSecrets(maskValues(trimmed, values).text);
};

const stepOr404 = async (found: PullRequestWithThread, stepId: string): Promise<DeployStepRow> => {
  const row = await getDeployStep(found.pull.issueId, stepId);
  if (!row) throw notFound("No such deployment step");
  return row;
};

/** The values of the secret files at the page's head, which no step may hold. */
const secretValuesOf = (cx: RepoCx, found: PullRequestWithThread): Promise<string[]> =>
  found.pull.headRepositoryId === cx.repo.repository.id && found.pull.headRefExists
    ? valuesToMaskWith(cx.git, `refs/heads/${found.pull.headRef}`)
    : Promise.resolve([]);

export const DeployStepsHandlers = HttpApiBuilder.group(GitApi, "deploySteps", (handlers) =>
  handlers
    .handle(
      "list",
      repoOp(async (cx, { params }) => {
        const found = await pageOr404(cx, params.branch);
        return { steps: await deployStepViews(await listDeploySteps(found.pull.issueId)) };
      }),
    )
    .handle(
      "add",
      repoOp(async (cx, { params, payload }) => {
        const writer = writerOf(cx);
        const found = await pageOr404(cx, params.branch);
        openPage(found);
        const values = await secretValuesOf(cx, found);
        const bodies = payload.steps.map((step) => maskStep(step.body, values));
        const existing = await listDeploySteps(found.pull.issueId);
        if (existing.length + bodies.length > DEPLOY_STEP_LIMITS.perPage) {
          throw unprocessable(
            `A branch page holds ${DEPLOY_STEP_LIMITS.perPage} deployment steps and this one has ${existing.length}: remove some first`,
          );
        }
        // An agent is named by what it says it is; a person by their credential.
        const agent = writer.agent
          ? (prepareAgent(payload.agent) ?? { kind: "mcp", name: "Agent", sessionRef: null })
          : prepareAgent(payload.agent);
        await insertDeploySteps({
          repositoryId: found.pull.repositoryId,
          pullRequestId: found.pull.issueId,
          authorUserId: writer.agent ? null : writer.userId,
          agent: agent ?? null,
          bodies,
        });
        const steps = await listDeploySteps(found.pull.issueId);
        const done = steps.filter((step) => step.doneAt !== null).length;
        await tellChats(cx.env, {
          pullRequestId: found.pull.issueId,
          kind: "deploy_steps_added",
          detail: { deployStepsTotal: steps.length, deployStepsDone: done },
          ...(writer.agent ? {} : { byUserId: writer.userId }),
        });
        return { steps: await deployStepViews(steps) };
      }),
    )
    .handle(
      "update",
      repoOp(async (cx, { params, payload }) => {
        const writer = writerOf(cx);
        const found = await pageOr404(cx, params.branch);
        openPage(found);
        const row = await stepOr404(found, params.stepId);
        if (writer.agent) {
          if (payload.done !== undefined) {
            throw forbidden("Ticking a deployment step off is the person's: they do it");
          }
          if (!byAnAgent(row)) throw forbidden("An agent rewords the steps an agent wrote");
        }
        const body =
          payload.body === undefined
            ? undefined
            : maskStep(payload.body, await secretValuesOf(cx, found));
        const updated = await updateDeployStep(row, {
          ...(body === undefined ? {} : { body }),
          ...(payload.done === undefined ? {} : { done: payload.done }),
          byUserId: writer.agent ? null : writer.userId,
        });
        if (updated === null) throw notFound("No such deployment step");
        return view(updated);
      }),
    )
    .handle(
      "remove",
      repoOp(async (cx, { params }) => {
        const writer = writerOf(cx);
        const found = await pageOr404(cx, params.branch);
        openPage(found);
        const row = await stepOr404(found, params.stepId);
        if (writer.agent && !byAnAgent(row)) {
          throw forbidden("An agent removes the steps an agent wrote");
        }
        await deleteDeployStep(row);
        return { ok: true as const };
      }),
    ),
);
