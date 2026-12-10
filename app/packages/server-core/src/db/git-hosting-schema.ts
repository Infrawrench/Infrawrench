/**
 * Ombud one-click hosting and first-party OCI container registry schema.
 *
 * Lives in server-core (like `git-schema.ts`, `terraform-schema.ts`, and
 * `git-chat-schema.ts`) and is migrated by `app/packages/web`'s Drizzle
 * migrations so the Infrawrench app, poller, Ombud forge Worker, hosting
 * router Worker, and OCI registry Worker all read the same Postgres tables.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  HostingDeploymentStatus,
  HostingEjectStatus,
  HostingLimits,
  HostingPreviewProtection,
  HostingRuntime,
  HostingUsageComponent,
} from "@infrawrench/client-core";

import { accounts, organizations, users } from "./core-schema.js";
import { gitRepositories } from "./git-schema.js";

export type HostingDatabaseProvider = "neon" | "external";
export type HostingCustomDomainStatus =
  "pending" | "pending_validation" | "active" | "failed" | "deleting";
export type HostingEnvScope = "all" | "production" | "preview";
export type HostingMigrationStatus = "none" | "pending" | "running" | "succeeded" | "failed";

export interface HostingDomainVerificationRecord {
  readonly type: "txt" | "cname" | "http";
  readonly name: string;
  readonly value: string;
  readonly status?: string;
}

/**
 * Organization-level configurable Neon, AWS Lambda SnapStart, skew protection,
 * and preview protection limits & monthly budgets.
 * Managed in Infrawrench Settings > Hosting (`app/packages/ui/src/settings/HostingSection.tsx`).
 */
