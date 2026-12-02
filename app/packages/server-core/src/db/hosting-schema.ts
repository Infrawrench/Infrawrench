/**
 * Hosting: projects, services, environments, routes, variables, databases,
 * domains, releases and what each release deployed, plus the usage and logs
 * the router and the VM fleet report. KNOWLEDGE.md ("Hosting") has the design.
 *
 * The forge reads these tables too (a branch page shows its environment's URL,
 * plan and release), so a change here is a change to both, in one commit.
 *
 * Documents the pure code works on whole (a service's build and scaling, a
 * route's targets, a release's steps, plan and route table) are jsonb, the
 * stance of `environment_templates`: splitting them would only mean
 * reassembling them on every read.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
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
  HostingBuildConfig,
  HostingDatabaseKind,
  HostingDatabaseSource,
  HostingDeployPlan,
  HostingDeployStepState,
  HostingEnvironmentKind,
  HostingHealthCheck,
  HostingLocation,
  HostingPlacement,
  HostingPreviewStrategy,
  HostingReleaseStatus,
  HostingReleaseTarget,
  HostingRouteTable,
  HostingRouteTarget,
  HostingRuntime,
  HostingScaling,
  HostingServiceShape,
  HostingTargetLimits,
} from "@infrawrench/client-core";
import { accounts, organizations, users } from "./core-schema.js";

export const hostingProjects = pgTable(
  "hosting_projects",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    /** The forge repository, `owner/name`; pushes to it deploy. */
    repository: text("repository"),
    productionBranch: text("production_branch").notNull().default("main"),
    /** Node id to `{ x, y }` on the canvas. */
    canvas: jsonb("canvas")
      .$type<Record<string, { x: number; y: number }>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Set while teardown runs; the row goes once everything it deployed is gone. */
    deletingAt: timestamp("deleting_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgSlugUnique: uniqueIndex("hosting_projects_org_slug_unique").on(t.organizationId, t.slug),
    repositoryIdx: index("hosting_projects_repository_idx").on(t.repository),
  }),
);

export const hostingServices = pgTable(
  "hosting_services",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => hostingProjects.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    shape: text("shape").$type<HostingServiceShape>().notNull(),
    build: jsonb("build").$type<HostingBuildConfig>().notNull(),
    scaling: jsonb("scaling").$type<HostingScaling>().notNull(),
    port: integer("port"),
    healthCheck: jsonb("health_check").$type<HostingHealthCheck | null>(),
    schedule: text("schedule"),
    placement: jsonb("placement").$type<HostingPlacement>().notNull(),
    location: jsonb("location").$type<HostingLocation | null>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    projectNameUnique: uniqueIndex("hosting_services_project_name_unique").on(t.projectId, t.name),
  }),
);

export const hostingEnvironments = pgTable(
  "hosting_environments",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => hostingProjects.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    branch: text("branch"),
    kind: text("kind").$type<HostingEnvironmentKind>().notNull(),
    location: jsonb("location").$type<HostingLocation>().notNull(),
    /** Not a FK (releases reference environments); set by the flip. */
    currentReleaseId: text("current_release_id"),
    /** The platform hostname, unique across every organization. */
    hostname: text("hostname").notNull(),
    skewWindowHours: integer("skew_window_hours").notNull().default(24),
    /** Release id to percent of new sessions, for a canary. Empty: all to current. */
    releaseWeights: jsonb("release_weights")
      .$type<Record<string, number>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Pins older than this are ignored (a security deploy ended the window). */
    pinsRevokedBefore: timestamp("pins_revoked_before"),
    /** Set while teardown runs. */
    deletingAt: timestamp("deleting_at"),
    /** Bumped on every change the router must see; the publish pass compares it. */
    routerVersion: integer("router_version").notNull().default(0),
    publishedRouterVersion: integer("published_router_version").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    projectNameUnique: uniqueIndex("hosting_environments_project_name_unique").on(
      t.projectId,
      t.name,
    ),
    hostnameUnique: uniqueIndex("hosting_environments_hostname_unique").on(t.hostname),
    branchIdx: index("hosting_environments_branch_idx").on(t.projectId, t.branch),
    skewRange: check(
      "hosting_environments_skew_range",
      sql`${t.skewWindowHours} >= 0 AND ${t.skewWindowHours} <= 720`,
    ),
  }),
);

export const hostingRoutes = pgTable(
  "hosting_routes",
  {
    id: text("id").primaryKey(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => hostingEnvironments.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => hostingProjects.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    host: text("host"),
    path: text("path").notNull(),
    methods: jsonb("methods").$type<string[] | null>(),
    targets: jsonb("targets").$type<HostingRouteTarget[]>().notNull(),
    fallback: jsonb("fallback").$type<HostingPlacement | null>(),
    requirements: jsonb("requirements").$type<HostingTargetLimits | null>(),
    order: integer("order").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    environmentIdx: index("hosting_routes_environment_idx").on(t.environmentId, t.order),
  }),
);

