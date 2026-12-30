/**
 * Quantum readiness for GitHub repositories: the cryptography the static
 * scanner (client-core `crypto/scan`) finds on a repository's default
 * branch, read through the organisation's GitHub App installation by the
 * scheduler (`pog/packages/api/src/code_crypto.pog`).
 *
 * The forge has tables of the same shape for its own repositories
 * (`git-crypto-schema.ts`); these are the app's, for repositories that live
 * on GitHub, and they are organisation tables.
 *
 * - **No values and no file contents.** A row holds an algorithm, a place
 *   and the matched call (at most 200 characters, whitespace collapsed). A
 *   committed private key is its type and its header line, never a byte
 *   after it.
 * - **The blob cache is per organisation and per repository on purpose.**
 *   Shared across either it would tell one tenant, or one repository's
 *   readers, that another holds the same file.
 * - **Dismissals have no foreign key to an asset or to a repository row.**
 *   They are keyed by the repository's name and the scanner's
 *   `cryptoAssetKey`, which outlives a rescan, a moved line, a scanner
 *   version, and a repository taken off the list and put back.
 * - **Static and AI stay apart.** `code_crypto_assessments` is a model's
 *   output about assets, never a change to one. Nothing writes it yet.
 *
 * Satellite-schema convention: imports only `core-schema.js`, re-exported
 * from `schema.ts`.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { organizations, users } from "./core-schema.js";

export type CodeCryptoScanStatus = "running" | "done" | "failed";
/** `push`: the default branch moved (or the scanner changed). `manual`: somebody pressed Scan now. */
export type CodeCryptoScanTrigger = "push" | "manual";

/** One asset as the scanner found it, in the shape a blob's cached result keeps. */
export interface CodeCryptoBlobAsset {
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

/**
 * The repositories an organisation asked to have scanned. A list of its own
 * rather than a column on `pr_check_repositories`: a repository worth an
 * inventory is not always one with infrastructure pull requests, and that
 * table is also a Terraform resource.
 *
 * `last_checked_at` is the schedule and the claim in one: the pass claims a
 * repository by moving it forward, so two watcher replicas never look at the
 * same repository in the same interval. `scan_requested_at` is "Scan now":
 * the API sets it and the watcher clears it when it starts the scan.
 */
export const codeCryptoRepositories = pgTable(
  "code_crypto_repositories",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    installationId: integer("installation_id").notNull(),
    /** `owner/name`. */
    repo: text("repo").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** The default branch as GitHub last named it. */
    defaultBranch: text("default_branch"),
    /** The default branch's head the last time the pass looked. */
    headSha: text("head_sha"),
    lastCheckedAt: timestamp("last_checked_at"),
    /** Why the last look at the repository failed (GitHub's refusal), cleared by a look that works. */
    lastError: text("last_error"),
    scanRequestedAt: timestamp("scan_requested_at"),
    scanRequestedByUserId: text("scan_requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgRepoIdx: uniqueIndex("code_crypto_repositories_org_repo_idx").on(t.organizationId, t.repo),
    dueIdx: index("code_crypto_repositories_due_idx").on(t.enabled, t.lastCheckedAt),
  }),
);

/**
 * One scan of a commit's whole tree. A scan is worked on in steps (a step
 * reads a bounded number of blobs), so a large repository takes several
 * watcher ticks; `lease_expires_at` is held while a step runs and another
 * replica takes the scan over once it has passed. The newest `done` scan of
 * a repository is its inventory.
 */
export const codeCryptoScans = pgTable(
  "code_crypto_scans",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => codeCryptoRepositories.id, { onDelete: "cascade" }),
    /** The commit scanned: the default branch's head when the scan was started. */
    commitSha: text("commit_sha").notNull(),
    branch: text("branch").notNull(),
    /** client-core's `SCANNER_VERSION` the scan ran with. */
    scannerVersion: text("scanner_version").notNull(),
    status: text("status").$type<CodeCryptoScanStatus>().notNull().default("running"),
    trigger: text("trigger").$type<CodeCryptoScanTrigger>().notNull().default("push"),
    requestedByUserId: text("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    filesScanned: integer("files_scanned").notNull().default(0),
    assetsCount: integer("assets_count").notNull().default(0),
    /** The caps the scan ran into: the scanner's `CryptoScanCap`s, `tree` for a truncated tree listing, `assets` for the per-scan asset cap. */
    capsHit: jsonb("caps_hit").$type<string[]>().notNull().default([]),
    /** Every file left out, by the scanner's reason. */
    skippedCounts: jsonb("skipped_counts").$type<Record<string, number>>().notNull().default({}),
    error: text("error"),
    /** Steps taken so far; a scan that cannot finish in a bounded number is failed. */
    attempts: integer("attempts").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at"),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    finishedAt: timestamp("finished_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    repositoryIdx: index("code_crypto_scans_repository_idx").on(t.repositoryId, t.createdAt),
    // One scan in flight per repository: the insert is the claim.
    runningIdx: uniqueIndex("code_crypto_scans_running_idx")
      .on(t.repositoryId)
      .where(sql`${t.status} = 'running'`),
  }),
);

