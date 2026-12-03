/**
 * The `crypto` review point: what a model adds to the static cryptography
 * check. The check (`static-checks/crypto.ts`) has no model and has already
 * recorded what a version introduces under `static:crypto`; this reviewer
 * reads those hits, says what each protects and how to migrate it, and looks
 * in the changed files for uses the scanner missed.
 *
 * - **Static and AI stay apart.** Its findings are its own, under `crypto`.
 *   It cites a static finding by its fingerprint and has no tool that
 *   changes, downgrades or dismisses one; only a person dismisses. An
 *   assessment of "test fixture" is a note beside the static finding, which
 *   stays as it is.
 * - **Every finding is checked before it is written.** The point is not
 *   handed the shared `report_finding`. `assess_static_hit` takes a
 *   fingerprint that has to be one of this version's static hits, and
 *   `report_missed_use` takes a line and the text it quotes, and records
 *   nothing unless that text is on that line of the version's file
 *   (`quoteIsOnLine`). A missed use is `possible` at most, and never holds a
 *   merge.
 * - **Bounded as every reviewer is**: the run's deadline, its model calls
 *   and its budget (`../policy.ts`), the organisation's AI spend pool, and
 *   only files with a static hit or changed by the version.
 * - **A fork's page** is never reviewed on a push, like every reviewer.
 *
 * The prompt and the assessment's shape are server-core's
 * (`crypto/assess.ts`), shared with the app's GitHub path.
 */
import { cryptoAlgorithmLabel, cryptoRuleTitle } from "@infrawrench/client-core";
import { CryptoReviewOptions, DEFAULT_CRYPTO_REVIEW_OPTIONS } from "@infrawrench/git-contract";
import {
  CRYPTO_ASSESSMENT_INPUT_PROPERTIES,
  CRYPTO_ASSESSMENT_REQUIRED,
  CRYPTO_ASSESSMENT_VERDICT_LABELS,
  CRYPTO_DISCOVERY_CONFIDENCE,
  CRYPTO_QUOTE_MAX_LENGTH,
  CRYPTO_QUOTE_MIN_LENGTH,
  CRYPTO_REVIEW_FOCUS,
  cryptoAssessmentSummary,
  groupCryptoHits,
  parseCryptoAssessment,
  quoteIsOnLine,
  renderCryptoHitGroups,
} from "@infrawrench/server-core/crypto/assess";
import type { GitFindingSeverity } from "@infrawrench/server-core/db/schema";
import { getReviewSettings } from "../../db/review";
import { defaultBranchCryptoInventory } from "../../static-checks/crypto-inventory";
import {
  type VersionCryptoHits,
  versionStaticCryptoHits,
} from "../../static-checks/crypto-results";
import { enabledStaticChecks } from "../../static-checks/index";
import { fingerprintOf } from "../findings";
import {
  type ReviewTool,
  type ReviewerContext,
  SEVERITIES,
  ToolRefusal,
  cleanPath,
  line,
  oneOf,
  recordReviewerFinding,
  refuseOverLimit,
  requiredText,
  text,
} from "../tools";
import type { ReviewPoint } from "./types";

/**
 * How long `read_static_results` waits for a static run that is on its way.
 * The check and the review are queued by the same push; the check has no
 * model and is nearly always done first. Changed by the tests.
 */
export const STATIC_RESULT_WAIT = { tries: 5, delayMs: 2_000 };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The version's static hits, waiting a little for a run that has not finished. Null: none will come. */
const staticHits = async (cx: ReviewerContext): Promise<VersionCryptoHits | null> => {
  const { pull } = cx.found;
  for (let tried = 0; ; tried++) {
    const hits = await versionStaticCryptoHits(pull.issueId, cx.version.number);
    if (hits !== null || tried >= STATIC_RESULT_WAIT.tries) return hits;
    // A repository that turned the check off has no run to wait for.
    const settings = await getReviewSettings(pull.repositoryId);
    if (!enabledStaticChecks(settings.staticChecks).includes("crypto")) return null;
    await sleep(STATIC_RESULT_WAIT.delayMs);
  }
};

const USAGE_WORDS: Readonly<Record<string, string>> = {
  "key-exchange": "key exchange",
  encryption: "encryption",
  signature: "signature",
  certificate: "certificate",
  "stored-key": "stored key",
  "ssh-host-key": "SSH host key",
  "ssh-user-key": "SSH user key",
  library: "library dependency",
};
const USAGES = Object.keys(USAGE_WORDS);

