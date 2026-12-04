/**
 * A repository's cryptography inventory: what the static scanner
 * (client-core `crypto/scan`) found on the default branch, the dismissals
 * people made, and the scan that produced it.
 *
 * Nothing here is a value. An asset is an algorithm, a place and the call
 * that was matched; a committed private key is its type and its header line.
 *
 * Static and AI stay apart. An asset is the scanner's (`source: "static"`);
 * what a model said of it is its `assessment` (`source: "ai"`), which never
 * changes the asset, its counts or the CBOM.
 *
 * `status`, `usage`, `confidence` and the scan's `capsHit` are the scanner's
 * own vocabularies, which grow with it, so they are strings with their known
 * values documented.
 */
import { Schema } from "effect";
import { IsoDateTime, Oid } from "./common";
import { UserRef } from "./people";
import { RepositoryRef } from "./repository";

const CountMap = Schema.Record(Schema.String, Schema.Int);

/** How many assets, by the scanner's status and by priority (1 is most urgent). */
export const CryptoCounts = Schema.Struct({
  total: Schema.Int,
  byStatus: CountMap.annotate({
    description:
      "Keys are `vulnerable`, `hybrid`, `pq`, `not-affected` and `unknown`. `unknown` is its own count and is never folded into another.",
  }),
  byPriority: CountMap.annotate({
    description:
      "Keys are `1` to `4`: key exchange and long-lived encryption, long-lived signing roots, short-lived signatures, library signals.",
  }),
}).annotate({ identifier: "CryptoCounts" });
export type CryptoCounts = typeof CryptoCounts.Type;

export const CRYPTO_SCAN_STATUSES = ["queued", "running", "done", "failed"] as const;
export const CryptoScanStatus = Schema.Literals(CRYPTO_SCAN_STATUSES);
export type CryptoScanStatus = typeof CryptoScanStatus.Type;

/** One scan of the default branch. */
export const CryptoScan = Schema.Struct({
  id: Schema.String,
  commitOid: Oid,
  scannerVersion: Schema.String,
  status: CryptoScanStatus,
  trigger: Schema.String.annotate({
    description: "`push` when the default branch moved, `manual` for Scan now.",
  }),
  filesScanned: Schema.Int,
  assetsCount: Schema.Int,
  capsHit: Schema.Array(Schema.String).annotate({
    description:
      "The limits the scan ran into: `file-count`, `file-size`, `total-bytes`, `assets-per-file`, `tree`. Empty when it read everything it was given.",
  }),
  skippedCounts: CountMap.annotate({
    description:
      "Files left out, by reason (`too-large`, `binary`, `generated`, `lockfile`, `excluded-directory`, `unsupported`, ...). A directory that is never entered counts once.",
  }),
  error: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
}).annotate({ identifier: "CryptoScan" });
export type CryptoScan = typeof CryptoScan.Type;

/** A person setting an asset aside. */
export const CryptoDismissal = Schema.Struct({
  reason: Schema.String,
  by: Schema.NullOr(UserRef),
  at: IsoDateTime,
}).annotate({ identifier: "CryptoDismissal" });
export type CryptoDismissal = typeof CryptoDismissal.Type;

/**
 * What a model said about an asset: a second opinion beside the scanner's
 * row, never a change to it. An asset a model calls a test fixture is still
 * in the inventory, its counts and its CBOM.
 */
export const CryptoAssessmentView = Schema.Struct({
  source: Schema.Literal("ai").annotate({ description: "Written by a model." }),
  verdict: Schema.String.annotate({
    description:
      "What kind of code the asset is in: `real` (it runs), `test` (a test or a fixture), `doc`, `vendored` or `unclear`.",
  }),
  summary: Schema.String.annotate({
    description: "What the key protects, for how long, where the algorithm is set, and why.",
  }),
  migrationStep: Schema.NullOr(Schema.String).annotate({
    description: "One concrete step toward post-quantum cryptography. Null when there is none.",
  }),
  group: Schema.NullOr(Schema.String).annotate({
    description: "The hits it was assessed with: one file's uses of one algorithm for one purpose.",
  }),
  model: Schema.String,
  at: IsoDateTime,
}).annotate({ identifier: "CryptoAssessment" });
export type CryptoAssessmentView = typeof CryptoAssessmentView.Type;

export const CRYPTO_ASSESSMENT_RUN_STATUSES = ["queued", "running", "done", "failed"] as const;

/** One run of a model over the inventory. */
export const CryptoAssessmentRun = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(CRYPTO_ASSESSMENT_RUN_STATUSES),
  trigger: Schema.String.annotate({
    description: "`scan` when a scan of the default branch finished, `manual` for Assess with AI.",
  }),
  groupsCount: Schema.Int.annotate({ description: "Groups of assets the run was given." }),
  assessedCount: Schema.Int.annotate({ description: "Groups it recorded an assessment of." }),
  groupsLeft: Schema.Int.annotate({
    description: "Groups left for another run, past what one run reads.",
  }),
  model: Schema.NullOr(Schema.String),
  costMicros: Schema.Int.annotate({
    description: "What the run cost the organisation's AI spend, in millionths of a dollar.",
  }),
  error: Schema.NullOr(Schema.String).annotate({
    description: "Why it was skipped, stopped early or failed.",
  }),
  createdAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
}).annotate({ identifier: "CryptoAssessmentRun" });
export type CryptoAssessmentRun = typeof CryptoAssessmentRun.Type;

