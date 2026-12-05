/**
 * `GITHUB_WEBHOOK_PATH` (`/-/github/webhook`): where the forge's GitHub App
 * sends its webhooks. Open to anyone, so nothing is read before the
 * signature (`X-Hub-Signature-256`, HMAC-SHA256 of the raw body under the
 * app's webhook secret) is checked, in constant time by WebCrypto.
 *
 * **A webhook says a run is owed, nothing more.** A push, an issue, a
 * comment or a pull request on a linked GitHub repository raises the link's
 * pending generation and sends a job; the run reads GitHub for itself
 * (`job.ts`). So a delivery lost, repeated or out of order changes nothing
 * but when the run happens, and the hourly check (`jobs/sweep.ts`) makes up
 * for one GitHub never sent.
 *
 * Three things are taken from the payload as they are, because no run
 * could read them back: a comment deleted on GitHub (its copy here is
 * deleted), a status or a check run on a commit (copied here, marked as
 * GitHub's), and the repository's new name or the app's lost access.
 * What the app itself wrote (its own statuses and check runs) is ignored.
 *
 * Nothing of a delivery is logged but its event name, and the answer says
 * nothing about which repositories are linked.
 */
import { Option, Schema } from "effect";
import type { GitStatusState } from "@infrawrench/server-core/db/schema";
import type { Env } from "../env";
import { enqueueJob } from "../jobs/consumer";
import { describeError } from "../http/log";
import { githubAppConfig } from "./app";
import {
  disableLinks,
  linkForGithubRepository,
  markGithubRepositoryPending,
  renameGithubRepository,
} from "./links";
import { deleteLinkedComment, upsertGithubStatus } from "./threads-store";

/** GitHub sends at most 25 MB; anything larger is not a delivery. */
const MAX_BODY_BYTES = 26 * 1024 * 1024;

const answer = (status: number): Response =>
  new Response(null, { status, headers: { "cache-control": "no-store" } });

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
};

/** The body, read no further than the limit (a delivery with no length is not held whole), or null past it. */
const boundedBody = async (request: Request): Promise<Uint8Array<ArrayBuffer> | null> => {
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
};

/** Whether `signature` (`sha256=<hex>`) is the body's HMAC under `secret`. */
export const verifySignature = async (
  secret: string,
  body: Uint8Array<ArrayBuffer>,
  signature: string | null,
): Promise<boolean> => {
  if (signature === null || !signature.startsWith("sha256=")) return false;
  const expected = hexToBytes(signature.slice("sha256=".length));
  if (expected === null) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("HMAC", key, expected, body);
};

const lenient = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const Delivery = Schema.Struct({
  action: lenient(Schema.String),
  repository: lenient(
    Schema.Struct({
      id: Schema.Finite,
      name: Schema.String,
      owner: Schema.Struct({ login: Schema.String }),
    }),
  ),
  installation: lenient(Schema.Struct({ id: Schema.Finite })),
  sender: lenient(Schema.Struct({ login: Schema.String })),
  comment: lenient(Schema.Struct({ id: Schema.Finite })),
  // `status`
  sha: lenient(Schema.String),
  state: lenient(Schema.String),
  context: lenient(Schema.String),
  description: lenient(Schema.String),
  target_url: lenient(Schema.String),
  // `check_run`
  check_run: lenient(
    Schema.Struct({
      name: Schema.String,
      head_sha: Schema.String,
      status: Schema.String,
      conclusion: lenient(Schema.String),
      html_url: lenient(Schema.String),
      details_url: lenient(Schema.String),
      output: lenient(Schema.Struct({ title: lenient(Schema.String) })),
      app: lenient(Schema.Struct({ id: Schema.Finite })),
    }),
  ),
  // `installation_repositories`
  repositories_removed: lenient(Schema.Array(Schema.Struct({ id: Schema.Finite }))),
});
type Delivery = typeof Delivery.Type;

/** A check run's state as a commit status here. */
export const checkRunState = (
  status: string,
  conclusion: string | null | undefined,
): GitStatusState => {
  if (status !== "completed") return "pending";
  switch (conclusion) {
    case "success":
    case "neutral":
      return "success";
    case "skipped":
      return "skipped";
    case "cancelled":
    case "stale":
      return "error";
    default:
      return "failure";
  }
};