const readStaticResults = async (cx: ReviewerContext): Promise<string> => {
  const found = await staticHits(cx);
  if (found === null) {
    return "The static cryptography check has not reported on this version: it is off for this repository, or it did not finish. There are no static hits to assess. You can still look for uses in the files this version changes.";
  }
  const { summary, hits } = found;
  const head = [
    `The static check (scanner ${summary.scannerVersion}) read ${summary.filesScanned} of the ${summary.filesChanged} changed files it reads.`,
  ];
  if (summary.capsHit.length > 0) {
    head.push(`It ran into limits (${summary.capsHit.join(", ")}), so it did not see everything.`);
  }
  const groups = groupCryptoHits(
    hits.map(({ asset, fingerprint }) => ({ key: fingerprint, asset, fingerprint })),
  );
  if (groups.length === 0) {
    head.push("It found no cryptography that this version introduces.");
    return head.join(" ");
  }
  head.push(
    `This version introduces ${hits.length} use${hits.length === 1 ? "" : "s"}${summary.introducedTruncated ? " (more were found than are kept)" : ""}, each recorded as a \`static:crypto\` finding named by the fingerprint shown. Grouped by file, algorithm and usage, most urgent first:`,
  );
  return `${head.join(" ")}\n\n${renderCryptoHitGroups(groups)}`;
};

const INVENTORY_LINES = 300;

const readCryptoInventory = async (cx: ReviewerContext, input: Record<string, unknown>) => {
  const inventory = await defaultBranchCryptoInventory(cx.base.repository.id);
  if (inventory === null) {
    return "The default branch has no cryptography inventory yet: it has not been scanned.";
  }
  const filter = text(input, "path");
  const assets = inventory.assets.filter(
    ({ asset }) =>
      filter === undefined ||
      (asset.location.kind === "file" && asset.location.path.includes(filter)),
  );
  const byStatus = new Map<string, number>();
  for (const { asset, dismissed } of assets) {
    if (!dismissed) byStatus.set(asset.status, (byStatus.get(asset.status) ?? 0) + 1);
  }
  const out = [
    `The inventory of \`${cx.base.repository.defaultBranch}\` at ${inventory.scan.commitOid.slice(0, 12)}${filter === undefined ? "" : `, paths containing \`${filter}\``}: ${assets.length} asset${assets.length === 1 ? "" : "s"}.`,
    [...byStatus]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([status, count]) => `${count} ${status}`)
      .join(", "),
    "",
  ];
  if (filter === undefined && assets.length > INVENTORY_LINES) {
    // Too many to list: the files that hold the most, to ask about by `path`.
    const byPath = new Map<string, number>();
    for (const { asset } of assets) {
      if (asset.location.kind !== "file") continue;
      byPath.set(asset.location.path, (byPath.get(asset.location.path) ?? 0) + 1);
    }
    out.push("By file (ask again with `path` for a file's or a directory's assets):");
    for (const [path, count] of [...byPath].sort(([, a], [, b]) => b - a).slice(0, 200)) {
      out.push(`${count}\t${path}`);
    }
    return out.join("\n");
  }
  for (const { asset, dismissed } of assets.slice(0, INVENTORY_LINES)) {
    const where =
      asset.location.kind === "file" ? `${asset.location.path}:${asset.location.line}` : "";
    out.push(
      `${where}\t${cryptoAlgorithmLabel(asset)}\t${USAGE_WORDS[asset.usage] ?? asset.usage}\t${asset.status}${dismissed ? "\tdismissed by a person" : ""}`,
    );
  }
  if (assets.length > INVENTORY_LINES) {
    out.push(`[${assets.length - INVENTORY_LINES} more: narrow \`path\`]`);
  }
  return out.join("\n");
};

/** What a model may claim of a hit it calls a test or a document: a note, whatever it asked for. */
const assessedSeverity = (
  asked: GitFindingSeverity,
  verdict: keyof typeof CRYPTO_ASSESSMENT_VERDICT_LABELS,
): GitFindingSeverity => (verdict === "test" || verdict === "doc" ? "note" : asked);

