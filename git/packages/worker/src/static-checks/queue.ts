/**
 * The static queue (`infrawrench-git-static`): where a static check's run
 * and a cryptography inventory scan wait, and where they run.
 *
 * **A queue of its own.** Not the push queue, where a whole tree's scan
 * would sit in front of other repositories' pushes; and not the review
 * queue, whose consumer waits minutes on a model, so a static result would
 * wait behind a slow one. Static checks have no model: they finish in the
 * time it takes to read the changed files.
 *
 * **A message names a row and nothing else**: a version's run
 * (`git_static_runs`, `runner.ts`) or an inventory scan
 * (`git_crypto_scans`, `crypto-inventory.ts`). The row holds the state and
 * the lease, so a message delivered twice finds the work done or held, and
 * one that is lost is sent again by the sweep, every two minutes. The
 * queue's own retry is only for a failure of the consumer (the database or
 * the storage away), never of the work.
 */
import type { MessageBatch } from "@cloudflare/workers-types/index";
import { withDb } from "../db/client";
import type { Env, GitStaticMessage } from "../env";
import { describeError } from "../http/log";
import { type RepoReaderFactory, repoReaderFor } from "../repo/select";
import type { BlobResultStore } from "./crypto-cache";

export interface StaticQueueDeps {
  readonly readers?: RepoReaderFactory | undefined;
  readonly blobResults?: BlobResultStore | undefined;
  readonly now?: (() => number) | undefined;
}

/**
 * Send a message. False where the queue is not bound (tests, a Worker
 * deployed before the queue was made): the row waits for the sweep, which
 * then runs a few itself.
 */
export const enqueueStatic = async (
  env: Pick<Env, "STATIC">,
  message: GitStaticMessage,
  delaySeconds = 0,
): Promise<boolean> => {
  if (!env.STATIC) return false;
  await env.STATIC.send(message, delaySeconds > 0 ? { delaySeconds } : undefined);
  return true;
};

/** Send, and leave a failed send to the sweep. */
export const enqueueStaticQuietly = async (
  env: Pick<Env, "STATIC">,
  message: GitStaticMessage,
): Promise<void> => {
  try {
    await enqueueStatic(env, message);
  } catch (error) {
    console.error(`[git] could not send ${nameOf(message)}: ${describeError(error)}`);
  }
};

/** What a message is about, for a log line: a kind and a row id. */
const nameOf = (message: GitStaticMessage): string =>
  message.type === "static-run"
    ? `static run ${message.runId}`
    : `cryptography scan ${message.scanId}`;

/** Runs one message's work. `busy`: somebody holds the row inside its lease. */
export const runStaticMessage = async (
  env: Env,
  message: GitStaticMessage,
  deps: StaticQueueDeps = {},
): Promise<"done" | "failed" | "ignored" | "busy"> => {
  const shared = {
    env,
    readers: deps.readers ?? repoReaderFor,
    blobResults: deps.blobResults,
    now: deps.now,
  };
  if (message.type === "static-run") {
    return (await import("./runner")).runStaticRun(message.runId, shared);
  }
  const outcome = await (await import("./crypto-inventory")).runCryptoScan(message.scanId, shared);
  if (outcome === "done") await assessAfterScan(env, message.scanId);
  return outcome;
};

/**
 * A finished scan may be followed by an AI assessment of what it found
 * (`review/crypto-assessment.ts`). Only queued from here, on the review
 * queue: this consumer never asks a model, and a scan that finished stays
 * finished whether or not the assessment could be queued.
 */
const assessAfterScan = async (env: Env, scanId: string): Promise<void> => {
  try {
    await (await import("../review/crypto-assessment")).queueAssessmentAfterScan(env, scanId);
  } catch (error) {
    console.error(
      `[git] could not queue an assessment after cryptography scan ${scanId}: ${describeError(error)}`,
    );
  }
};

/** How long before a row that is held is asked about again. */
const BUSY_DELAY_SECONDS = 120;

/**
 * Works through a batch and settles each message: acknowledged when its row
 * was worked on or needs nothing, asked for again later when somebody holds
 * the row, and retried when the consumer itself failed.
 */
export const settleStaticBatch = async (
  batch: Pick<MessageBatch<GitStaticMessage>, "messages">,
  env: Env,
  deps: StaticQueueDeps = {},
): Promise<void> => {
  for (const message of batch.messages) {
    try {
      const outcome = await runStaticMessage(env, message.body, deps);
      if (outcome === "busy") message.retry({ delaySeconds: BUSY_DELAY_SECONDS });
      else message.ack();
    } catch (error) {
      console.error(
        `[git] ${nameOf(message.body)} could not be worked on and will be retried: ${describeError(error)}`,
      );
      message.retry({ delaySeconds: 30 });
    }
  }
};

/** The Worker's `queue` handler for the static queue: one database client for the batch. */
export const consumeStatic = async (
  batch: MessageBatch<GitStaticMessage>,
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  deps: StaticQueueDeps = {},
): Promise<void> => {
  await withDb(env, ctx, () => settleStaticBatch(batch, env, deps));
};

export interface StaticSweepResult {
  readonly resent: number;
  readonly failed: number;
  /** Run by the sweep itself, where there is no queue. */
  readonly ran: number;
}

/** A row older than this that nothing has finished is looked at. */
const RESEND_AFTER_MS = 2 * 60_000;
/** A row that has waited this long is given up on. */
const TOO_LONG_MS = 3 * 60 * 60_000;
/** Most rows the sweep runs itself when there is no queue to send them to. */
const INLINE = 2;

/**
 * Every two minutes (the Worker's cron trigger): no run and no scan is left
 * waiting. What is queued and was never picked up, and what is running past
 * its lease (its consumer died), is sent again; a delivery then takes it
 * over. What has waited three hours is failed.
 */
export const sweepStatic = async (
  env: Env,
  deps: StaticQueueDeps = {},
): Promise<StaticSweepResult> => {
  const [{ activeStaticRunsBefore, finishStaticRun }, { activeCryptoScansBefore, failCryptoScan }] =
    await Promise.all([import("./store"), import("./crypto-store")]);
  const now = new Date((deps.now ?? Date.now)());
  const before = new Date(now.getTime() - RESEND_AFTER_MS);
  const [runs, scans] = await Promise.all([
    activeStaticRunsBefore(before, 500),
    activeCryptoScansBefore(before, 500),
  ]);
  let resent = 0;
  let failed = 0;
  let ran = 0;
  const due: GitStaticMessage[] = [];
  for (const run of runs) {
    if (now.getTime() - run.createdAt.getTime() > TOO_LONG_MS) {
      const ended = await finishStaticRun(
        run.id,
        { status: "failed", error: "The checks were never finished" },
        now,
      );
      if (ended) failed++;
    } else if (run.status === "queued" || (run.leaseExpiresAt ?? now) <= now) {
      due.push({ type: "static-run", runId: run.id });
    }
  }
  for (const scan of scans) {
    if (now.getTime() - scan.createdAt.getTime() > TOO_LONG_MS) {
      if (await failCryptoScan(scan.id, "The scan was never finished", now)) failed++;
    } else if (scan.status === "queued" || (scan.leaseExpiresAt ?? now) <= now) {
      due.push({ type: "crypto-scan", scanId: scan.id });
    }
  }
  for (const message of due) {
    try {
      if (await enqueueStatic(env, message)) resent++;
      else if (ran < INLINE) {
        ran++;
        await runStaticMessage(env, message, deps);
      }
    } catch (error) {
      console.error(`[git] a swept ${nameOf(message)} failed: ${describeError(error)}`);
    }
  }
  return { resent, failed, ran };
};