/** What GitHub's statuses API reports; `skipped` is only ever a check run's. */
const STATUS_STATES = new Set<GitStatusState>(["pending", "success", "failure", "error"]);
const SHA = /^[0-9a-f]{40}$/;
/** A link GitHub gave, kept as the API keeps one a person reports: `http(s)`, at most 2 000 characters. */
const linkOf = (...candidates: ReadonlyArray<string | null | undefined>): string | null => {
  for (const candidate of candidates) {
    if (!candidate || candidate.length > 2000) continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === "https:" || url.protocol === "http:") return url.toString();
    } catch {
      // Not an address: the next one, or none.
    }
  }
  return null;
};
const REPOSITORY_EVENTS = new Set([
  "push",
  "create",
  "delete",
  "issues",
  "issue_comment",
  "pull_request",
  "label",
]);

export interface WebhookDeps {
  readonly enqueue: (linkId: string) => Promise<unknown>;
}

/** Call inside `withDb`. */
export const handleGithubWebhook = async (
  request: Request,
  env: Env,
  deps: WebhookDeps = { enqueue: (linkId) => enqueueJob(env, { type: "github-sync", linkId }) },
): Promise<Response> => {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  const config = githubAppConfig(env);
  if (config === null) return answer(404);
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return answer(413);
  const body = await boundedBody(request);
  if (body === null) return answer(413);
  if (
    !(await verifySignature(config.webhookSecret, body, request.headers.get("x-hub-signature-256")))
  ) {
    return answer(401);
  }
  const event = request.headers.get("x-github-event") ?? "";
  let delivery: Delivery;
  try {
    const decoded = Schema.decodeUnknownOption(Delivery)(
      JSON.parse(new TextDecoder().decode(body)),
    );
    if (Option.isNone(decoded)) return answer(400);
    delivery = decoded.value;
  } catch {
    return answer(400);
  }
  try {
    await handleDelivery(event, delivery, config.slug, Number(config.appId), deps);
  } catch (error) {
    console.error(`[git] a GitHub ${event.slice(0, 40)} delivery failed: ${describeError(error)}`);
    return answer(500);
  }
  return answer(202);
};

const handleDelivery = async (
  event: string,
  delivery: Delivery,
  slug: string,
  appId: number,
  deps: WebhookDeps,
): Promise<void> => {
  const repository = delivery.repository ?? null;
  const fromApp = delivery.sender?.login === `${slug}[bot]`;

  if (event === "installation") {
    if ((delivery.action === "deleted" || delivery.action === "suspend") && delivery.installation) {
      await disableLinks(
        { installationId: delivery.installation.id },
        "The forge's GitHub App was removed from the GitHub account, or suspended there: install it again and turn the link back on",
      );
    }
    return;
  }
  if (event === "installation_repositories") {
    for (const removed of delivery.repositories_removed ?? []) {
      await disableLinks(
        { githubRepoId: removed.id },
        "The GitHub repository was taken out of the forge's GitHub App: add it back and turn the link back on",
      );
    }
    return;
  }
  if (repository === null) return;

  if (event === "repository") {
    if (delivery.action === "renamed" || delivery.action === "transferred") {
      await renameGithubRepository(repository.id, repository.owner.login, repository.name);
    }
    return;
  }

  if (event === "status") {
    if (fromApp || !delivery.sha || !SHA.test(delivery.sha) || !delivery.context) return;
    const state = delivery.state as GitStatusState;
    if (!STATUS_STATES.has(state)) return;
    const link = await linkForGithubRepository(repository.id);
    if (!link?.enabled || !link.syncStatuses) return;
    await upsertGithubStatus({
      repositoryId: link.repositoryId,
      sha: delivery.sha,
      context: delivery.context.slice(0, 255),
      state,
      description: delivery.description?.slice(0, 1000) ?? null,
      targetUrl: linkOf(delivery.target_url),
    });
    return;
  }

  if (event === "check_run") {
    const run = delivery.check_run;
    if (!run || run.app?.id === appId || !SHA.test(run.head_sha)) return;
    const link = await linkForGithubRepository(repository.id);
    if (!link?.enabled || !link.syncStatuses) return;
    await upsertGithubStatus({
      repositoryId: link.repositoryId,
      sha: run.head_sha,
      context: run.name.slice(0, 255),
      state: checkRunState(run.status, run.conclusion),
      description: run.output?.title?.slice(0, 1000) ?? null,
      targetUrl: linkOf(run.html_url, run.details_url),
    });
    return;
  }

  if (!REPOSITORY_EVENTS.has(event)) return;
  if (event === "issue_comment" && delivery.action === "deleted" && delivery.comment) {
    const link = await linkForGithubRepository(repository.id);
    if (link?.enabled) await deleteLinkedComment(link.id, delivery.comment.id);
  }
  // The app's own writes (its pushes, the issues and comments it posted) were made by a run that already has both sides equal.
  if (fromApp) return;
  const linkId = await markGithubRepositoryPending(repository.id);
  if (linkId !== null) await deps.enqueue(linkId);
};
