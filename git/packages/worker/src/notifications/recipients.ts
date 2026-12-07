/**
 * Who a change to a thread tells, and why. Pure: the people of the thread
 * and the change go in, and each person's reasons come out, so the rules
 * are tested without a database.
 *
 * - **Nobody is told about what they did themselves**, and nobody twice: a
 *   person with several reasons has them all listed, and `notify.ts` sends
 *   one message under the first they have left on.
 * - **`wrote` says the person put something in the thread themselves**: they
 *   opened it, commented on it or reviewed it. It is what lets a stranger to
 *   a public repository hear back about their own issue, and nothing else
 *   does: being named or assigned is somebody else's doing, so in a public
 *   repository it reaches only someone who works on it (`notify.ts`).
 */
import type { GitNotificationAction, GitNotificationKind } from "@infrawrench/client-core";

/** The people of a thread, as Postgres holds them when the change is made. */
export interface ThreadPeople {
  readonly authorUserId: string | null;
  /** Who it is assigned to, the newly assigned included. */
  readonly assigneeUserIds: readonly string[];
  /** Who commented on it or reviewed it (submitted reviews and their comments only). */
  readonly writerUserIds: readonly string[];
}

export interface ThreadChange {
  readonly action: GitNotificationAction;
  /** Who made it. Null for a job. */
  readonly actorUserId: string | null;
  /** The people the change's text names. */
  readonly mentionedUserIds?: readonly string[];
  /** The people this change assigned. */
  readonly assignedUserIds?: readonly string[];
}

export interface Reasons {
  readonly kinds: readonly GitNotificationKind[];
  readonly wrote: boolean;
}

/** Each person a change tells, with every reason it gives them. */
export const reasonsFor = (people: ThreadPeople, change: ThreadChange): Map<string, Reasons> => {
  const kinds = new Map<string, Set<GitNotificationKind>>();
  const give = (userId: string | null, kind: GitNotificationKind): void => {
    if (userId === null || userId === change.actorUserId) return;
    let given = kinds.get(userId);
    if (!given) kinds.set(userId, (given = new Set()));
    given.add(kind);
  };

  // Named first, so a cap on how many are told keeps the people the text asks for.
  for (const userId of change.mentionedUserIds ?? []) give(userId, "mention");
  for (const userId of change.assignedUserIds ?? []) give(userId, "assigned");

  switch (change.action) {
    case "commented":
      give(people.authorUserId, "comment");
      for (const userId of people.assigneeUserIds) give(userId, "comment");
      for (const userId of people.writerUserIds) give(userId, "comment");
      break;
    case "approved":
    case "changes_requested":
      give(people.authorUserId, "review");
      break;
    // A review that only comments is its comments: the thread's people hear of it like any other.
    case "reviewed":
      give(people.authorUserId, "review");
      for (const userId of people.assigneeUserIds) give(userId, "comment");
      for (const userId of people.writerUserIds) give(userId, "comment");
      break;
    case "closed":
    case "reopened":
    case "merged":
      give(people.authorUserId, "state");
      for (const userId of people.assigneeUserIds) give(userId, "state");
      break;
    case "opened":
    case "assigned":
      break;
  }

  const wrote = new Set<string>(people.writerUserIds);
  if (people.authorUserId !== null) wrote.add(people.authorUserId);
  return new Map(
    [...kinds].map(([userId, given]) => [userId, { kinds: [...given], wrote: wrote.has(userId) }]),
  );
};

/**
 * What the message says happened, for the reason it goes out under: someone
 * assigned as a thread is opened is told they were assigned, not that it
 * was opened.
 */
export const actionFor = (
  change: Pick<ThreadChange, "action">,
  kind: GitNotificationKind,
): GitNotificationAction => (kind === "assigned" ? "assigned" : change.action);