export const hostingDatabases = pgTable(
  "hosting_databases",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => hostingProjects.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").$type<HostingDatabaseKind>().notNull(),
    source: text("source").$type<HostingDatabaseSource>().notNull(),
    pluginId: text("plugin_id").notNull(),
    /** The team's account (`provider`, `attached`); null for `provisioned`. */
    accountId: text("account_id").references(() => accounts.id, { onDelete: "set null" }),
    /**
     * `provisioned`: the platform's own account it lives in (an account of the
     * organization named by `HOSTING_PROVISIONING_ORG_ID`). Not a FK: that
     * organization is ours, not the team's.
     */
    provisioningAccountId: text("provisioning_account_id"),
    resourceTypeId: text("resource_type_id").notNull(),
    /** Not a FK, the `resource_leases` stance: the resource can vanish upstream. */
    resourceId: text("resource_id"),
    region: text("region"),
    previewStrategy: text("preview_strategy").$type<HostingPreviewStrategy>().notNull(),
    status: text("status")
      .$type<"creating" | "ready" | "failed" | "deleting" | "moving">()
      .notNull(),
    statusMessage: text("status_message"),
    /** For a `provisioned` node being deleted: the final backup kept until then. */
    finalBackupUntil: timestamp("final_backup_until"),
    /** Claim for the database pass (create, move, delete). */
    nextCheckAt: timestamp("next_check_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    projectNameUnique: uniqueIndex("hosting_databases_project_name_unique").on(t.projectId, t.name),
    nextCheckIdx: index("hosting_databases_next_check_idx").on(t.nextCheckAt),
  }),
);