export const orgHostingSettings = pgTable("org_hosting_settings", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  neonMinCu: doublePrecision("neon_min_cu").notNull().default(0.25),
  neonMaxCu: doublePrecision("neon_max_cu").notNull().default(2),
  neonSuspendTimeoutSeconds: integer("neon_suspend_timeout_seconds").notNull().default(300),
  neonMaxStorageGb: integer("neon_max_storage_gb").notNull().default(10),
  neonMaxPreviewBranches: integer("neon_max_preview_branches").notNull().default(10),
  neonPreviewBranchTtlHours: integer("neon_preview_branch_ttl_hours").notNull().default(168),
  neonMonthlyBudgetCents: integer("neon_monthly_budget_cents"),
  neonRegion: text("neon_region").notNull().default("aws-us-east-2"),
  awsMemoryMb: integer("aws_memory_mb").notNull().default(1024),
  awsTimeoutSeconds: integer("aws_timeout_seconds").notNull().default(30),
  awsMaxConcurrency: integer("aws_max_concurrency").notNull().default(25),
  awsSnapStartEnabled: boolean("aws_snapstart_enabled").notNull().default(true),
  awsRegion: text("aws_region").notNull().default("us-east-2"),
  awsMonthlyBudgetCents: integer("aws_monthly_budget_cents"),
  skewProtectionMaxAgeSeconds: integer("skew_protection_max_age_seconds").notNull().default(86400),
  maxRetainedVersions: integer("max_retained_versions").notNull().default(10),
  defaultPreviewProtection: text("default_preview_protection")
    .$type<HostingPreviewProtection>()
    .notNull()
    .default("auto"),
  monthlyHostingBudgetCents: integer("monthly_hosting_budget_cents"),
  updatedByUserId: text("updated_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * One hosted project per Ombud Git repository.
 *
 * Uses Infrawrench's managed Cloudflare / Neon / AWS accounts while the
 * respective `*_account_id` column is null; ejecting sets that column to one
 * of the organization's connected Infrawrench `accounts` rows. Container
 * registry images always stay managed on Ombud and are never ejected.
 */
export const gitHostingProjects = pgTable(
  "git_hosting_projects",
  {
    id: text("id").primaryKey(),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    /** Owning Infrawrench organization for billing, limits, and ejected account lookups. */
    organizationId: text("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    /** Globally unique DNS slug on `*.ombudpreviews.com` (`<slug>.ombudpreviews.com`). */
    slug: text("slug").notNull(),
    slugLower: text("slug_lower").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    configPath: text("config_path").notNull().default(".infrawrench/deploy.yml"),
    framework: text("framework"),
    runtime: text("runtime").$type<HostingRuntime>().notNull().default("worker"),

    // Automated deployment settings
    autoDeployProduction: boolean("auto_deploy_production").notNull().default(true),
    autoDeployPreviews: boolean("auto_deploy_previews").notNull().default(true),
    /**
     * When true (default), branch previews from outside the owning organization
     * (forks or external collaborators) pause in `awaiting_approval` until a
     * maintainer explicitly opts in for that commit.
     */
    externalPreviewsRequireApproval: boolean("external_previews_require_approval")
      .notNull()
      .default(true),

    // Preview protection on *.ombudpreviews.com
    previewProtection: text("preview_protection")
      .$type<HostingPreviewProtection>()
      .notNull()
      .default("auto"),
    /** PBKDF2-SHA256 hash when `previewProtection === "password"`. */
    previewPasswordHash: text("preview_password_hash"),

    // Skew protection across Cloudflare Workers and AWS Lambda SnapStart
    skewProtectionEnabled: boolean("skew_protection_enabled").notNull().default(true),
    skewMaxAgeSeconds: integer("skew_max_age_seconds").notNull().default(86400),
    retainedVersions: integer("retained_versions").notNull().default(10),

    // Managed vs Ejected account bindings (null = Infrawrench managed account)
    cloudflareAccountId: text("cloudflare_account_id").references(() => accounts.id, {
      onDelete: "set null",
    }),
    neonAccountId: text("neon_account_id").references(() => accounts.id, {
      onDelete: "set null",
    }),
    awsAccountId: text("aws_account_id").references(() => accounts.id, {
      onDelete: "set null",
    }),
    ejectStatus: text("eject_status").$type<HostingEjectStatus>().notNull().default("managed"),
    ejectedAt: timestamp("ejected_at"),

    // Provisioned cloud resource identifiers
    cfDispatchNamespace: text("cf_dispatch_namespace"),
    cfWorkerName: text("cf_worker_name"),
    neonProjectId: text("neon_project_id"),
    neonRegion: text("neon_region"),
    neonDefaultBranchId: text("neon_default_branch_id"),
    awsLambdaFunctionName: text("aws_lambda_function_name"),
    awsLambdaFunctionArn: text("aws_lambda_function_arn"),
    awsEcrRepoUri: text("aws_ecr_repo_uri"),
    awsRegion: text("aws_region"),

    /** Active production deployment ID for quick lookup. */
    activeProductionDeploymentId: text("active_production_deployment_id"),
    /** Per-project limit overrides, clamped to `org_hosting_settings` at runtime. */
    limitsOverride: jsonb("limits_override").$type<Partial<HostingLimits>>(),
    /** Last static/AI repository analysis metadata for display in Hosting UI. */
    lastAnalysis: jsonb("last_analysis").$type<Record<string, unknown>>(),
    lastDeployedAt: timestamp("last_deployed_at"),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    repoUnique: uniqueIndex("git_hosting_projects_repo_idx").on(t.repositoryId),
    slugUnique: uniqueIndex("git_hosting_projects_slug_idx").on(t.slugLower),
    orgIdx: index("git_hosting_projects_org_idx").on(t.organizationId),
  }),
);

/**
 * Databases connected to a hosted project via Cloudflare Hyperdrive.
 * Includes both the primary managed/ejected Neon Postgres database and any
 * external Postgres/MySQL databases the user connects through Hyperdrive.
 */
export const gitHostingDatabases = pgTable(
  "git_hosting_databases",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => gitHostingProjects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Worker env binding name (e.g. `HYPERDRIVE`, `ANALYTICS_DB`). */
    binding: text("binding").notNull().default("HYPERDRIVE"),
    provider: text("provider").$type<HostingDatabaseProvider>().notNull().default("neon"),
    isPrimary: boolean("is_primary").notNull().default(false),
    neonProjectId: text("neon_project_id"),
    neonBranchId: text("neon_branch_id"),
    neonEndpointHost: text("neon_endpoint_host"),
    /** AES-256-GCM encrypted connection URI (`buildAad("gitHostingDatabase", id, "connectionUrl")`). */
    encryptedConnectionUrl: text("encrypted_connection_url"),
    connectionUrlIv: text("connection_url_iv"),
    /** Cloudflare Hyperdrive configuration ID bound into the Worker. */
    hyperdriveConfigId: text("hyperdrive_config_id"),
    hyperdriveCaching: boolean("hyperdrive_caching").notNull().default(true),
    hyperdriveMaxAgeSeconds: integer("hyperdrive_max_age_seconds"),
    /** True once the Neon DB has been ejected to the user's own Neon account (hides built-in SQL UI). */
    ejected: boolean("ejected").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    projectIdx: index("git_hosting_databases_project_idx").on(t.projectId),
    projectBindingUnique: uniqueIndex("git_hosting_databases_project_binding_idx").on(
      t.projectId,
      t.binding,
    ),
  }),
);

