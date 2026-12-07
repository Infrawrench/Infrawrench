/**
 * `GIT_NOTIFICATION_UNSUBSCRIBE_PATH` (`/-/notifications/unsubscribe`): what
 * the `List-Unsubscribe` header of a notification names. A mail client's
 * unsubscribe button posts here (RFC 8058), with no session and no page:
 * the token in the query is the whole request, and all it can do is turn
 * off the mail of the person it was signed for (client-core
 * `git-notifications.ts`). They turn it back on under Settings >
 * Notifications.
 *
 * **Only a `POST` changes anything.** A mail scanner that follows the link
 * sends a `GET`, which goes to the settings page and unsubscribes nobody.
 *
 * The answer is the same for a token that is good, one that is not and a
 * person who is gone, and nothing of the request is logged: the token is in
 * its query string.
 */
import {
  GIT_NOTIFICATION_UNSUBSCRIBE_PATH,
  verifyGitUnsubscribeToken,
} from "@infrawrench/client-core";
import { unsubscribeGitNotifications } from "@infrawrench/server-core/git/notifications";
import type { Env } from "../env";
import { describeError } from "../http/log";

export { GIT_NOTIFICATION_UNSUBSCRIBE_PATH };

/** Where a person changes what they are mailed. */
const SETTINGS_PATH = "/settings/notifications";

const text = (body: string, status: number, headers: Record<string, string> = {}): Response =>
  new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });

export const handleUnsubscribe = async (
  request: Request,
  env: Pick<Env, "GIT_JOB_TOKEN_KEY">,
): Promise<Response> => {
  if (request.method === "GET" || request.method === "HEAD") {
    return new Response(null, {
      status: 303,
      headers: { location: SETTINGS_PATH, "cache-control": "no-store" },
    });
  }
  if (request.method !== "POST") return text("Method Not Allowed\n", 405, { allow: "GET, POST" });
  const token = new URL(request.url).searchParams.get("token");
  if (!token) return text("This link is missing its token\n", 400);
  try {
    const userId = await verifyGitUnsubscribeToken(env.GIT_JOB_TOKEN_KEY ?? "", token);
    if (userId !== null) await unsubscribeGitNotifications(userId);
  } catch (error) {
    console.error(`[git] an unsubscribe could not be recorded: ${describeError(error)}`);
    return text("That did not work. Try again, or change it in your settings\n", 503);
  }
  return text("You will get no more notification emails\n", 200);
};