/** What a preview environment got from a database: a branch, an empty copy, or nothing (shared). */
export const hostingDatabaseBranches = pgTable(
  "hosting_database_branches",
  {
    id: text("id").primaryKey(),
    databaseId: text("database_id")
      .notNull()
      .references(() => hostingDatabases.id, { onDelete: "cascade" }),
    environmentId: text("environment_id")
      .notNull()
      .references(() => hostingEnvironments.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The provider-side id of the branch or the empty database. */
    resourceId: text("resource_id"),
    status: text("status").$type<"creating" | "ready" | "failed" | "deleting">().notNull(),
    statusMessage: text("status_message"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    databaseEnvironmentUnique: uniqueIndex("hosting_database_branches_unique").on(
      t.databaseId,
      t.environmentId,
    ),
  }),
);

export const hostingVariables = pgTable(
  "hosting_variables",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => hostingProjects.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    environmentId: text("environment_id").references(() => hostingEnvironments.id, {
      onDelete: "cascade",
    }),
    serviceId: text("service_id").references(() => hostingServices.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").$type<"plain" | "secret" | "database">().notNull(),
    plainValue: text("plain_value"),
    /** Sealed with `encryption.ts`; never returned by any endpoint. */
    sealedValue: text("sealed_value"),
    databaseId: text("database_id").references(() => hostingDatabases.id, {
      onDelete: "cascade",
    }),
    databaseOutput: text("database_output"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    scopeNameUnique: uniqueIndex("hosting_variables_scope_name_unique").on(
      t.projectId,
      sql`coalesce(${t.environmentId}, '')`,
      sql`coalesce(${t.serviceId}, '')`,
      t.name,
    ),
    valueShape: check(
      "hosting_variables_value_shape",
      sql`(${t.kind} = 'plain' AND ${t.plainValue} IS NOT NULL) OR (${t.kind} = 'secret' AND ${t.sealedValue} IS NOT NULL) OR (${t.kind} = 'database' AND ${t.databaseId} IS NOT NULL AND ${t.databaseOutput} IS NOT NULL)`,
    ),
  }),
);

export const hostingDomains = pgTable(
  "hosting_domains",
  {
    id: text("id").primaryKey(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => hostingEnvironments.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => hostingProjects.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    hostname: text("hostname").notNull(),
    kind: text("kind").$type<"platform" | "custom">().notNull(),
    status: text("status").$type<"pending" | "active" | "failed">().notNull(),
    verification: jsonb("verification")
      .$type<{ type: string; name: string; value: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The custom hostname's id at Cloudflare for SaaS. */
    providerId: text("provider_id"),
    statusMessage: text("status_message"),
    nextCheckAt: timestamp("next_check_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    hostnameUnique: uniqueIndex("hosting_domains_hostname_unique").on(t.hostname),
    environmentIdx: index("hosting_domains_environment_idx").on(t.environmentId),
  }),
);

/** Where one service's build for one release is stored, by digest. */
export interface HostingReleaseArtifact {
  serviceId: string;
  kind: "worker-bundle" | "static-assets" | "container-image" | "zip";
  /** Storage key the control plane signs short-lived URLs for. */
  key: string;
  sha256: string;
  sizeBytes: number;
}

export const hostingReleases = pgTable(
  "hosting_releases",
  {
    id: text("id").primaryKey(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => hostingEnvironments.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => hostingProjects.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    status: text("status").$type<HostingReleaseStatus>().notNull(),
    trigger: text("trigger").$type<"push" | "manual" | "rollback" | "cli" | "promote">().notNull(),
    commitSha: text("commit_sha"),
    commitMessage: text("commit_message"),
    branch: text("branch"),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Who or what started it, for display: a name, `push`, `cli`. */
    createdBy: text("created_by"),
    sourceReleaseId: text("source_release_id"),
    /** Stop at `planned` until applied. */
    planOnly: boolean("plan_only").notNull().default(false),
    /** End every pin to older releases at the flip. */
    revokePins: boolean("revoke_pins").notNull().default(false),
    steps: jsonb("steps").$type<HostingDeployStepState[]>().notNull(),
    targets: jsonb("targets").$type<HostingReleaseTarget[]>().notNull(),
    plan: jsonb("plan").$type<HostingDeployPlan | null>(),
    /** What the next release diffs against (`HostingPlanInput`). */
    planInput: jsonb("plan_input").$type<unknown>(),
    routeTable: jsonb("route_table").$type<HostingRouteTable | null>(),
    variables: jsonb("variables")
      .$type<{ name: string; serviceId: string | null; ref: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    artifacts: jsonb("artifacts")
      .$type<HostingReleaseArtifact[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The CI run that builds it, when it built. */
    buildRunId: text("build_run_id"),
    error: text("error"),
    liveAt: timestamp("live_at"),
    /** When it stopped being live (superseded or rolled back from). */
    liveEndedAt: timestamp("live_ended_at"),
    retainedUntil: timestamp("retained_until"),
    /** The deploy pass's claim: due when null or past. */
    nextStepAt: timestamp("next_step_at"),
    claimedUntil: timestamp("claimed_until"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    environmentNumberUnique: uniqueIndex("hosting_releases_environment_number_unique").on(
      t.environmentId,
      t.number,
    ),
    environmentStatusIdx: index("hosting_releases_environment_status_idx").on(
      t.environmentId,
      t.status,
    ),
    dueIdx: index("hosting_releases_due_idx").on(t.status, t.nextStepAt),
    commitIdx: index("hosting_releases_commit_idx").on(t.projectId, t.commitSha),
  }),
);

/**
 * One version a release put on one placement: a Workers script, a VM release
 * on a site, a plugin's deployed version. Pruning and the reaper work from
 * these rows, never from a provider listing alone.
 */
export const hostingDeployments = pgTable(
  "hosting_deployments",
  {
    id: text("id").primaryKey(),
    releaseId: text("release_id")
      .notNull()
      .references(() => hostingReleases.id, { onDelete: "cascade" }),
    environmentId: text("environment_id")
      .notNull()
      .references(() => hostingEnvironments.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    serviceId: text("service_id").notNull(),
    placementKey: text("placement_key").notNull(),
    runtime: text("runtime").$type<HostingRuntime | "target">().notNull(),
    pluginId: text("plugin_id"),
    accountId: text("account_id").references(() => accounts.id, { onDelete: "set null" }),
    region: text("region"),
    /** What the target needs to find it again: a script name, a fleet ref, a `DeployedVersion`. */
    handle: jsonb("handle").$type<Record<string, unknown>>().notNull(),
    status: text("status")
      .$type<"uploading" | "ready" | "failed" | "pruning" | "pruned">()
      .notNull(),
    statusMessage: text("status_message"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    prunedAt: timestamp("pruned_at"),
  },
  (t) => ({
    releaseIdx: index("hosting_deployments_release_idx").on(t.releaseId),
    statusIdx: index("hosting_deployments_status_idx").on(t.status),
  }),
);

/**
 * Short-lived credentials the router signs invocations with, by the key the
 * route table names. Bookkeeping only: the credentials themselves go straight
 * to the router and are never stored here.
 */
export const hostingRouterCredentials = pgTable("hosting_router_credentials", {
  credentialKey: text("credential_key").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  accountId: text("account_id").references(() => accounts.id, { onDelete: "cascade" }),
  /** The deployment whose version the credentials were minted for. */
  deploymentId: text("deployment_id"),
  expiresAt: timestamp("expires_at").notNull(),
  refreshedAt: timestamp("refreshed_at").notNull().defaultNow(),
});

/** Router request figures per minute, route and placement, summed on ingest. */
export const hostingUsageMinutes = pgTable(
  "hosting_usage_minutes",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    environmentId: text("environment_id")
      .notNull()
      .references(() => hostingEnvironments.id, { onDelete: "cascade" }),
    releaseId: text("release_id"),
    /** Empty string when the request matched no route. */
    routeId: text("route_id").notNull(),
    placementKey: text("placement_key").notNull(),
    minute: timestamp("minute").notNull(),
    requests: bigint("requests", { mode: "number" }).notNull().default(0),
    errors: bigint("errors", { mode: "number" }).notNull().default(0),
    durationMsTotal: doublePrecision("duration_ms_total").notNull().default(0),
    p50Ms: doublePrecision("p50_ms"),
    p95Ms: doublePrecision("p95_ms"),
    cpuMs: doublePrecision("cpu_ms").notNull().default(0),
    egressBytes: doublePrecision("egress_bytes").notNull().default(0),
  },
  (t) => ({
    minuteUnique: uniqueIndex("hosting_usage_minutes_unique").on(
      t.environmentId,
      t.routeId,
      t.placementKey,
      t.minute,
    ),
    orgMinuteIdx: index("hosting_usage_minutes_org_minute_idx").on(t.organizationId, t.minute),
  }),
);

/** What the VM fleet reports per service and site. */
export const hostingInstanceUsage = pgTable(
  "hosting_instance_usage",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    environmentId: text("environment_id")
      .notNull()
      .references(() => hostingEnvironments.id, { onDelete: "cascade" }),
    releaseId: text("release_id").notNull(),
    serviceId: text("service_id").notNull(),
    site: text("site").notNull(),
    at: timestamp("at").notNull(),
    instances: integer("instances").notNull(),
    cpuMs: doublePrecision("cpu_ms").notNull(),
    memoryGbSeconds: doublePrecision("memory_gb_seconds").notNull(),
  },
  (t) => ({
    orgAtIdx: index("hosting_instance_usage_org_at_idx").on(t.organizationId, t.at),
    serviceAtIdx: index("hosting_instance_usage_service_at_idx").on(t.serviceId, t.at),
  }),
);

/** Log lines, kept for 7 days. Read newest last by `(at, id)`. */
export const hostingLogLines = pgTable(
  "hosting_log_lines",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    environmentId: text("environment_id")
      .notNull()
      .references(() => hostingEnvironments.id, { onDelete: "cascade" }),
    releaseId: text("release_id"),
    serviceName: text("service_name"),
    placementKey: text("placement_key"),
    level: text("level").$type<"debug" | "info" | "warn" | "error">().notNull(),
    source: text("source").$type<"request" | "app" | "build" | "deploy">().notNull(),
    message: text("message").notNull(),
    request: jsonb("request").$type<{
      method: string;
      path: string;
      status: number;
      durationMs: number;
      traceId: string | null;
    } | null>(),
    at: timestamp("at").notNull(),
  },
  (t) => ({
    environmentAtIdx: index("hosting_log_lines_environment_at_idx").on(t.environmentId, t.at, t.id),
    atIdx: index("hosting_log_lines_at_idx").on(t.at),
  }),
);

/**
 * Hourly storage of the databases we provision, read from the resource's
 * sizing field (`disk-gb` / `disk-mb`), for the `database-storage-gb-hours`
 * meter. Not a FK to the node: usage outlives a deleted node.
 */
export const hostingDatabaseUsage = pgTable(
  "hosting_database_usage",
  {
    databaseId: text("database_id").notNull(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    hour: timestamp("hour").notNull(),
    storageGb: doublePrecision("storage_gb").notNull(),
  },
  (t) => ({
    databaseHourUnique: uniqueIndex("hosting_database_usage_unique").on(t.databaseId, t.hour),
    orgHourIdx: index("hosting_database_usage_org_hour_idx").on(t.organizationId, t.hour),
  }),
);

/**
 * One organization's usage of one meter on one UTC day, as sent to Stripe:
 * written when the day is over, sent once (`reported_at`), with the
 * identifier `hosting-<org>-<meter>-<day>` so a retry is deduplicated.
 */
export const hostingUsageReports = pgTable(
  "hosting_usage_reports",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    meter: text("meter").notNull(),
    /** `YYYY-MM-DD`, UTC. */
    day: text("day").notNull(),
    quantity: doublePrecision("quantity").notNull(),
    reportedAt: timestamp("reported_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    orgMeterDayUnique: uniqueIndex("hosting_usage_reports_unique").on(
      t.organizationId,
      t.meter,
      t.day,
    ),
    unreportedIdx: index("hosting_usage_reports_unreported_idx").on(t.reportedAt),
  }),
);
