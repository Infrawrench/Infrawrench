/**
 * "Lend secret files to CI" (`git_secret_ci_lends`): the branch patterns on
 * which a repository's administrators let Infrawrench CI read its secret
 * files. No row means off. The rules (what a pattern may be, which covers a
 * branch) are server-core's `git/secret-ci-lends.ts`, shared with the app's
 * dispatcher, which checks them first; the internal CI route checks them
 * again before it answers (`ci/secret-files.ts`).
 */
import { and, asc, eq } from "drizzle-orm";
import { gitSecretCiLends } from "@infrawrench/server-core/db/schema";
import { MAX_SECRET_CI_LENDS, secretCiLendFor } from "@infrawrench/server-core/git/secret-ci-lends";
import { db, newId } from "./client";

export type SecretCiLendRow = typeof gitSecretCiLends.$inferSelect;

export const listSecretCiLends = (repositoryId: string): Promise<SecretCiLendRow[]> =>
  db
    .select()
    .from(gitSecretCiLends)
    .where(eq(gitSecretCiLends.repositoryId, repositoryId))
    .orderBy(asc(gitSecretCiLends.addedAt), asc(gitSecretCiLends.pattern))
    .limit(MAX_SECRET_CI_LENDS);

/**
 * Adds a pattern. `full` when the repository already has as many as it may;
 * `exists` when it already has this one (which is left as it was).
 */
export const addSecretCiLend = async (
  repositoryId: string,
  pattern: string,
  addedByUserId: string | null,
): Promise<{ readonly added: SecretCiLendRow } | { readonly refused: "full" | "exists" }> => {
  const rows = await listSecretCiLends(repositoryId);
  if (rows.some((row) => row.pattern === pattern)) return { refused: "exists" };
  if (rows.length >= MAX_SECRET_CI_LENDS) return { refused: "full" };
  const [added] = await db
    .insert(gitSecretCiLends)
    .values({ id: newId(), repositoryId, pattern, addedByUserId })
    .onConflictDoNothing()
    .returning();
  return added ? { added } : { refused: "exists" };
};

export const removeSecretCiLend = async (repositoryId: string, id: string): Promise<boolean> => {
  const rows = await db
    .delete(gitSecretCiLends)
    .where(and(eq(gitSecretCiLends.repositoryId, repositoryId), eq(gitSecretCiLends.id, id)))
    .returning({ id: gitSecretCiLends.id });
  return rows.length > 0;
};

/** The pattern that lets CI read this repository's secret files on `branch`, or null. */
export const secretCiLendOn = async (
  repositoryId: string,
  branch: string,
): Promise<SecretCiLendRow | null> =>
  secretCiLendFor(await listSecretCiLends(repositoryId), branch);
