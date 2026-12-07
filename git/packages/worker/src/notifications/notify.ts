/**
 * Queue the email a change to a thread owes people (`git_notifications`).
 * The app's poller mails the rows (server-core `git/notifications.ts`): the
 * Worker holds no mail key.
 *
 * **A row is written only for someone who can read the repository now**,
 * asked of `repoAccess` like every other read: a message quotes the comment
 * and names the thread, so it is the repository's content. And **a public
 * repository mails only the people it has something to do with**: someone
 * who wrote in the thread themselves hears back about it, and anyone else (a
 * person named or assigned, who did nothing to be told) is mailed only when
 * they work on the repository, which is asked as "could they read it were
 * it private". Without that, anyone could make a public repository and have
 * the site mail whoever they named.
 *
 * Never throws: a change is made whether or not anyone hears of it.
 */
import {
  type GitNotificationAction,
  gitMentionedUsernames,
  wantedGitNotificationKind,
} from "@infrawrench/client-core";
import {
  GIT_NOTIFICATION_RECIPIENT_LIMIT,
  type GitNotificationToQueue,
  gitNotificationSettingsFor,
  queueGitNotifications,
} from "@infrawrench/server-core/git/notifications";
import { hasAccess, repoAccess } from "../auth/repo-access";
import type { Principal } from "../auth/principal";
import { threadPeople, userIdsByUsername } from "../db/notifications";
import { type RepositoryWithOwner, toRepoForAccess } from "../db/repositories";
import { describeError } from "../http/log";
import { actionFor, reasonsFor } from "./recipients";

export interface ThreadNotification {
  readonly repo: RepositoryWithOwner;
  readonly thread: { readonly id: string; readonly authorUserId: string | null };
  readonly action: GitNotificationAction;
  /** Who did it. Null for a job. */
  readonly actorUserId: string | null;
  /** What the message quotes: the comment, or a new thread's description. */
  readonly text?: string | undefined;
  /** What is read for `@names` when it is more than `text` (a new thread's title too). */
  readonly mentionsIn?: string | undefined;
  /** The people this change assigned. */
  readonly assignedUserIds?: readonly string[] | undefined;
}

/**
 * A person as the mail sees them: themselves, with no break-glass grant. A
 * message is sent unattended, like what an SSH key does.
 */
const asPerson = (userId: string): Principal => ({
  kind: "user",
  userId,
  via: "ssh-key",
  scopes: null,
  credentialId: null,
});

/** Queue what `change` owes. Returns how many people are told. */
export const notifyThread = async (change: ThreadNotification): Promise<number> => {
  try {
    const names = gitMentionedUsernames(change.mentionsIn ?? change.text ?? "");
    const [people, mentionedUserIds] = await Promise.all([
      threadPeople(change.thread.id),
      userIdsByUsername(names),
    ]);
    const reasons = [
      ...reasonsFor(
        { authorUserId: change.thread.authorUserId, ...people },
        {
          action: change.action,
          actorUserId: change.actorUserId,
          mentionedUserIds,
          assignedUserIds: change.assignedUserIds ?? [],
        },
      ),
    ].slice(0, GIT_NOTIFICATION_RECIPIENT_LIMIT);
    if (reasons.length === 0) return 0;

    const settings = await gitNotificationSettingsFor(reasons.map(([userId]) => userId));
    const repo = toRepoForAccess(change.repo);
    const isPublic = repo.visibility === "public";
    const rows: GitNotificationToQueue[] = [];
    for (const [userId, reason] of reasons) {
      const wanted = settings.get(userId);
      const kind = wanted ? wantedGitNotificationKind(wanted, reason.kinds) : null;
      if (kind === null) continue;
      // Everyone reads a public repository, so its question is the tie; a
      // private one's is plain access, which is the same question there.
      if (!(isPublic && reason.wrote)) {
        const level = await repoAccess(asPerson(userId), { ...repo, visibility: "private" });
        if (!hasAccess(level, "read")) continue;
      }
      rows.push({
        userId,
        repositoryId: change.repo.repository.id,
        issueId: change.thread.id,
        kind,
        action: actionFor(change, kind),
        actorUserId: change.actorUserId,
        text: change.text,
      });
    }
    return await queueGitNotifications(rows);
  } catch (error) {
    console.error(`[git] notifications could not be queued: ${describeError(error)}`);
    return 0;
  }
};

/**
 * {@link notifyThread} for a handler: the repository in the path, the caller
 * as who did it, and the work left for after the response.
 */
export const tellThread = (
  cx: {
    readonly repo: RepositoryWithOwner;
    readonly userId: string | null;
    background(work: Promise<unknown>): void;
  },
  thread: ThreadNotification["thread"],
  change: Omit<ThreadNotification, "repo" | "thread" | "actorUserId">,
): void =>
  cx.background(notifyThread({ repo: cx.repo, thread, actorUserId: cx.userId, ...change }));
