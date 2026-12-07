/**
 * Email notifications on git.infrawrench.com: a person's settings
 * (`git_notification_settings`), the messages owed to them
 * (`git_notifications`), and the pass that mails them.
 *
 * - **The forge decides and the app sends.** The forge's Worker holds no
 *   mail key, so when a thread changes it writes one row per person who is
 *   told ({@link queueGitNotifications}); {@link runGitNotificationPass}, a
 *   pass of the app's poller, mails them. The same split as commit emails.
 * - **Who may be told is decided on the forge, where access is decided.** A
 *   row exists only for a person who could read the repository when the
 *   change was made (the Worker's `repoAccess`). Nothing here asks again,
 *   because nothing here can; so a row that could not be sent is dropped
 *   once it is an hour old rather than mailed on an old answer.
 * - **The settings are read twice.** The Worker reads them to pick the
 *   reason a message goes out under, and the pass reads them again before
 *   it sends, so turning mail off stops what is already queued.
 * - **One message per person per change**, to the address on their account.
 *   It names the thread, quotes the comment and links to the page; the
 *   footer says why they got it and where to change that, and a mail
 *   client's unsubscribe button turns their mail off without a sign-in
 *   (`List-Unsubscribe`, RFC 8058; client-core `git-notifications.ts` has the
 *   token).
 *
 * Postgres and the mail transport only, and imported by the forge's Worker:
 * nothing here may reach plugin code or a socket driver.
 */
import { and, asc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  GIT_NOTIFICATION_KINDS,
  GIT_NOTIFICATION_UNSUBSCRIBE_PATH,
  type GitNotificationAction,
  type GitNotificationKind,
  type GitNotificationSettings,
  disabledGitNotificationKinds,
  gitNotificationExcerpt,
  gitNotificationSettingsOf,
  signGitUnsubscribeToken,
  wantedGitNotificationKind,
} from "@infrawrench/client-core";

import { gitBaseUrl } from "../ci/source.js";
import { db } from "../db/client.js";
import {
  gitIssues,
  gitNamespaces,
  gitNotificationSettings,
  gitNotifications,
  gitRepositories,
  users,
} from "../db/schema.js";
import { type EmailMessage, isEmailConfigured, sendEmails } from "../email.js";
import { emailButton, emailDocument, escapeHtml } from "../email-html.js";

/** A row that could not be sent is dropped once it is this old. */
export const GIT_NOTIFICATION_SEND_WINDOW_MS = 60 * 60 * 1000;
/** Every row is deleted this long after it was written. */
export const GIT_NOTIFICATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** How many times a row is taken before it is left alone. */
export const GIT_NOTIFICATION_ATTEMPTS = 3;
/** How many people one change tells. */
export const GIT_NOTIFICATION_RECIPIENT_LIMIT = 50;

// --- Settings ---

const settingsColumns = {
  userId: gitNotificationSettings.userId,
  emailEnabled: gitNotificationSettings.emailEnabled,
  disabledKinds: gitNotificationSettings.disabledKinds,
};

/** A person's settings. Everything on for someone who has never changed them. */
export async function getGitNotificationSettings(userId: string): Promise<GitNotificationSettings> {
  const [row] = await db
    .select(settingsColumns)
    .from(gitNotificationSettings)
    .where(eq(gitNotificationSettings.userId, userId))
    .limit(1);
  return gitNotificationSettingsOf(row);
}

/** These people's settings, by id. Everyone asked for is in the answer. */
export async function gitNotificationSettingsFor(
  userIds: readonly string[],
): Promise<Map<string, GitNotificationSettings>> {
  const unique = [...new Set(userIds)];
  const found = new Map<string, GitNotificationSettings>();
  if (unique.length === 0) return found;
  const rows = await db
    .select(settingsColumns)
    .from(gitNotificationSettings)
    .where(inArray(gitNotificationSettings.userId, unique));
  for (const row of rows) found.set(row.userId, gitNotificationSettingsOf(row));
  for (const userId of unique) {
    if (!found.has(userId)) found.set(userId, gitNotificationSettingsOf(null));
  }
  return found;
}

