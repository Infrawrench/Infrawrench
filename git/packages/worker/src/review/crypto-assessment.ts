/**
 * An AI assessment of a repository's cryptography inventory: a model reads
 * the code around what the static scanner found on the default branch and
 * says, of each group of hits, whether it is real code, a test, a document
 * or vendored, what the key protects and for how long, whether the
 * algorithm is configurable, and one migration step.
 *
 * - **On top of the static inventory, never in its place.** What it writes
 *   is `git_crypto_assessments`, apart from the assets. It has two tools
 *   that read the repository at the scanned commit and one that records an
 *   assessment. Nothing it can call changes, dismisses or removes an asset:
 *   a use it calls a test fixture is still in the inventory, its counts and
 *   its CBOM.
 * - **When.** After a scan of the default branch finishes
 *   ({@link queueAssessmentAfterScan}), for the assets nothing has assessed
 *   yet, while review agents are on for the repository and its `crypto`
 *   reviewer's `assessInventory` option is not off; and when someone with
 *   `write` presses Assess with AI, for the assets that have none and, once
 *   every asset has one, for all of them again. **Never by itself for a
 *   fork**: anyone can fork a repository and push to it, so a fork is
 *   assessed only when a person asks.
 * - **Bounded and billed as a review run is**: a row named by a message on
 *   the review queue, claimed by lease; the run's deadline, model calls and
 *   budget (`./policy.ts`); a number of groups a run (`crypto/assess.ts`);
 *   the organisation's AI spend pool, asked before the first model call and
 *   written to as the run ends, under the same source as its reviews
 *   (`git-review:<repository>`).
 * - **Never logged.** The prompt and the answers are the repository's code.
 *   A failed model call is kept as its class and status
 *   (`describeModelError`), and everything stored of an answer goes through
 *   `maskSecrets` (`./crypto-assessment-store.ts`).
 */
import type Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_CRYPTO_REVIEW_OPTIONS } from "@infrawrench/git-contract";
import {
  AiSpendCapExceededError,
  recordWorkflowAiUsage,
  releaseAiSpendReservation,
  reserveAiSpend,
} from "@infrawrench/server-core/billing/ai-usage";
import {
  CRYPTO_ASSESSMENT_INPUT_PROPERTIES,
  CRYPTO_ASSESSMENT_LIMITS,
  CRYPTO_ASSESSMENT_REQUIRED,
  CRYPTO_INVENTORY_SYSTEM_PROMPT,
  type CryptoHitGroup,
  cryptoAssessmentSummary,
  cryptoInventoryBrief,
  groupCryptoHits,
  parseCryptoAssessment,
} from "@infrawrench/server-core/crypto/assess";
import { locatorOf } from "../api/context";
import { type RepositoryWithOwner, getRepositoryById } from "../db/repositories";
import { type ReviewSettingsValue, getReviewSettings } from "../db/review";
import type { Env } from "../env";
import { describeError } from "../http/log";
import type { RepoReader } from "../repo/reader";
import type { RepoReaderFactory } from "../repo/select";
import { defaultBranchCryptoInventory } from "../static-checks/crypto-inventory";
import { getCryptoScan } from "../static-checks/crypto-store";
import {
  type CryptoAssessmentRunRow,
  addCryptoAssessmentUsage,
  assessmentsOfScan,
  claimCryptoAssessmentRun,
  finishCryptoAssessmentRun,
  getCryptoAssessmentRun,
  queueCryptoAssessmentRun,
  releaseCryptoAssessmentRun,
  scanHasUnassessed,
  writeCryptoAssessments,
} from "./crypto-assessment-store";
import { converse } from "./loop";
import type { ReviewModel } from "./model";
import { REVIEW_POINTS, reviewPointOptionsOf } from "./points";
import { REVIEW_LIMITS, type ReviewLimits, reviewAvailability } from "./policy";
import { SPEND_CAP_REACHED, reviewUsageSource } from "./runner";
import {
  ToolRefusal,
  answerTool,
  listDirectoryAt,
  readFileAt,
  requiredText,
  toolInput,
} from "./tools";

/** The model an assessment runs on, and how hard it thinks: the `crypto` review point's. */
export const cryptoAssessmentModel = () => ({
  model: REVIEW_POINTS.crypto.model,
  effort: REVIEW_POINTS.crypto.effort,
});

export const REVIEW_AGENTS_OFF =
  "Review agents are off for this repository: an administrator turns them on in its settings";