/**
 * Per-branch preview environments on `<branchSlug>--<projectSlug>.ombudpreviews.com`,
 * each with its own optional Neon database branch and Hyperdrive configuration.
 */
export const gitHostingBranches = pgTable(
  "git_hosting_branches",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => gitHostingProjects.id, { onDelete: "cascade" }),
    branchName: text("branch_name").notNull(),
    previewSlug: text("preview_slug").notNull(),
    previewUrl: text("preview_url").notNull(),
    neonBranchId: text("neon_branch_id"),
    neonEndpointHost: text("neon_endpoint_host"),
    encryptedDbUrl: text("encrypted_db_url"),
    dbUrlIv: text("db_url_iv"),
    hyperdriveConfigId: text("hyperdrive_config_id"),
    activeDeploymentId: text("active_deployment_id"),
    /** True when the branch originates outside the owning org (requires maintainer opt-in). */
    isExternal: boolean("is_external").notNull().default(false),
    lastDeployedAt: timestamp("last_deployed_at"),
    expiresAt: timestamp("expires_at"),
    deletedAt: timestamp("deleted_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    projectBranchUnique: uniqueIndex("git_hosting_branches_project_branch_idx").on(
      t.projectId,
      t.branchName,
    ),
    projectSlugUnique: uniqueIndex("git_hosting_branches_project_slug_idx").on(
      t.projectId,
      t.previewSlug,
    ),
    activeIdx: index("git_hosting_branches_active_idx")
      .on(t.projectId, t.expiresAt)
      .where(sql`${t.deletedAt} IS NULL`),
  }),
);

/**
 * Immutable deployments with skew-protected Worker scripts & AWS Lambda SnapStart aliases.
 */
