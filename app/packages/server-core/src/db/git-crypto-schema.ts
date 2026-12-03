/**
 * git.infrawrench.com: a repository's cryptography inventory. The static
 * scanner (client-core `crypto/scan`) is run over the default branch's tree
 * and what it finds is kept here, with the dismissals people make and, apart
 * from both, what a model later says about them.
 *
 * - **No values.** A row holds an algorithm, a place and the matched call.
 *   A committed private key is its type and its header line, never a byte
 *   after it. The scanner reads Git objects only, so a secret file is seen
 *   as its committed pointer or skeleton and its plaintext is never read.
 * - **The blob cache is per repository on purpose.** Keyed across
 *   repositories it would tell one repository that another holds the same
 *   file. A fork scans its own blobs again.
 * - **Dismissals have no foreign key to an asset.** They are keyed by the
 *   scanner's `cryptoAssetKey`, which outlives a rescan, a moved line and a
 *   scanner version; a dismissed asset that goes away and comes back is
 *   still dismissed.
 * - **Static and AI stay apart.** `git_crypto_assessments` is a model's
 *   output about assets, never a change to one, and
 *   `git_crypto_assessment_runs` is the run that asked the model: who is
 *   billed, what it used and how it ended.
 *
 * Lives in its own module and is re-exported from `schema.ts`, the
 * satellite-schema convention.
 */
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { users } from "./core-schema.js";
import { gitRepositories } from "./git-schema.js";

export type GitCryptoScanStatus = "queued" | "running" | "done" | "failed";
/** `push`: the default branch moved. `manual`: somebody pressed Scan now. */
export type GitCryptoScanTrigger = "push" | "manual";

/** One asset as the scanner found it, in the shape a blob's cached result keeps. */
export interface GitCryptoBlobAsset {
  readonly line: number;
  readonly column: number;
  readonly algorithm: string;
  readonly keySize?: number;
  readonly curve?: string;
  readonly usage: string;
  readonly status: string;
  readonly priority: number;
  readonly confidence: string;
  readonly ruleId: string;
  readonly detail: Record<string, string | number | boolean | null>;
}

/** One scan of a commit's whole tree. A message on the static queue names a row here. */
export const gitCryptoScans = pgTable(
  "git_crypto_scans",
  {
    id: text("id").primaryKey(),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    /** The commit scanned: the default branch's head when the scan was queued. */
    commitOid: text("commit_oid").notNull(),
    /** The commit's root tree, once read. */
    treeOid: text("tree_oid"),
    /**
     * What the scan ran with: client-core's `SCANNER_VERSION` and the digest of
     * the Terraform attribute map (the forge's `FORGE_SCANNER_VERSION`).
     */
    scannerVersion: text("scanner_version").notNull(),
    status: text("status").$type<GitCryptoScanStatus>().notNull().default("queued"),
    trigger: text("trigger").$type<GitCryptoScanTrigger>().notNull().default("push"),
    requestedByUserId: text("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    filesScanned: integer("files_scanned").notNull().default(0),
    assetsCount: integer("assets_count").notNull().default(0),
    /** The caps the scan ran into (the scanner's `CryptoScanCap`s, and `tree` for a walk cut short). */
    capsHit: jsonb("caps_hit").$type<string[]>().notNull().default([]),
    /** Every file left out, by the scanner's reason. */
    skippedCounts: jsonb("skipped_counts").$type<Record<string, number>>().notNull().default({}),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    /** Set while a consumer holds the scan; another takes it over once this has passed. */
    leaseExpiresAt: timestamp("lease_expires_at"),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    // The newest finished scan is the inventory; the newest of any state is what the page says is happening.
    repositoryIdx: index("git_crypto_scans_repository_idx").on(t.repositoryId, t.createdAt),
    activeIdx: index("git_crypto_scans_active_idx")
      .on(t.status, t.createdAt)
      .where(sql`${t.status} in ('queued', 'running')`),
  }),
);

/** What a scan found. A scan's rows go with it; the newest finished scan's are the inventory. */
export const gitCryptoAssets = pgTable(
  "git_crypto_assets",
  {
    id: text("id").primaryKey(),
    scanId: text("scan_id")
      .notNull()
      .references(() => gitCryptoScans.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    /** client-core's `cryptoAssetKey`: what a dismissal names. */
    assetKey: text("asset_key").notNull(),
    path: text("path").notNull(),
    line: integer("line").notNull(),
    column: integer("column").notNull().default(1),
    algorithm: text("algorithm").notNull(),
    keySize: integer("key_size"),
    curve: text("curve"),
    usage: text("usage").notNull(),
    status: text("status").notNull(),
    priority: integer("priority").notNull(),
    confidence: text("confidence").notNull(),
    ruleId: text("rule_id").notNull(),
    /** The scanner's `detail`: scalars, never a value. */
    detail: jsonb("detail")
      .$type<Record<string, string | number | boolean | null>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    scanPathIdx: index("git_crypto_assets_scan_path_idx").on(t.scanId, t.path, t.line),
    scanKeyIdx: index("git_crypto_assets_scan_key_idx").on(t.scanId, t.assetKey),
  }),
);

