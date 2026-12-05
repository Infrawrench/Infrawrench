/**
 * A repository's push hooks in Postgres (`git_repository_hooks`): one row
 * holding the rules and tools as JSON, written whole by the settings
 * endpoint and read whole by every push (`transport/directory-db.ts`).
 */
import { eq } from "drizzle-orm";
import type { HookRule, HookTool } from "@infrawrench/git-contract";
import { gitRepositoryHooks } from "@infrawrench/server-core/db/schema";
import { db } from "../db/client";

export type HooksRow = typeof gitRepositoryHooks.$inferSelect;

export const getHooks = async (repositoryId: string): Promise<HooksRow | null> => {
  const [row] = await db
    .select()
    .from(gitRepositoryHooks)
    .where(eq(gitRepositoryHooks.repositoryId, repositoryId));
  return row ?? null;
};

/** What a push runs: the rules and tools, or null when the repository has no enabled rule. */
export const pushHooks = async (
  repositoryId: string,
): Promise<{ rules: HookRule[]; tools: HookTool[] } | null> => {
  const row = await getHooks(repositoryId);
  if (!row || !row.rules.some((rule) => rule.enabled)) return null;
  return { rules: row.rules as HookRule[], tools: row.tools as HookTool[] };
};

export const saveHooks = async (
  repositoryId: string,
  value: { rules: readonly HookRule[]; tools: readonly HookTool[] },
  userId: string | null,
): Promise<HooksRow> => {
  const values = {
    rules: [...value.rules],
    tools: [...value.tools],
    updatedByUserId: userId,
    updatedAt: new Date(),
  };
  const [row] = await db
    .insert(gitRepositoryHooks)
    .values({ repositoryId, ...values })
    .onConflictDoUpdate({ target: gitRepositoryHooks.repositoryId, set: values })
    .returning();
  return row!;
};