/** Whether a finished scan is followed by an assessment by itself, for this repository's settings. */
export const assessesInventoryAfterScan = (settings: ReviewSettingsValue): boolean => {
  const options = reviewPointOptionsOf("crypto", settings.reviewPointOptions) as
    { readonly assessInventory?: boolean } | undefined;
  return (
    settings.reviewAgentsEnabled &&
    (options?.assessInventory ?? DEFAULT_CRYPTO_REVIEW_OPTIONS.assessInventory)
  );
};

/** Send a run to the review queue. False where the queue is not bound: the run waits for the sweep. */
export const enqueueCryptoAssessment = async (
  env: Pick<Env, "REVIEWS">,
  runId: string,
): Promise<boolean> => {
  if (!env.REVIEWS) return false;
  await env.REVIEWS.send({ type: "crypto-assessment", runId });
  return true;
};

/** Send, and leave a failed send to the sweep. */
export const enqueueCryptoAssessmentQuietly = async (
  env: Pick<Env, "REVIEWS">,
  runId: string,
): Promise<void> => {
  try {
    await enqueueCryptoAssessment(env, runId);
  } catch (error) {
    console.error(`[git] could not send cryptography assessment ${runId}: ${describeError(error)}`);
  }
};

/**
 * After a scan of the default branch has finished: queue an assessment of
 * what it found that nothing has assessed, when the repository's settings
 * say so and somebody can be billed. Answers the run's id, or null when
 * none was queued. Decided before a row is made, so a repository without
 * review agents gathers no skipped runs.
 */
export const queueAssessmentAfterScan = async (
  env: Pick<Env, "REVIEWS">,
  scanId: string,
  configured?: boolean,
): Promise<string | null> => {
  const scan = await getCryptoScan(scanId);
  if (!scan || scan.status !== "done") return null;
  const repo = await getRepositoryById(scan.repositoryId);
  if (!repo) return null;
  // Anyone can fork a repository and push to their fork: a fork is assessed when a person asks.
  if (repo.repository.isFork) return null;
  if (!reviewAvailability(repo, configured).available) return null;
  if (!assessesInventoryAfterScan(await getReviewSettings(repo.repository.id))) return null;
  if (!(await scanHasUnassessed(scan.id))) return null;
  const { row, queued } = await queueCryptoAssessmentRun({
    repositoryId: repo.repository.id,
    trigger: "scan",
    requestedByUserId: null,
  });
  if (queued) await enqueueCryptoAssessmentQuietly(env, row.id);
  return queued ? row.id : null;
};

export interface AssessmentDeps {
  readonly env: Env;
  readonly readers: RepoReaderFactory;
  /** Built when the model is about to be asked, so a skipped run needs none. */
  readonly model: () => ReviewModel;
  readonly limits?: ReviewLimits | undefined;
  readonly now?: (() => number) | undefined;
  /** Whether Claude is configured. The deployment's own answer when left out. */
  readonly configured?: boolean | undefined;
  /** Which delivery of the run's message this is: 1 for the first. */
  readonly attempt?: number | undefined;
}

export type AssessmentOutcome = "done" | "failed" | "ignored" | "busy";

interface Ended {
  readonly status: "done" | "failed";
  readonly error: string | null;
  readonly scanId?: string | null;
  readonly groupsCount?: number;
  readonly assessedCount?: number;
  readonly groupsLeft?: number;
}

const skipped = (reason: string): Ended => ({ status: "failed", error: `Skipped: ${reason}` });

/** What the model can call. Two read the repository at the scanned commit; one records an assessment. */
export const ASSESSMENT_TOOLS: Anthropic.Tool[] = [
  {
    name: "read_file",
    description:
      "Read a file as it is at the scanned commit, with line numbers. Use it for the code around a hit: what calls it, what it is given, whether it is a test. Reads 400 lines from `start_line` unless `end_line` says otherwise.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "From the repository root." },
        start_line: { type: "integer", minimum: 1 },
        end_line: { type: "integer", minimum: 1 },
      },
      required: ["path"],
    },
  },
  {
    name: "list_directory",
    description:
      "List a directory at the scanned commit: its files and directories. An empty path is the repository root. There is no search: walk to what you need.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  {
    name: "record_assessment",
    description:
      "Record your assessment of one group of hits, named by its id (`g1`, `g2`, ...). It is kept beside the scanner's rows for that group and shown as written by a model; it changes nothing about them. Recording a group again replaces what you said of it.",
    input_schema: {
      type: "object",
      properties: {
        group: { type: "string", description: "The group's id, as given: `g1`, `g2`, ..." },
        ...CRYPTO_ASSESSMENT_INPUT_PROPERTIES,
      },
      required: ["group", ...CRYPTO_ASSESSMENT_REQUIRED],
    },
  },
];