export const gitHostingDeployments = pgTable(
  "git_hosting_deployments",
  {
    id: text("id").primaryKey(),
    /** Short DNS-safe immutable identifier (e.g. `a1b2c3d4`) used in skew cookies and URLs. */
    shortId: text("short_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => gitHostingProjects.id, { onDelete: "cascade" }),
    branchName: text("branch_name").notNull(),
    isProduction: boolean("is_production").notNull().default(false),
    /** True when triggered by a contributor outside the owning org. */
    isExternal: boolean("is_external").notNull().default(false),
    commitSha: text("commit_sha").notNull(),
    status: text("status").$type<HostingDeploymentStatus>().notNull().default("queued"),
    runtime: text("runtime").$type<HostingRuntime>().notNull().default("worker"),

    // Maintainer opt-in for external branch previews (strictly bound to `commitSha`)
    approvedByUserId: text("approved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approved_at"),

    previewUrl: text("preview_url").notNull(),
    deploymentUrl: text("deployment_url").notNull(),

    // Cloudflare Worker & AWS Lambda SnapStart skew-pinned artifacts
    cfWorkerScript: text("cf_worker_script"),
    cfVersionId: text("cf_version_id"),
    awsLambdaVersion: text("aws_lambda_version"),
    awsLambdaAlias: text("aws_lambda_alias"),
    awsLambdaUrl: text("aws_lambda_url"),
    nativeRoutes: jsonb("native_routes").$type<string[]>().notNull().default([]),
    containerImageRef: text("container_image_ref"),
    containerImageDigest: text("container_image_digest"),

    // Pre-deploy database migrations
    migrationStatus: text("migration_status")
      .$type<HostingMigrationStatus>()
      .notNull()
      .default("none"),
    migrationLog: text("migration_log"),
    buildLog: text("build_log"),
    ciRunId: text("ci_run_id"),

    /** Timestamp after which this historical version's Worker script and Lambda alias may be pruned. */
    skewExpiresAt: timestamp("skew_expires_at"),
    configSnapshot: jsonb("config_snapshot").$type<Record<string, unknown>>(),
    triggeredByUserId: text("triggered_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    projectShortUnique: uniqueIndex("git_hosting_deployments_project_short_idx").on(
      t.projectId,
      t.shortId,
    ),
    projectCreatedIdx: index("git_hosting_deployments_project_created_idx").on(
      t.projectId,
      t.createdAt,
    ),
    projectBranchIdx: index("git_hosting_deployments_project_branch_idx").on(
      t.projectId,
      t.branchName,
      t.createdAt,
    ),
    skewPruneIdx: index("git_hosting_deployments_skew_idx").on(t.status, t.skewExpiresAt),
  }),
);

/**
 * Custom domains attached to a hosted project via Cloudflare for SaaS Custom Hostnames.
 */
export const gitHostingCustomDomains = pgTable(
  "git_hosting_custom_domains",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => gitHostingProjects.id, { onDelete: "cascade" }),
    hostname: text("hostname").notNull(),
    hostnameLower: text("hostname_lower").notNull(),
    /** Optional branch pin; null targets production (default branch). */
    branchName: text("branch_name"),
    cfCustomHostnameId: text("cf_custom_hostname_id"),
    status: text("status").$type<HostingCustomDomainStatus>().notNull().default("pending"),
    sslStatus: text("ssl_status").notNull().default("initializing"),
    cnameTarget: text("cname_target").notNull().default("fallback.ombudpreviews.com"),
    verificationRecords: jsonb("verification_records")
      .$type<HostingDomainVerificationRecord[]>()
      .notNull()
      .default([]),
    lastError: text("last_error"),
    lastCheckedAt: timestamp("last_checked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    hostnameUnique: uniqueIndex("git_hosting_custom_domains_hostname_idx").on(t.hostnameLower),
    projectIdx: index("git_hosting_custom_domains_project_idx").on(t.projectId),
  }),
);

/**
 * Encrypted per-project environment variables injected into Workers & Lambda.
 */
export const gitHostingEnvVars = pgTable(
  "git_hosting_env_vars",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => gitHostingProjects.id, { onDelete: "cascade" }),
    environment: text("environment").$type<HostingEnvScope>().notNull().default("all"),
    key: text("key").notNull(),
    encryptedValue: text("encrypted_value").notNull(),
    valueIv: text("value_iv").notNull(),
    isSecret: boolean("is_secret").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    projectEnvKeyUnique: uniqueIndex("git_hosting_env_vars_unique_idx").on(
      t.projectId,
      t.environment,
      t.key,
    ),
  }),
);

/**
 * Audit and progress log of ejection runs moving managed resources to user Infrawrench accounts.
 */