const assessStaticHit = async (
  cx: ReviewerContext,
  state: Parameters<ReviewTool["run"]>[1],
  input: Record<string, unknown>,
): Promise<string> => {
  refuseOverLimit(cx, state);
  const fingerprint = requiredText(input, "fingerprint").trim();
  const severity = oneOf(input, "severity", SEVERITIES);
  const parsed = parseCryptoAssessment(input);
  if ("refused" in parsed) throw new ToolRefusal(parsed.refused);
  const { assessment } = parsed;
  const found = await versionStaticCryptoHits(cx.found.pull.issueId, cx.version.number);
  const hit = found?.hits.find((candidate) => candidate.fingerprint === fingerprint);
  if (!hit) {
    throw new ToolRefusal(
      "That is not the fingerprint of one of this version's static hits. Call read_static_results and use a fingerprint it shows. For a use the static check does not have, call report_missed_use",
    );
  }
  const { asset } = hit;
  const path = asset.location.kind === "file" ? asset.location.path : null;
  const startLine = asset.location.kind === "file" ? asset.location.line : null;
  const leaked = asset.detail.leakedPrivateKey === true;
  const match = asset.detail.match;
  const subject = `${cryptoAlgorithmLabel(asset)} ${USAGE_WORDS[asset.usage] ?? asset.usage}`;
  const body = [
    cryptoAssessmentSummary(assessment),
    ...(assessment.migrationStep === null ? [] : [`**Migration:** ${assessment.migrationStep}`]),
    `An assessment by a model of the static finding \`${fingerprint}\` (${cryptoRuleTitle(asset.ruleId) ?? asset.ruleId}), which stays as it is.`,
  ].join("\n\n");
  return recordReviewerFinding(cx, state, {
    severity: assessedSeverity(severity, assessment.verdict),
    title: `${subject}: ${CRYPTO_ASSESSMENT_VERDICT_LABELS[assessment.verdict].toLowerCase()}`,
    body,
    path,
    startLine,
    evidence: [
      { kind: "reference", text: `Static finding ${fingerprint}` },
      // A committed private key is its type and its place: nothing of it is quoted.
      ...(!leaked && typeof match === "string" && match !== ""
        ? [{ kind: "code", text: match }]
        : []),
    ],
    // By the static finding it is of, never by its words: the same hit on a later version is the same assessment.
    fingerprint: await fingerprintOf(cx.kind, path, `assessment ${fingerprint}`),
  });
};

/** Whether this version changes `path`: the whole change, base to tip. */
const changedByVersion = async (cx: ReviewerContext, path: string): Promise<boolean> => {
  const answer = await cx.reader.versionDiff(
    { from: null, to: { tipOid: cx.version.tipOid, baseOid: cx.version.baseOid } },
    { cursor: undefined, limit: 1, path, context: 0 },
  );
  return answer.diff.files.some((file) => file.path === path);
};

const MISSED_SEVERITIES = ["should_fix", "note"] as const;

const reportMissedUse = async (
  cx: ReviewerContext,
  state: Parameters<ReviewTool["run"]>[1],
  input: Record<string, unknown>,
): Promise<string> => {
  refuseOverLimit(cx, state);
  const path = cleanPath(requiredText(input, "path"));
  const at = line(input, "line");
  if (at === undefined) throw new ToolRefusal("`line` is needed");
  const quote = requiredText(input, "quote");
  const algorithm = requiredText(input, "algorithm").trim().slice(0, 80);
  const usage = oneOf(input, "usage", USAGES);
  const severity = oneOf(input, "severity", MISSED_SEVERITIES);
  const title = requiredText(input, "title");

  const found = await versionStaticCryptoHits(cx.found.pull.issueId, cx.version.number);
  const known = found?.hits.find(
    ({ asset }) =>
      asset.location.kind === "file" && asset.location.path === path && asset.location.line === at,
  );
  if (known) {
    throw new ToolRefusal(
      `The static check already has that line as ${known.fingerprint}: assess it with assess_static_hit instead`,
    );
  }
  const hasStaticHit = found?.hits.some(
    ({ asset }) => asset.location.kind === "file" && asset.location.path === path,
  );
  if (!hasStaticHit && !(await changedByVersion(cx, path))) {
    throw new ToolRefusal(
      "This version does not change that file. Report uses only in files this version changes",
    );
  }
  const blob = await cx.reader.blob({ ref: cx.version.tipOid, path, lastCommit: false });
  if (blob.binary || blob.text === null || blob.text === undefined) {
    throw new ToolRefusal("That file cannot be read as text, so nothing in it can be quoted");
  }
  if (!quoteIsOnLine(blob.text, at, quote)) {
    throw new ToolRefusal(
      `That text is not on line ${at} of ${path} at this version. Read the line with read_file and quote it exactly: one line, ${CRYPTO_QUOTE_MIN_LENGTH} to ${CRYPTO_QUOTE_MAX_LENGTH} characters. Nothing was recorded`,
    );
  }
  const migration = text(input, "migration_step");
  const body = [
    text(input, "body") ?? "",
    ...(migration === undefined || migration.trim() === ""
      ? []
      : [`**Migration:** ${migration.trim()}`]),
    [
      `- Algorithm: ${algorithm}`,
      `- Usage: ${USAGE_WORDS[usage] ?? usage}`,
      `- Confidence: ${CRYPTO_DISCOVERY_CONFIDENCE}`,
      "- Source: found by a model reading the change. The static check did not report this line.",
    ].join("\n"),
  ]
    .filter((part) => part.trim() !== "")
    .join("\n\n");
  const collapsed = quote.replace(/\s+/g, " ").trim();
  return recordReviewerFinding(cx, state, {
    severity,
    title,
    body,
    path,
    startLine: at,
    evidence: [{ kind: "code", text: collapsed }],
    // By the quoted text, not the line or the title: code moving above it leaves it the same finding.
    fingerprint: await fingerprintOf(cx.kind, path, `missed use ${collapsed}`),
  });
};