interface Assessing {
  readonly repositoryId: string;
  readonly scanId: string;
  readonly commitOid: string;
  readonly reader: RepoReader;
  readonly groups: readonly CryptoHitGroup[];
  readonly model: string;
  readonly now: () => number;
  /** The ids of the groups an assessment was recorded of. */
  readonly assessed: Set<string>;
}

const recordAssessment = async (cx: Assessing, input: Record<string, unknown>): Promise<string> => {
  const id = requiredText(input, "group").trim();
  const group = cx.groups.find((candidate) => candidate.id === id);
  if (!group) {
    throw new ToolRefusal(
      `There is no group \`${id}\`. The groups are ${cx.groups[0]?.id ?? "g1"} to ${cx.groups.at(-1)?.id ?? "g1"}`,
    );
  }
  const parsed = parseCryptoAssessment(input);
  if ("refused" in parsed) throw new ToolRefusal(parsed.refused);
  const written = await writeCryptoAssessments({
    repositoryId: cx.repositoryId,
    scanId: cx.scanId,
    group: group.label,
    assetKeys: group.hits.map((hit) => hit.key),
    assessment: {
      verdict: parsed.assessment.verdict,
      summary: cryptoAssessmentSummary(parsed.assessment),
      migrationStep: parsed.assessment.migrationStep,
    },
    model: cx.model,
    now: new Date(cx.now()),
  });
  if (!written) {
    throw new ToolRefusal(
      "The default branch was scanned again while you worked, so this inventory has been replaced. Stop here: nothing more can be recorded",
    );
  }
  cx.assessed.add(group.id);
  return `Recorded for ${group.hits.length} hit${group.hits.length === 1 ? "" : "s"} in ${group.path}.`;
};

const runAssessmentTool = (
  cx: Assessing,
  limits: ReviewLimits,
  name: string,
  input: unknown,
): Promise<{ readonly content: string; readonly isError: boolean }> => {
  const args = toolInput(input);
  return answerTool(limits.toolResultChars, async () => {
    if (name === "read_file") return readFileAt(cx.reader, cx.commitOid, args);
    if (name === "list_directory") return listDirectoryAt(cx.reader, cx.commitOid, args);
    if (name === "record_assessment") return recordAssessment(cx, args);
    throw new ToolRefusal(`There is no tool called ${name}`);
  });
};

/** What the run is of, or how it ends without a model. */
const prepare = async (
  run: CryptoAssessmentRunRow,
  deps: AssessmentDeps,
): Promise<
  | Ended
  | {
      readonly repo: RepositoryWithOwner;
      readonly organizationId: string;
      readonly scanId: string;
      readonly commitOid: string;
      readonly groups: CryptoHitGroup[];
      readonly groupsLeft: number;
    }
> => {
  const repo = await getRepositoryById(run.repositoryId);
  if (!repo) return skipped("the repository is gone");
  const availability = reviewAvailability(repo, deps.configured);
  if (!availability.available) return skipped(availability.reason);
  const settings = await getReviewSettings(repo.repository.id);
  if (!settings.reviewAgentsEnabled) return skipped(REVIEW_AGENTS_OFF);
  if (run.trigger === "scan") {
    // Decided again as the run starts: the settings may have changed since it was queued.
    if (repo.repository.isFork) return skipped("a fork is assessed when a person asks");
    if (!assessesInventoryAfterScan(settings)) {
      return skipped("assessing the inventory after a scan is off for this repository");
    }
  }
  const inventory = await defaultBranchCryptoInventory(repo.repository.id);
  if (!inventory) return skipped("the default branch has not been scanned yet");
  const open = inventory.assets
    .filter((entry) => !entry.dismissed)
    .map((entry) => ({ key: entry.key, asset: entry.asset }));
  // What nothing has assessed comes first, so run after run works through a large inventory.
  const already = await assessmentsOfScan(inventory.scan.id);
  const unassessed = groupCryptoHits(open.filter((entry) => !already.has(entry.key)));
  // After a scan that is all there is to do. A person who asks when every asset has
  // an assessment gets them all made again.
  const groups =
    unassessed.length > 0 || run.trigger === "scan" ? unassessed : groupCryptoHits(open);
  const shown = groups.slice(0, CRYPTO_ASSESSMENT_LIMITS.maxGroups).map((group, index) => ({
    ...group,
    id: `g${index + 1}`,
  }));
  return {
    repo,
    organizationId: availability.organizationId,
    scanId: inventory.scan.id,
    commitOid: inventory.scan.commitOid,
    groups: shown,
    groupsLeft: groups.length - shown.length,
  };
};