/** Replace a person's settings. */
export async function setGitNotificationSettings(
  userId: string,
  settings: GitNotificationSettings,
  now: Date = new Date(),
): Promise<GitNotificationSettings> {
  const values = {
    emailEnabled: settings.email,
    disabledKinds: disabledGitNotificationKinds(settings),
    updatedAt: now,
  };
  const [row] = await db
    .insert(gitNotificationSettings)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: gitNotificationSettings.userId, set: values })
    .returning(settingsColumns);
  return gitNotificationSettingsOf(row);
}

/**
 * Turn a person's mail off and leave their kinds as they are: what the
 * unsubscribe link does. False when there is no such person.
 */
export async function unsubscribeGitNotifications(
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [person] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!person) return false;
  await db
    .insert(gitNotificationSettings)
    .values({ userId, emailEnabled: false, updatedAt: now })
    .onConflictDoUpdate({
      target: gitNotificationSettings.userId,
      set: { emailEnabled: false, updatedAt: now },
    });
  return true;
}

// --- The queue ---

export interface GitNotificationToQueue {
  /** Who is told. The caller has checked they can read the repository. */
  userId: string;
  repositoryId: string;
  /** The issue or the branch page. */
  issueId: string;
  kind: GitNotificationKind;
  action: GitNotificationAction;
  actorUserId: string | null;
  /** The comment or the description, whole: it is cut here. */
  text?: string | undefined;
}

/** Queue one message per row. Returns how many were written. */
export async function queueGitNotifications(
  rows: readonly GitNotificationToQueue[],
  now: Date = new Date(),
): Promise<number> {
  if (rows.length === 0) return 0;
  await db.insert(gitNotifications).values(
    rows.map((row) => ({
      id: crypto.randomUUID(),
      userId: row.userId,
      repositoryId: row.repositoryId,
      issueId: row.issueId,
      kind: row.kind,
      action: row.action,
      actorUserId: row.actorUserId,
      excerpt: gitNotificationExcerpt(row.text ?? ""),
      createdAt: now,
    })),
  );
  return rows.length;
}

// --- The message ---