/** What a scan found. A scan's rows go with it. */
export const codeCryptoAssets = pgTable(
  "code_crypto_assets",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    scanId: text("scan_id")
      .notNull()
      .references(() => codeCryptoScans.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => codeCryptoRepositories.id, { onDelete: "cascade" }),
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
    scanPathIdx: index("code_crypto_assets_scan_path_idx").on(t.scanId, t.path, t.line),
    orgIdx: index("code_crypto_assets_org_idx").on(t.organizationId, t.scanId),
  }),
);

/**
 * The scanner's result for one blob at one path, so a push rescans only the
 * blobs it changed. The path is part of the key (it picks the language and
 * some parsers), and so are the organisation and the repository: a result is
 * never read for another tenant or another repository.
 */
export const codeCryptoBlobResults = pgTable(
  "code_crypto_blob_results",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => codeCryptoRepositories.id, { onDelete: "cascade" }),
    blobSha: text("blob_sha").notNull(),
    path: text("path").notNull(),
    scannerVersion: text("scanner_version").notNull(),
    assets: jsonb("assets").$type<CodeCryptoBlobAsset[]>().notNull().default([]),
    /** The scanner's reason when the blob was not read, or read only in part. */
    skipped: text("skipped"),
    bytes: integer("bytes").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    // Named: the generated name is past Postgres's 63 characters and would be cut.
    pk: primaryKey({
      name: "code_crypto_blob_results_pk",
      columns: [t.organizationId, t.repositoryId, t.blobSha, t.path, t.scannerVersion],
    }),
  }),
);

/**
 * An asset a person set aside. Keyed by the repository's name, not its row,
 * and with no foreign key to an asset: the decision stays through rescans
 * and through the repository being removed from the list and added again.
 */
export const codeCryptoDismissals = pgTable(
  "code_crypto_dismissals",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** `owner/name`, lower case. */
    repo: text("repo").notNull(),
    /** `ca1_` and 40 hex characters. */
    assetKey: text("asset_key").notNull(),
    reason: text("reason"),
    /** Nulled, not cascaded: the decision stays when the person is gone. */
    dismissedBy: text("dismissed_by").references(() => users.id, { onDelete: "set null" }),
    dismissedAt: timestamp("dismissed_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    assetUnique: uniqueIndex("code_crypto_dismissals_asset_idx").on(
      t.organizationId,
      t.repo,
      t.assetKey,
    ),
  }),
);

/**
 * What a model said about an asset, or about a group of them, after a scan.
 * Separate from the assets on purpose: an assessment is shown next to a
 * static finding and never changes, downgrades or dismisses it. The table is
 * the seam for the AI step; nothing writes it yet.
 */
export const codeCryptoAssessments = pgTable(
  "code_crypto_assessments",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => codeCryptoRepositories.id, { onDelete: "cascade" }),
    scanId: text("scan_id")
      .notNull()
      .references(() => codeCryptoScans.id, { onDelete: "cascade" }),
    /** The asset assessed, by key. Null when the assessment is of a group. */
    assetKey: text("asset_key"),
    /** What names the group (a path, a rule), when it is one. */
    assetGroup: text("asset_group"),
    verdict: text("verdict").notNull(),
    summary: text("summary").notNull().default(""),
    migrationStep: text("migration_step"),
    model: text("model").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    scanIdx: index("code_crypto_assessments_scan_idx").on(t.scanId),
    assetIdx: uniqueIndex("code_crypto_assessments_asset_idx")
      .on(t.scanId, t.assetKey)
      .where(sql`${t.assetKey} is not null`),
  }),
);

/**
 * Per-organisation settings for the code side. A missing row means the
 * shipped default: the cryptography section of pull request checks is on.
 * Its severity is `crypto_settings.default_new_classical_severity`.
 */
export const codeCryptoSettings = pgTable("code_crypto_settings", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  prCheckEnabled: boolean("pr_check_enabled").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