/** Where the inventory's AI assessments stand. */
export const CryptoAssessmentState = Schema.Struct({
  available: Schema.Boolean.annotate({
    description: "Whether Assess with AI can run for this repository.",
  }),
  unavailableReason: Schema.NullOr(Schema.String),
  assessedCount: Schema.Int.annotate({
    description: "Assets of the inventory that have an assessment.",
  }),
  latestRun: Schema.NullOr(CryptoAssessmentRun),
}).annotate({ identifier: "CryptoAssessmentState" });
export type CryptoAssessmentState = typeof CryptoAssessmentState.Type;

/** One use of cryptography the scanner found. */
export const CryptoAssetView = Schema.Struct({
  key: Schema.String.annotate({
    description:
      "Stable across scans and moved lines: the path, the rule, the algorithm and the matched text. What a dismissal names.",
  }),
  path: Schema.String,
  line: Schema.Int,
  column: Schema.Int,
  algorithm: Schema.String,
  keySize: Schema.NullOr(Schema.Int),
  curve: Schema.NullOr(Schema.String),
  usage: Schema.String.annotate({
    description:
      "`key-exchange`, `encryption`, `signature`, `certificate`, `stored-key`, `ssh-host-key`, `ssh-user-key` or `library`.",
  }),
  status: Schema.String.annotate({
    description: "`vulnerable`, `hybrid`, `pq`, `not-affected` or `unknown`.",
  }),
  priority: Schema.Int,
  confidence: Schema.String.annotate({ description: "`confirmed`, `likely` or `possible`." }),
  ruleId: Schema.String,
  title: Schema.String.annotate({ description: "The rule's title." }),
  match: Schema.NullOr(Schema.String).annotate({
    description:
      "The matched text, whitespace collapsed. For a private key, its header line and nothing after it.",
  }),
  note: Schema.NullOr(Schema.String),
  leakedPrivateKey: Schema.Boolean.annotate({
    description: "A private key is committed here. Its type and place only.",
  }),
  source: Schema.Literal("static").annotate({
    description: "Found by the static scanner, with no model.",
  }),
  dismissal: Schema.NullOr(CryptoDismissal),
  assessment: Schema.NullOr(CryptoAssessmentView).annotate({
    description:
      "What a model said of this asset, when it has been assessed. Shown beside the asset; it changes nothing about it.",
  }),
}).annotate({ identifier: "CryptoAsset" });
export type CryptoAssetView = typeof CryptoAssetView.Type;

const TimelineSource = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  published: Schema.String,
  url: Schema.String,
});

/** The dates quantum-vulnerable public-key cryptography is retired by, with where they are from. */
export const CryptoTimeline = Schema.Struct({
  source: TimelineSource,
  milestones: Schema.Array(
    Schema.Struct({ year: Schema.Int, action: Schema.String, scope: Schema.String }),
  ),
}).annotate({ identifier: "CryptoTimeline" });
export type CryptoTimeline = typeof CryptoTimeline.Type;

/** A repository's inventory at a glance. */
export const CryptoInventory = Schema.Struct({
  defaultBranch: Schema.String,
  scan: Schema.NullOr(CryptoScan).annotate({
    description:
      "The newest finished scan: what the counts and the assets are of. Null before the first.",
  }),
  latestScan: Schema.NullOr(CryptoScan).annotate({
    description:
      "The newest scan in any state, when it is not `scan`: one that is queued, running or failed.",
  }),
  counts: CryptoCounts.annotate({ description: "Of the assets nobody dismissed." }),
  dismissedCount: Schema.Int,
  timeline: CryptoTimeline,
  assessment: CryptoAssessmentState,
  viewerCanWrite: Schema.Boolean.annotate({
    description: "The viewer may dismiss, restore, ask for a scan and ask for an AI assessment.",
  }),
}).annotate({ identifier: "CryptoInventory" });
export type CryptoInventory = typeof CryptoInventory.Type;

export const CRYPTO_ASSET_VIEWS = ["open", "dismissed", "all"] as const;

/** Whether a list of assets keeps those in test files (client-core `isTestScanPath`). */
export const CRYPTO_ASSET_TESTS = ["show", "hide"] as const;

export { CRYPTO_TEST_PATH_PATTERN, isTestScanPath } from "@infrawrench/client-core";

export const CryptoDismiss = Schema.Struct({
  assetKey: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
}).annotate({ identifier: "CryptoDismiss" });
export type CryptoDismiss = typeof CryptoDismiss.Type;

/** One repository on a namespace's Cryptography page. */
export const CryptoRepositorySummary = Schema.Struct({
  repository: RepositoryRef,
  scan: Schema.NullOr(CryptoScan),
  counts: CryptoCounts,
  dismissedCount: Schema.Int,
}).annotate({ identifier: "CryptoRepositorySummary" });
export type CryptoRepositorySummary = typeof CryptoRepositorySummary.Type;