/**
 * The scanner's result for one blob at one path, so a push rescans only the
 * blobs it changed. The path is part of the key: it picks the language and
 * some parsers.
 */
export const gitCryptoBlobResults = pgTable(
  "git_crypto_blob_results",
  {
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    blobOid: text("blob_oid").notNull(),
    path: text("path").notNull(),
    scannerVersion: text("scanner_version").notNull(),
    assets: jsonb("assets").$type<GitCryptoBlobAsset[]>().notNull().default([]),
    /** The scanner's reason when the blob was not read, or read only in part. */
    skipped: text("skipped"),
    bytes: integer("bytes").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.repositoryId, t.blobOid, t.path, t.scannerVersion] }),
  }),
);

/** An asset a person set aside, by its key. Remembered across scans. */
export const gitCryptoDismissals = pgTable(
  "git_crypto_dismissals",
  {
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    assetKey: text("asset_key").notNull(),
    reason: text("reason").notNull().default(""),
    dismissedByUserId: text("dismissed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    dismissedAt: timestamp("dismissed_at").notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.repositoryId, t.assetKey] }),
  }),
);

/**
 * What a model said about an asset, or about a group of them, after a scan.
 * Separate from the assets on purpose: an assessment is shown next to a
 * static finding and never changes, downgrades or dismisses it.
 */
export const gitCryptoAssessments = pgTable(
  "git_crypto_assessments",
  {
    id: text("id").primaryKey(),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    scanId: text("scan_id")
      .notNull()
      .references(() => gitCryptoScans.id, { onDelete: "cascade" }),
    /** The asset assessed, by key. Null when the assessment is of a group. */
    assetKey: text("asset_key"),
    /**
     * What names the group the asset was assessed in: one file's uses of one
     * algorithm for one purpose (`<path> (<algorithm>, <usage>)`,
     * server-core `crypto/assess.ts`).
     */
    assetGroup: text("asset_group"),
    /** `real`, `test`, `doc`, `vendored` or `unclear` (`CRYPTO_ASSESSMENT_VERDICTS`). */
    verdict: text("verdict").notNull(),
    summary: text("summary").notNull().default(""),
    migrationStep: text("migration_step"),
    model: text("model").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    scanIdx: index("git_crypto_assessments_scan_idx").on(t.scanId),
    assetIdx: uniqueIndex("git_crypto_assessments_asset_idx")
      .on(t.scanId, t.assetKey)
      .where(sql`${t.assetKey} is not null`),
  }),
);

export type GitCryptoAssessmentRunStatus = "queued" | "running" | "done" | "failed";
/** `scan`: a scan of the default branch finished. `manual`: somebody pressed Assess with AI. */
export type GitCryptoAssessmentRunTrigger = "scan" | "manual";

/**
 * One run of a model over an inventory. A message on the review queue names
 * a row here; the row holds the state and the lease. Never a prompt or an
 * answer: what is kept of a failure is its class and status.
 */
export const gitCryptoAssessmentRuns = pgTable(
  "git_crypto_assessment_runs",
  {
    id: text("id").primaryKey(),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    /**
     * The scan that was assessed, once the run has started. No foreign key:
     * a newer scan replaces the row it names, and the run's record stays.
     */
    scanId: text("scan_id"),
    status: text("status").$type<GitCryptoAssessmentRunStatus>().notNull().default("queued"),
    trigger: text("trigger").$type<GitCryptoAssessmentRunTrigger>().notNull().default("scan"),
    requestedByUserId: text("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Groups of hits the run was given, and assessments it recorded. */
    groupsCount: integer("groups_count").notNull().default(0),
    assessedCount: integer("assessed_count").notNull().default(0),
    /** Groups left for a later run, past one run's limit. */
    groupsLeft: integer("groups_left").notNull().default(0),
    model: text("model"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    /** As billed to the organisation's AI spend pool, in millionths of a dollar. */
    costMicros: integer("cost_micros").notNull().default(0),
    /** Why it was skipped, stopped early or failed. Never a model's words. */
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    /** Set while a consumer holds the run; another takes it over once this has passed. */
    leaseExpiresAt: timestamp("lease_expires_at"),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    repositoryIdx: index("git_crypto_assessment_runs_repository_idx").on(
      t.repositoryId,
      t.createdAt,
    ),
    activeIdx: index("git_crypto_assessment_runs_active_idx")
      .on(t.status, t.createdAt)
      .where(sql`${t.status} in ('queued', 'running')`),
  }),
);