const assess = async (
  run: CryptoAssessmentRunRow,
  deps: AssessmentDeps,
  limits: ReviewLimits,
  startedAt: number,
): Promise<Ended> => {
  const now = deps.now ?? Date.now;
  const prepared = await prepare(run, deps);
  if ("status" in prepared) return prepared;
  const { repo, organizationId, scanId, commitOid, groups, groupsLeft } = prepared;
  const counts = { scanId, groupsCount: groups.length, groupsLeft };
  // Nothing to ask about: no model, nothing held from the pool.
  if (groups.length === 0) return { status: "done", error: null, ...counts, assessedCount: 0 };

  let reservation: string;
  try {
    reservation = await reserveAiSpend(organizationId, limits.reserveMicrosPerReviewer);
  } catch (error) {
    if (error instanceof AiSpendCapExceededError) {
      return { status: "failed", error: SPEND_CAP_REACHED, ...counts, assessedCount: 0 };
    }
    throw error;
  }
  const { model: modelId, effort } = cryptoAssessmentModel();
  const cx: Assessing = {
    repositoryId: repo.repository.id,
    scanId,
    commitOid,
    reader: deps.readers(deps.env, locatorOf(repo)),
    groups,
    model: modelId,
    now,
    assessed: new Set(),
  };
  try {
    const result = await converse({
      model: deps.model(),
      modelId,
      effort,
      system: CRYPTO_INVENTORY_SYSTEM_PROMPT,
      tools: ASSESSMENT_TOOLS,
      brief: cryptoInventoryBrief({
        repository: `${repo.owner.slug}/${repo.repository.name}`,
        branch: repo.repository.defaultBranch,
        commit: commitOid,
        groups,
        groupsLeftOut: groupsLeft,
      }),
      limits,
      deadline: startedAt + limits.deadlineMs,
      now,
      runTool: (name, input) => runAssessmentTool(cx, limits, name, input),
      declined: "the model declined to assess this repository",
    });
    if (result.turns > 0) {
      // The organisation's pool first, then the run: what is on the run was billed.
      const costMicros = await recordWorkflowAiUsage({
        organizationId,
        workflowId: reviewUsageSource(repo.repository.id),
        runId: run.id,
        model: result.model,
        usage: result.usage,
      });
      await addCryptoAssessmentUsage(run.id, {
        model: result.model,
        inputTokens:
          result.usage.inputTokens + result.usage.cacheReadTokens + result.usage.cacheWriteTokens,
        outputTokens: result.usage.outputTokens,
        costMicros,
      });
    }
    const assessedCount = cx.assessed.size;
    if (result.outcome === "failed") {
      return {
        // What it recorded before it failed stands, and the run says so.
        status: assessedCount > 0 ? "done" : "failed",
        error: `The assessment failed: ${result.reason}.`,
        ...counts,
        assessedCount,
      };
    }
    return {
      status: "done",
      error:
        result.outcome === "stopped" ? `The assessment stopped early: ${result.reason}.` : null,
      ...counts,
      assessedCount,
    };
  } finally {
    // A hold that outlives the run would count against the organisation until it expires.
    await releaseAiSpendReservation(reservation).catch(() => {});
  }
};

export const runCryptoAssessment = async (
  runId: string,
  deps: AssessmentDeps,
): Promise<AssessmentOutcome> => {
  const limits = deps.limits ?? REVIEW_LIMITS;
  const now = deps.now ?? Date.now;
  const existing = await getCryptoAssessmentRun(runId);
  if (!existing || existing.status === "done" || existing.status === "failed") return "ignored";
  if ((deps.attempt ?? 1) > limits.maxAttempts) {
    await finishCryptoAssessmentRun(
      runId,
      { status: "failed", error: "The assessment did not finish after several tries" },
      new Date(now()),
    );
    return "failed";
  }
  const startedAt = now();
  const run = await claimCryptoAssessmentRun(runId, new Date(startedAt), limits.leaseMs);
  if (!run) return "busy";
  let ended: Ended;
  try {
    ended = await assess(run, deps, limits, startedAt);
  } catch (error) {
    // Ours, not the model's (the database, the storage): give the run back and let the delivery retry.
    await releaseCryptoAssessmentRun(runId).catch(() => {});
    throw error;
  }
  await finishCryptoAssessmentRun(runId, ended, new Date(now()));
  return ended.status;
};