/** The point's own tools. None of them writes anything but a `crypto` finding. */
export const CRYPTO_REVIEW_TOOLS: readonly ReviewTool[] = [
  {
    name: "read_static_results",
    description:
      "Read what the static cryptography check found on this version: each use of RSA or elliptic-curve cryptography the version introduces, with its file, line, the text that matched and the fingerprint of its `static:crypto` finding. The check has no model; its findings are not yours and nothing you do changes them.",
    inputSchema: { type: "object", properties: {} },
    run: (cx) => readStaticResults(cx),
  },
  {
    name: "read_crypto_inventory",
    description:
      "Read the cryptography inventory of the repository's default branch: what the static scanner found across the whole tree, by file. Use it to see whether this change follows what the repository already does. Pass `path` to see the assets of one file or directory.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Only paths that contain this." },
      },
    },
    run: (cx, _state, input) => readCryptoInventory(cx, input),
  },
  {
    name: "assess_static_hit",
    description:
      "Record your assessment of one static hit, named by its `fingerprint` from read_static_results. It is recorded as a finding of your own beside the static finding, which stays as it is. Hits in one file that are the same use can share one assessment: assess one and name the others' lines in `summary`. `severity` is your claim about the merge; an assessment of `test` or `doc` is recorded as a note whatever you ask.",
    inputSchema: {
      type: "object",
      properties: {
        fingerprint: {
          type: "string",
          description: "The static finding's fingerprint, as read_static_results shows it.",
        },
        severity: { type: "string", enum: [...SEVERITIES] },
        ...CRYPTO_ASSESSMENT_INPUT_PROPERTIES,
      },
      required: ["fingerprint", "severity", ...CRYPTO_ASSESSMENT_REQUIRED],
    },
    run: (cx, state, input) => assessStaticHit(cx, state, input),
  },
  {
    name: "report_missed_use",
    description: `Record a use of public-key cryptography that the static check missed, in a file this version changes. \`quote\` is the exact text of line \`line\` that shows it (one line, ${CRYPTO_QUOTE_MIN_LENGTH} to ${CRYPTO_QUOTE_MAX_LENGTH} characters): it is checked against that line of the file at this version, and nothing is recorded when it is not there. A missed use is recorded at confidence \`${CRYPTO_DISCOVERY_CONFIDENCE}\`, as \`should_fix\` or \`note\`.`,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "From the repository root." },
        line: { type: "integer", minimum: 1 },
        quote: { type: "string", description: "The text of that line, or the part that shows it." },
        algorithm: {
          type: "string",
          description: "The algorithm in use, as far as the code says: RSA, ECDSA, X25519, ...",
        },
        usage: { type: "string", enum: [...USAGES] },
        severity: { type: "string", enum: [...MISSED_SEVERITIES] },
        title: { type: "string", description: "One line that says what is used, and where." },
        body: {
          type: "string",
          description: "Markdown: what the code does with the key, and how you know.",
        },
        migration_step: CRYPTO_ASSESSMENT_INPUT_PROPERTIES.migration_step,
      },
      required: ["path", "line", "quote", "algorithm", "usage", "severity", "title"],
    },
    run: (cx, state, input) => reportMissedUse(cx, state, input),
  },
];

export const crypto: ReviewPoint = {
  kind: "crypto",
  name: "cryptography",
  model: "claude-opus-5-5",
  effort: "medium",
  focus: CRYPTO_REVIEW_FOCUS,
  // Asked when the static check has a hit on the version, or the version changes a file the scanner reads.
  applies: async ({ found, version, reader }) => {
    const hits = await versionStaticCryptoHits(found.pull.issueId, version.number);
    if (hits !== null) return hits.hits.length > 0 || hits.summary.filesChanged > 0;
    // No finished static run (the check is off, or still on its way): ask the storage what changed.
    const changes = await reader.cryptoChanges({
      baseOid: version.baseOid,
      headOid: version.tipOid,
    });
    return changes.files.length > 0;
  },
  tools: CRYPTO_REVIEW_TOOLS,
  // Its findings go through tools that check what they are given.
  withoutShared: ["report_finding"],
  options: CryptoReviewOptions as unknown as NonNullable<ReviewPoint["options"]>,
  defaults: DEFAULT_CRYPTO_REVIEW_OPTIONS,
};
