/**
 * Deployment steps (`git_deploy_steps`): what a person has to do by hand
 * before a branch is merged, on its branch page, in the order they were
 * added. A step is ticked off by setting `done_at`; rewording one clears it,
 * since it then asks for something else.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { type GitAgentIdentity, gitDeploySteps } from "@infrawrench/server-core/db/schema";
import { db, newId } from "./client";

export type DeployStepRow = typeof gitDeploySteps.$inferSelect;

/** A page's steps, in the order they were added. */
export const listDeploySteps = (pullRequestId: string): Promise<DeployStepRow[]> =>
  db
    .select()
    .from(gitDeploySteps)
    .where(eq(gitDeploySteps.pullRequestId, pullRequestId))
    .orderBy(asc(gitDeploySteps.createdAt), asc(gitDeploySteps.id));

/** A step, only if it belongs to the page in the path. */
export const getDeployStep = async (
  pullRequestId: string,
  stepId: string,
): Promise<DeployStepRow | null> => {
  const [row] = await db
    .select()
    .from(gitDeploySteps)
    .where(and(eq(gitDeploySteps.id, stepId), eq(gitDeploySteps.pullRequestId, pullRequestId)))
    .limit(1);
  return row ?? null;
};

/** How many steps a page has, and how many are ticked off. */
export const deployStepCounts = async (
  pullRequestId: string,
): Promise<{ total: number; done: number }> => {
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      done: sql<number>`count(${gitDeploySteps.doneAt})::int`,
    })
    .from(gitDeploySteps)
    .where(eq(gitDeploySteps.pullRequestId, pullRequestId));
  return { total: row?.total ?? 0, done: row?.done ?? 0 };
};

export interface NewDeploySteps {
  readonly repositoryId: string;
  readonly pullRequestId: string;
  readonly authorUserId: string | null;
  readonly agent: GitAgentIdentity | null;
  /** Masked already, in the order they are to be done. */
  readonly bodies: readonly string[];
}

/**
 * Adds steps after the page's others. Each gets its own instant, a
 * millisecond apart, so the order they were given in is the order they are
 * read in.
 */
export const insertDeploySteps = async (steps: NewDeploySteps, now = new Date()): Promise<void> => {
  if (steps.bodies.length === 0) return;
  await db.insert(gitDeploySteps).values(
    steps.bodies.map((body, index) => {
      const at = new Date(now.getTime() + index);
      return {
        id: newId(),
        repositoryId: steps.repositoryId,
        pullRequestId: steps.pullRequestId,
        body,
        authorUserId: steps.authorUserId,
        agent: steps.agent,
        createdAt: at,
        updatedAt: at,
      };
    }),
  );
};

/**
 * Rewords a step and, when `done` is given, ticks it off or back on. A new
 * wording without `done` clears the tick. Null when the step is gone.
 */
export const updateDeployStep = async (
  step: DeployStepRow,
  change: { readonly body?: string; readonly done?: boolean; readonly byUserId: string | null },
  at: Date = new Date(),
): Promise<DeployStepRow | null> => {
  const reworded = change.body !== undefined && change.body !== step.body;
  const done = change.done ?? (reworded ? false : undefined);
  const [row] = await db
    .update(gitDeploySteps)
    .set({
      ...(change.body === undefined ? {} : { body: change.body }),
      ...(done === undefined
        ? {}
        : done
          ? // Ticked twice is ticked once: the first tick stands.
            step.doneAt
            ? {}
            : { doneAt: at, doneByUserId: change.byUserId }
          : { doneAt: null, doneByUserId: null }),
      updatedAt: at,
    })
    .where(
      and(eq(gitDeploySteps.id, step.id), eq(gitDeploySteps.pullRequestId, step.pullRequestId)),
    )
    .returning();
  return row ?? null;
};

/** Removes a step. False when it was already gone. */
export const deleteDeployStep = async (step: DeployStepRow): Promise<boolean> => {
  const removed = await db
    .delete(gitDeploySteps)
    .where(
      and(eq(gitDeploySteps.id, step.id), eq(gitDeploySteps.pullRequestId, step.pullRequestId)),
    )
    .returning({ id: gitDeploySteps.id });
  return removed.length > 0;
};
