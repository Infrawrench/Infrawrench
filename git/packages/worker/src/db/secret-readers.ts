/**
 * A repository's secret readers (`git_secret_readers`) and its record of
 * reveals (`git_secret_events`). `auth/secret-access.ts` is the one place the
 * readers decide anything.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import {
  gitAgentLinks,
  gitPullRequests,
  gitSecretEvents,
  gitSecretReaders,
} from "@infrawrench/server-core/db/schema";
import { db, newId } from "./client";

export type SecretReaderRow = typeof gitSecretReaders.$inferSelect;

/** Readers a repository may list: more is a team, which v1 does not have. */
export const MAX_SECRET_READERS = 100;

export const isSecretReader = async (repositoryId: string, userId: string): Promise<boolean> => {
  const [row] = await db
    .select({ userId: gitSecretReaders.userId })
    .from(gitSecretReaders)
    .where(
      and(eq(gitSecretReaders.repositoryId, repositoryId), eq(gitSecretReaders.userId, userId)),
    );
  return row !== undefined;
};

export const listSecretReaders = (repositoryId: string): Promise<SecretReaderRow[]> =>
  db
    .select()
    .from(gitSecretReaders)
    .where(eq(gitSecretReaders.repositoryId, repositoryId))
    .orderBy(asc(gitSecretReaders.addedAt))
    .limit(MAX_SECRET_READERS);

/** Adds a reader. False when the repository already has as many as it may. */
export const addSecretReader = async (
  repositoryId: string,
  userId: string,
  addedByUserId: string | null,
): Promise<boolean> => {
  if ((await listSecretReaders(repositoryId)).length >= MAX_SECRET_READERS) {
    return isSecretReader(repositoryId, userId);
  }
  await db
    .insert(gitSecretReaders)
    .values({ repositoryId, userId, addedByUserId })
    .onConflictDoNothing();
  return true;
};

export const removeSecretReader = async (
  repositoryId: string,
  userId: string,
): Promise<boolean> => {
  const rows = await db
    .delete(gitSecretReaders)
    .where(
      and(eq(gitSecretReaders.repositoryId, repositoryId), eq(gitSecretReaders.userId, userId)),
    )
    .returning({ userId: gitSecretReaders.userId });
  return rows.length > 0;
};

export type SecretEventAction = "reveal" | "diff" | "resolve" | "key" | "purge" | "ci";

export interface SecretEvent {
  readonly repositoryId: string;
  readonly userId: string | null;
  readonly action: SecretEventAction;
  readonly path: string | null;
  readonly commitOid: string | null;
  readonly via: string;
}

/** Records one reveal or purge. Never a value: the path and the commit. */
export const recordSecretEvents = async (events: readonly SecretEvent[]): Promise<void> => {
  if (events.length === 0) return;
  await db.insert(gitSecretEvents).values(events.map((event) => ({ id: newId(), ...event })));
};

export const listSecretEvents = (repositoryId: string, limit: number) =>
  db
    .select()
    .from(gitSecretEvents)
    .where(eq(gitSecretEvents.repositoryId, repositoryId))
    .orderBy(desc(gitSecretEvents.createdAt))
    .limit(limit);

/**
 * The person who started the app's agent session `sessionId` on the branch
 * `ref` of a repository: its `git_agent_links` row's `connectedByUserId`,
 * read again on every call so a removed reader's agents lose access with
 * them. Null when the session works on no open page of that branch here.
 */
export const agentSessionStarter = async (
  repositoryId: string,
  sessionId: string,
  ref: string,
): Promise<string | null> => {
  if (!ref.startsWith("refs/heads/")) return null;
  const [row] = await db
    .select({ userId: gitAgentLinks.connectedByUserId })
    .from(gitAgentLinks)
    .innerJoin(gitPullRequests, eq(gitPullRequests.issueId, gitAgentLinks.pullRequestId))
    .where(
      and(
        eq(gitAgentLinks.repositoryId, repositoryId),
        eq(gitAgentLinks.kind, "infrawrench"),
        sql`${gitAgentLinks.externalRefs}->>'sessionId' = ${sessionId}`,
        eq(gitPullRequests.headRepositoryId, repositoryId),
        eq(gitPullRequests.headRef, ref.slice("refs/heads/".length)),
      ),
    )
    .limit(1);
  return row?.userId ?? null;
};