export const gitHostingEjections = pgTable(
  "git_hosting_ejections",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => gitHostingProjects.id, { onDelete: "cascade" }),
    status: text("status").$type<"running" | "completed" | "failed">().notNull().default("running"),
    selectionJson: jsonb("selection_json").$type<Record<string, unknown>>().notNull(),
    planJson: jsonb("plan_json").$type<Record<string, unknown>>().notNull(),
    progressJson: jsonb("progress_json")
      .$type<Array<{ step: string; status: string; detail: string; at: string }>>()
      .notNull()
      .default([]),
    startedByUserId: text("started_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    finishedAt: timestamp("finished_at"),
  },
  (t) => ({
    projectIdx: index("git_hosting_ejections_project_idx").on(t.projectId, t.startedAt),
  }),
);

/**
 * First-party OCI container registry metadata (blobs live in R2 under
 * `registry/<repoId>/blobs/sha256/<hex>`). Managed by Ombud and never ejected.
 */
export const gitContainerImages = pgTable(
  "git_container_images",
  {
    id: text("id").primaryKey(),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => gitRepositories.id, { onDelete: "cascade" }),
    /** Image name within the repository (e.g. `app`, `lambda`, `worker`). */
    name: text("name").notNull(),
    nameLower: text("name_lower").notNull(),
    totalBytes: bigint("total_bytes", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    repoNameUnique: uniqueIndex("git_container_images_repo_name_idx").on(
      t.repositoryId,
      t.nameLower,
    ),
  }),
);

export const gitContainerManifests = pgTable(
  "git_container_manifests",
  {
    id: text("id").primaryKey(),
    imageId: text("image_id")
      .notNull()
      .references(() => gitContainerImages.id, { onDelete: "cascade" }),
    /** `sha256:<hex>` content digest of the manifest bytes. */
    digest: text("digest").notNull(),
    mediaType: text("media_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    /** Total size of referenced config + layer blobs. */
    totalLayerBytes: bigint("total_layer_bytes", { mode: "number" }).notNull().default(0),
    /** R2 object key storing the raw manifest JSON. */
    r2Key: text("r2_key").notNull(),
    platforms: jsonb("platforms").$type<string[]>().notNull().default([]),
    pushedByUserId: text("pushed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    imageDigestUnique: uniqueIndex("git_container_manifests_image_digest_idx").on(
      t.imageId,
      t.digest,
    ),
  }),
);

export const gitContainerTags = pgTable(
  "git_container_tags",
  {
    id: text("id").primaryKey(),
    imageId: text("image_id")
      .notNull()
      .references(() => gitContainerImages.id, { onDelete: "cascade" }),
    tag: text("tag").notNull(),
    manifestId: text("manifest_id")
      .notNull()
      .references(() => gitContainerManifests.id, { onDelete: "cascade" }),
    digest: text("digest").notNull(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    imageTagUnique: uniqueIndex("git_container_tags_image_tag_idx").on(t.imageId, t.tag),
  }),
);

/**
 * Usage metering outbox for managed hosting components (same pattern as
 * `git_storage_samples` and `ci_storage_samples`). Settled into Stripe Billing
 * Meters by the poller's `hosting-billing` pass.
 */
export const gitHostingUsageSamples = pgTable(
  "git_hosting_usage_samples",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => gitHostingProjects.id, {
      onDelete: "set null",
    }),
    hour: timestamp("hour").notNull(),
    component: text("component").$type<HostingUsageComponent>().notNull(),
    quantity: doublePrecision("quantity").notNull().default(0),
    billableQuantity: doublePrecision("billable_quantity").notNull().default(0),
    estimatedCostMicros: bigint("estimated_cost_micros", { mode: "number" }).notNull().default(0),
    reportedAt: timestamp("reported_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    orgHourComponentIdx: index("git_hosting_usage_org_hour_idx").on(
      t.organizationId,
      t.hour,
      t.component,
    ),
    unreportedIdx: index("git_hosting_usage_unreported_idx")
      .on(t.hour)
      .where(sql`${t.reportedAt} IS NULL`),
  }),
);