export interface GitNotificationMessageInput {
  to: string;
  kind: GitNotificationKind;
  action: GitNotificationAction;
  /** Who did it, as they are shown. Null: a job, or an account that is gone. */
  actor: string | null;
  owner: string;
  repository: string;
  number: number;
  title: string;
  isPullRequest: boolean;
  /** The thread's id: what a mail client groups a thread's messages by. */
  issueId: string;
  excerpt: string;
  forgeUrl: string;
  /** Where a mail client's unsubscribe button posts. Null leaves the header out. */
  unsubscribeUrl: string | null;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** What happened, in a sentence: "Ada commented on acme/api#12". */
function headline(input: GitNotificationMessageInput, thread: string): string {
  const who = input.actor ?? "Someone";
  switch (input.action) {
    case "opened":
      return `${who} mentioned you in ${thread}`;
    case "commented":
      return input.kind === "mention"
        ? `${who} mentioned you in a comment on ${thread}`
        : `${who} commented on ${thread}`;
    case "assigned":
      return `${who} assigned you to ${thread}`;
    case "approved":
      return `${who} approved ${thread}`;
    case "changes_requested":
      return `${who} requested changes on ${thread}`;
    case "reviewed":
      return input.kind === "mention"
        ? `${who} mentioned you in a review of ${thread}`
        : `${who} reviewed ${thread}`;
    case "closed":
      return `${who} closed ${thread}`;
    case "reopened":
      return `${who} reopened ${thread}`;
    case "merged":
      return `${who} merged ${thread}`;
  }
}

/** Why the person got it: the setting that would stop it. */
const REASON: Record<GitNotificationKind, string> = {
  mention: "you were mentioned",
  assigned: "you were assigned",
  review: "someone reviewed a branch you proposed",
  state: "it is yours: you opened it or are assigned to it",
  comment: "you take part in it: you opened it, are assigned to it or commented on it",
};

/** The address of a thread's page: an issue's, or a branch page's by its number. */
export function gitThreadUrl(input: {
  forgeUrl: string;
  owner: string;
  repository: string;
  number: number;
  isPullRequest: boolean;
}): string {
  const base = `${input.forgeUrl}/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repository)}`;
  return `${base}/${input.isPullRequest ? "pulls" : "issues"}/${input.number}`;
}

/** The message one row becomes. */
export function gitNotificationMessage(input: GitNotificationMessageInput): EmailMessage {
  const host = input.forgeUrl.replace(/^https?:\/\//, "");
  const title = oneLine(input.title);
  const thread = `${input.owner}/${input.repository}#${input.number}`;
  const said = headline(input, thread);
  const url = gitThreadUrl(input);
  const settingsUrl = `${input.forgeUrl}/settings/notifications`;
  const reason = `You are getting this because ${REASON[input.kind]}.`;
  const excerpt = input.excerpt.trim();
  // One id per thread, on this site's host: every message about a thread
  // answers it, so a mail client shows them as one conversation.
  const threadId = `<thread-${input.issueId}@${host.replace(/[^A-Za-z0-9.-]/g, "")}>`;
  return {
    to: input.to,
    // The same subject for every message about a thread, for the same reason.
    subject: `[${input.owner}/${input.repository}] ${title} (#${input.number})`,
    text: [
      `${said}: ${title}`,
      ...(excerpt === "" ? [] : ["", ...excerpt.split("\n").map((line) => `> ${line}`)]),
      "",
      url,
      "",
      "-- ",
      reason,
      `Change which emails you get: ${settingsUrl}`,
    ].join("\n"),
    html: emailDocument([
      `<p style="margin:0 0 12px;"><strong>${escapeHtml(said)}</strong>: ${escapeHtml(title)}</p>`,
      excerpt === ""
        ? ""
        : `<blockquote style="margin:0;padding:8px 12px;border-left:3px solid #d1d5db;color:#374151;white-space:pre-wrap;">${escapeHtml(excerpt)}</blockquote>`,
      emailButton(url, input.isPullRequest ? "Open the branch" : "Open the issue"),
      `<p style="margin:24px 0 0;font-size:12px;color:#6b7280;">${escapeHtml(reason)} <a href="${escapeHtml(settingsUrl)}" style="color:#6b7280;">Change which emails you get</a>.</p>`,
    ]),
    headers: {
      "In-Reply-To": threadId,
      References: threadId,
      ...(input.unsubscribeUrl === null
        ? {}
        : {
            "List-Unsubscribe": `<${input.unsubscribeUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          }),
    },
  };
}

/**
 * A person's unsubscribe address on the forge, or null when this deployment
 * has no key to sign it with: the message then goes without the header, and
 * its footer still links to the settings.
 */
export async function gitUnsubscribeUrl(userId: string): Promise<string | null> {
  const key = process.env["GIT_JOB_TOKEN_KEY"] ?? "";
  if (key.length < 32) return null;
  const token = await signGitUnsubscribeToken(key, userId);
  return `${gitBaseUrl()}${GIT_NOTIFICATION_UNSUBSCRIBE_PATH}?token=${encodeURIComponent(token)}`;
}

// --- The pass ---

export interface GitNotificationPassOptions {
  now?: Date;
  /** At most this many messages a pass. */
  limit?: number;
  /** In place of the mail transport: answers whether the message left. Tests read the mail here. */
  send?: (message: EmailMessage) => Promise<boolean>;
  /** In place of {@link gitUnsubscribeUrl}. */
  unsubscribeUrl?: (userId: string) => Promise<string | null>;
}

/**
 * The poller's pass: delete the rows that are a week old, drop the ones
 * nobody could send within the hour, then mail every row that is owed. A row
 * is taken by stamping `sent_at`, so two instances never mail one change
 * twice; a send that fails gives the row back, up to
 * {@link GIT_NOTIFICATION_ATTEMPTS} times. A person who has since turned
 * that kind of mail off keeps the row taken and gets nothing. Returns how
 * many messages left.
 */
export async function runGitNotificationPass(
  options: GitNotificationPassOptions = {},
): Promise<number> {
  const now = options.now ?? new Date();
  await db
    .delete(gitNotifications)
    .where(lt(gitNotifications.createdAt, new Date(now.getTime() - GIT_NOTIFICATION_RETENTION_MS)));
  const windowStart = new Date(now.getTime() - GIT_NOTIFICATION_SEND_WINDOW_MS);
  await db
    .delete(gitNotifications)
    .where(and(isNull(gitNotifications.sentAt), lt(gitNotifications.createdAt, windowStart)));
  // Without a mail provider nothing can be sent: the rows wait out their hour and go.
  if (options.send === undefined && !isEmailConfigured()) return 0;
  const send =
    options.send ??
    (async (message: EmailMessage) =>
      (await sendEmails([message], "git notification")).succeeded === 1);
  const unsubscribeUrl = options.unsubscribeUrl ?? gitUnsubscribeUrl;

  const actor = alias(users, "actor");
  const actorNamespace = alias(gitNamespaces, "actor_namespace");
  const owner = alias(gitNamespaces, "owner_namespace");
  const owed = and(
    isNull(gitNotifications.sentAt),
    lt(gitNotifications.attempts, GIT_NOTIFICATION_ATTEMPTS),
  );
  const rows = await db
    .select({
      id: gitNotifications.id,
      userId: gitNotifications.userId,
      issueId: gitNotifications.issueId,
      kind: gitNotifications.kind,
      action: gitNotifications.action,
      excerpt: gitNotifications.excerpt,
      to: users.email,
      owner: owner.slug,
      repository: gitRepositories.name,
      number: gitIssues.number,
      title: gitIssues.title,
      isPullRequest: gitIssues.isPullRequest,
      actor: sql<
        string | null
      >`coalesce(${actorNamespace.displayName}, ${actor.displayName}, ${actorNamespace.slug})`,
      emailEnabled: gitNotificationSettings.emailEnabled,
      disabledKinds: gitNotificationSettings.disabledKinds,
    })
    .from(gitNotifications)
    .innerJoin(users, eq(users.id, gitNotifications.userId))
    .innerJoin(gitRepositories, eq(gitRepositories.id, gitNotifications.repositoryId))
    .innerJoin(owner, eq(owner.id, gitRepositories.namespaceId))
    .innerJoin(gitIssues, eq(gitIssues.id, gitNotifications.issueId))
    .leftJoin(actor, eq(actor.id, gitNotifications.actorUserId))
    .leftJoin(actorNamespace, eq(actorNamespace.userId, gitNotifications.actorUserId))
    .leftJoin(gitNotificationSettings, eq(gitNotificationSettings.userId, gitNotifications.userId))
    .where(and(owed, gt(gitNotifications.createdAt, windowStart)))
    .orderBy(asc(gitNotifications.createdAt), asc(gitNotifications.id))
    .limit(options.limit ?? 50);

  let sent = 0;
  for (const row of rows) {
    const [taken] = await db
      .update(gitNotifications)
      .set({ sentAt: now, attempts: sql`${gitNotifications.attempts} + 1` })
      .where(and(eq(gitNotifications.id, row.id), owed))
      .returning({ id: gitNotifications.id });
    if (!taken) continue;
    // Asked again here: mail turned off since the change was made stops what was queued.
    const settings = gitNotificationSettingsOf(
      row.emailEnabled === null
        ? null
        : { emailEnabled: row.emailEnabled, disabledKinds: row.disabledKinds ?? [] },
    );
    if (
      !GIT_NOTIFICATION_KINDS.includes(row.kind) ||
      wantedGitNotificationKind(settings, [row.kind]) === null
    ) {
      continue;
    }
    const left = await (async () =>
      send(
        gitNotificationMessage({
          to: row.to,
          kind: row.kind,
          action: row.action,
          actor: row.actor,
          owner: row.owner,
          repository: row.repository,
          number: row.number,
          title: row.title,
          isPullRequest: row.isPullRequest,
          issueId: row.issueId,
          excerpt: row.excerpt,
          forgeUrl: gitBaseUrl(),
          unsubscribeUrl: await unsubscribeUrl(row.userId),
        }),
      ))().catch(() => false);
    if (left) sent += 1;
    else {
      // Given back: the next pass tries it again, while it has tries and time left.
      await db
        .update(gitNotifications)
        .set({ sentAt: null })
        .where(eq(gitNotifications.id, row.id));
    }
  }
  return sent;
}
