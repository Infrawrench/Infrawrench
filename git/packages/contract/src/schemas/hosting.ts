/**
 * Ombud one-click hosting API schemas: projects, deployments, branch previews,
 * Hyperdrive databases, built-in SQL console (when not ejected), Cloudflare
 * for SaaS custom domains, container registry images, and ejection to
 * connected Infrawrench accounts.
 */
import { Schema } from "effect";
import {
  HOSTING_AWS_REGIONS,
  HOSTING_DEPLOYMENT_STATUSES,
  HOSTING_EJECT_STATUSES,
  HOSTING_NEON_REGIONS,
  HOSTING_PREVIEW_PROTECTIONS,
  HOSTING_RUNTIMES,
} from "@infrawrench/client-core";
export {
  DEFAULT_HOSTING_LIMITS,
  DEFAULT_HOSTING_PREVIEW_DOMAIN,
  DEFAULT_HOSTING_REGISTRY_HOST,
  HOSTING_AWS_REGIONS,
  HOSTING_NEON_REGIONS,
  HOSTING_PRICING_LIST,
  clampRepoLimitsToOrg,
  hostingBranchHostname,
  hostingDeploymentHostname,
  hostingProductionHostname,
  hostingProjectSlug,
  type HostingPreviewProtection,
} from "@infrawrench/client-core";
import { IsoDateTime } from "./common";

export const HostingRuntimeSchema = Schema.Literals(HOSTING_RUNTIMES).annotate({
  identifier: "HostingRuntime",
});
export type HostingRuntimeSchema = typeof HostingRuntimeSchema.Type;

export const HostingPreviewProtectionSchema = Schema.Literals(HOSTING_PREVIEW_PROTECTIONS).annotate(
  { identifier: "HostingPreviewProtection" },
);
export type HostingPreviewProtectionSchema = typeof HostingPreviewProtectionSchema.Type;

export const HostingDeploymentStatusSchema = Schema.Literals(HOSTING_DEPLOYMENT_STATUSES).annotate({
  identifier: "HostingDeploymentStatus",
});
export type HostingDeploymentStatusSchema = typeof HostingDeploymentStatusSchema.Type;

export const HostingEjectStatusSchema = Schema.Literals(HOSTING_EJECT_STATUSES).annotate({
  identifier: "HostingEjectStatus",
});
export type HostingEjectStatusSchema = typeof HostingEjectStatusSchema.Type;

/** Compact hosting configuration offered on the New Repository page. */
export const NewRepoHostingConfig = Schema.Struct({
  enabled: Schema.Boolean,
  runtime: Schema.optionalKey(Schema.Literals(["auto", "static", "worker", "hybrid"])),
  database: Schema.optionalKey(Schema.Boolean),
  hyperdrive: Schema.optionalKey(Schema.Boolean),
  previewProtection: Schema.optionalKey(HostingPreviewProtectionSchema),
}).annotate({ identifier: "NewRepoHostingConfig" });
export type NewRepoHostingConfig = typeof NewRepoHostingConfig.Type;

export const HostingLimitsPatch = Schema.Struct({
  neonMinCu: Schema.optionalKey(Schema.Finite),
  neonMaxCu: Schema.optionalKey(Schema.Finite),
  neonSuspendTimeoutSeconds: Schema.optionalKey(Schema.Int),
  neonMaxStorageGb: Schema.optionalKey(Schema.Int),
  neonMaxPreviewBranches: Schema.optionalKey(Schema.Int),
  neonPreviewBranchTtlHours: Schema.optionalKey(Schema.Int),
  neonMonthlyBudgetCents: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  neonRegion: Schema.optionalKey(Schema.Literals(HOSTING_NEON_REGIONS)),
  awsMemoryMb: Schema.optionalKey(Schema.Int),
  awsTimeoutSeconds: Schema.optionalKey(Schema.Int),
  awsMaxConcurrency: Schema.optionalKey(Schema.Int),
  awsSnapStartEnabled: Schema.optionalKey(Schema.Boolean),
  awsRegion: Schema.optionalKey(Schema.Literals(HOSTING_AWS_REGIONS)),
  awsMonthlyBudgetCents: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  skewProtectionMaxAgeSeconds: Schema.optionalKey(Schema.Int),
  maxRetainedVersions: Schema.optionalKey(Schema.Int),
  defaultPreviewProtection: Schema.optionalKey(HostingPreviewProtectionSchema),
  monthlyHostingBudgetCents: Schema.optionalKey(Schema.NullOr(Schema.Int)),
}).annotate({ identifier: "HostingLimitsPatch" });
export type HostingLimitsPatch = typeof HostingLimitsPatch.Type;

export const HostingLimitsView = Schema.Struct({
  neonMinCu: Schema.Finite,
  neonMaxCu: Schema.Finite,
  neonSuspendTimeoutSeconds: Schema.Int,
  neonMaxStorageGb: Schema.Int,
  neonMaxPreviewBranches: Schema.Int,
  neonPreviewBranchTtlHours: Schema.Int,
  neonMonthlyBudgetCents: Schema.NullOr(Schema.Int),
  neonRegion: Schema.String,
  awsMemoryMb: Schema.Int,
  awsTimeoutSeconds: Schema.Int,
  awsMaxConcurrency: Schema.Int,
  awsSnapStartEnabled: Schema.Boolean,
  awsRegion: Schema.String,
  awsMonthlyBudgetCents: Schema.NullOr(Schema.Int),
  skewProtectionMaxAgeSeconds: Schema.Int,
  maxRetainedVersions: Schema.Int,
  defaultPreviewProtection: HostingPreviewProtectionSchema,
  monthlyHostingBudgetCents: Schema.NullOr(Schema.Int),
}).annotate({ identifier: "HostingLimitsView" });
export type HostingLimitsView = typeof HostingLimitsView.Type;

export const HostingProjectView = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  enabled: Schema.Boolean,
  configPath: Schema.String,
  framework: Schema.NullOr(Schema.String),
  runtime: HostingRuntimeSchema,
  productionUrl: Schema.String,
  autoDeployProduction: Schema.Boolean,
  autoDeployPreviews: Schema.Boolean,
  externalPreviewsRequireApproval: Schema.Boolean,
  previewProtection: HostingPreviewProtectionSchema,
  hasPreviewPassword: Schema.Boolean,
  skewProtectionEnabled: Schema.Boolean,
  skewMaxAgeSeconds: Schema.Int,
  retainedVersions: Schema.Int,
  ejectStatus: HostingEjectStatusSchema,
  cloudflareAccountId: Schema.NullOr(Schema.String),
  neonAccountId: Schema.NullOr(Schema.String),
  awsAccountId: Schema.NullOr(Schema.String),
  ejectedAt: Schema.NullOr(IsoDateTime),
  activeProductionDeploymentId: Schema.NullOr(Schema.String),
  neonProjectId: Schema.NullOr(Schema.String),
  neonRegion: Schema.NullOr(Schema.String),
  awsLambdaFunctionName: Schema.NullOr(Schema.String),
  awsRegion: Schema.NullOr(Schema.String),
  limitsOverride: Schema.NullOr(HostingLimitsPatch),
  effectiveLimits: HostingLimitsView,
  orgLimits: HostingLimitsView,
  lastDeployedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).annotate({ identifier: "HostingProjectView" });
export type HostingProjectView = typeof HostingProjectView.Type;

export const HostingDatabaseView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  binding: Schema.String,
  provider: Schema.Literals(["neon", "external"]),
  isPrimary: Schema.Boolean,
  neonProjectId: Schema.NullOr(Schema.String),
  neonBranchId: Schema.NullOr(Schema.String),
  neonEndpointHost: Schema.NullOr(Schema.String),
  hyperdriveConfigId: Schema.NullOr(Schema.String),
  hyperdriveCaching: Schema.Boolean,
  hyperdriveMaxAgeSeconds: Schema.NullOr(Schema.Int),
  ejected: Schema.Boolean,
  sqlUiAvailable: Schema.Boolean,
  createdAt: IsoDateTime,
}).annotate({ identifier: "HostingDatabaseView" });
export type HostingDatabaseView = typeof HostingDatabaseView.Type;

export const HostingBranchPreviewView = Schema.Struct({
  id: Schema.String,
  branchName: Schema.String,
  previewSlug: Schema.String,
  previewUrl: Schema.String,
  neonBranchId: Schema.NullOr(Schema.String),
  neonEndpointHost: Schema.NullOr(Schema.String),
  hyperdriveConfigId: Schema.NullOr(Schema.String),
  activeDeploymentId: Schema.NullOr(Schema.String),
  isExternal: Schema.Boolean,
  lastDeployedAt: Schema.NullOr(IsoDateTime),
  expiresAt: Schema.NullOr(IsoDateTime),
}).annotate({ identifier: "HostingBranchPreviewView" });
export type HostingBranchPreviewView = typeof HostingBranchPreviewView.Type;

export const HostingDeploymentView = Schema.Struct({
  id: Schema.String,
  shortId: Schema.String,
  branchName: Schema.String,
  isProduction: Schema.Boolean,
  isExternal: Schema.Boolean,
  commitSha: Schema.String,
  status: HostingDeploymentStatusSchema,
  runtime: HostingRuntimeSchema,
  approvedByUserId: Schema.NullOr(Schema.String),
  approvedAt: Schema.NullOr(IsoDateTime),
  previewUrl: Schema.String,
  deploymentUrl: Schema.String,
  cfWorkerScript: Schema.NullOr(Schema.String),
  awsLambdaVersion: Schema.NullOr(Schema.String),
  awsLambdaAlias: Schema.NullOr(Schema.String),
  nativeRoutes: Schema.Array(Schema.String),
  containerImageRef: Schema.NullOr(Schema.String),
  migrationStatus: Schema.Literals(["none", "pending", "running", "succeeded", "failed"]),
  migrationLog: Schema.NullOr(Schema.String),
  buildLog: Schema.NullOr(Schema.String),
  skewExpiresAt: Schema.NullOr(IsoDateTime),
  errorMessage: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(IsoDateTime),
  finishedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
}).annotate({ identifier: "HostingDeploymentView" });
export type HostingDeploymentView = typeof HostingDeploymentView.Type;

export const HostingDomainRecord = Schema.Struct({
  type: Schema.Literals(["txt", "cname", "http"]),
  name: Schema.String,
  value: Schema.String,
  status: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "HostingDomainRecord" });

export const HostingCustomDomainView = Schema.Struct({
  id: Schema.String,
  hostname: Schema.String,
  branchName: Schema.NullOr(Schema.String),
  status: Schema.Literals(["pending", "pending_validation", "active", "failed", "deleting"]),
  sslStatus: Schema.String,
  cnameTarget: Schema.String,
  verificationRecords: Schema.Array(HostingDomainRecord),
  lastError: Schema.NullOr(Schema.String),
  lastCheckedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
}).annotate({ identifier: "HostingCustomDomainView" });
export type HostingCustomDomainView = typeof HostingCustomDomainView.Type;

export const HostingEnvVarView = Schema.Struct({
  id: Schema.String,
  environment: Schema.Literals(["all", "production", "preview"]),
  key: Schema.String,
  isSecret: Schema.Boolean,
  updatedAt: IsoDateTime,
}).annotate({ identifier: "HostingEnvVarView" });
export type HostingEnvVarView = typeof HostingEnvVarView.Type;

export const HostingContainerTagView = Schema.Struct({
  tag: Schema.String,
  digest: Schema.String,
  sizeBytes: Schema.Finite,
  platforms: Schema.Array(Schema.String),
  updatedAt: IsoDateTime,
}).annotate({ identifier: "HostingContainerTagView" });

export const HostingContainerImageView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  fullReference: Schema.String,
  totalBytes: Schema.Finite,
  tags: Schema.Array(HostingContainerTagView),
  updatedAt: IsoDateTime,
}).annotate({ identifier: "HostingContainerImageView" });
export type HostingContainerImageView = typeof HostingContainerImageView.Type;

export const HostingAnalysisResult = Schema.Struct({
  framework: Schema.String,
  packageManager: Schema.String,
  runtime: HostingRuntimeSchema,
  nativeModules: Schema.Array(Schema.String),
  durableObjects: Schema.Array(Schema.String),
  databaseDetected: Schema.Boolean,
  ormDetected: Schema.NullOr(Schema.String),
  migrationCommand: Schema.NullOr(Schema.String),
  migrationDirectory: Schema.NullOr(Schema.String),
  hasDockerfile: Schema.Boolean,
  confidence: Schema.Literals(["high", "medium", "low"]),
  usedAi: Schema.Boolean,
  notes: Schema.Array(Schema.String),
  yaml: Schema.String,
}).annotate({ identifier: "HostingAnalysisResult" });
export type HostingAnalysisResult = typeof HostingAnalysisResult.Type;

export const HostingOverview = Schema.Struct({
  previewDomain: Schema.String,
  registryHost: Schema.String,
  project: Schema.NullOr(HostingProjectView),
  databases: Schema.Array(HostingDatabaseView),
  branches: Schema.Array(HostingBranchPreviewView),
  deployments: Schema.Array(HostingDeploymentView),
  domains: Schema.Array(HostingCustomDomainView),
  envVars: Schema.Array(HostingEnvVarView),
  images: Schema.Array(HostingContainerImageView),
  configYaml: Schema.NullOr(Schema.String),
}).annotate({ identifier: "HostingOverview" });
export type HostingOverview = typeof HostingOverview.Type;

export const HostingEnableInput = Schema.Struct({
  useAi: Schema.optionalKey(Schema.Boolean),
  commitConfig: Schema.optionalKey(Schema.Boolean),
  yaml: Schema.optionalKey(Schema.String),
  previewProtection: Schema.optionalKey(HostingPreviewProtectionSchema),
  previewPassword: Schema.optionalKey(Schema.String),
  runtime: Schema.optionalKey(HostingRuntimeSchema),
  database: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "HostingEnableInput" });
export type HostingEnableInput = typeof HostingEnableInput.Type;

export const HostingUpdateInput = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  autoDeployProduction: Schema.optionalKey(Schema.Boolean),
  autoDeployPreviews: Schema.optionalKey(Schema.Boolean),
  externalPreviewsRequireApproval: Schema.optionalKey(Schema.Boolean),
  previewProtection: Schema.optionalKey(HostingPreviewProtectionSchema),
  previewPassword: Schema.optionalKey(Schema.NullOr(Schema.String)),
  skewProtectionEnabled: Schema.optionalKey(Schema.Boolean),
  skewMaxAgeSeconds: Schema.optionalKey(Schema.Int),
  retainedVersions: Schema.optionalKey(Schema.Int),
  limitsOverride: Schema.optionalKey(Schema.NullOr(HostingLimitsPatch)),
}).annotate({ identifier: "HostingUpdateInput" });
export type HostingUpdateInput = typeof HostingUpdateInput.Type;

export const HostingDeployInput = Schema.Struct({
  branch: Schema.optionalKey(Schema.String),
  commitSha: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "HostingDeployInput" });

export const HostingDatabaseCreateInput = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  binding: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  provider: Schema.Literals(["neon", "external"]),
  connectionUrl: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
  ),
  caching: Schema.optionalKey(Schema.Boolean),
  maxAgeSeconds: Schema.optionalKey(Schema.Int),
}).annotate({ identifier: "HostingDatabaseCreateInput" });

export const HostingSqlQueryInput = Schema.Struct({
  branchName: Schema.optionalKey(Schema.String),
  databaseId: Schema.optionalKey(Schema.String),
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(32_000)),
  readOnly: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "HostingSqlQueryInput" });

export const HostingSqlQueryResult = Schema.Struct({
  command: Schema.String,
  rowCount: Schema.Int,
  fields: Schema.Array(Schema.Struct({ name: Schema.String, dataTypeID: Schema.Int })),
  rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  durationMs: Schema.Int,
  truncated: Schema.Boolean,
}).annotate({ identifier: "HostingSqlQueryResult" });
export type HostingSqlQueryResult = typeof HostingSqlQueryResult.Type;

export const HostingSqlSchema = Schema.Struct({
  branchName: Schema.String,
  tables: Schema.Array(
    Schema.Struct({
      schema: Schema.String,
      name: Schema.String,
      estimatedRows: Schema.Int,
      columns: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          dataType: Schema.String,
          nullable: Schema.Boolean,
          defaultValue: Schema.NullOr(Schema.String),
        }),
      ),
    }),
  ),
}).annotate({ identifier: "HostingSqlSchema" });
export type HostingSqlSchema = typeof HostingSqlSchema.Type;

export const HostingDomainCreateInput = Schema.Struct({
  hostname: Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(253)),
  branchName: Schema.optionalKey(Schema.NullOr(Schema.String)),
}).annotate({ identifier: "HostingDomainCreateInput" });

export const HOSTING_SECRET_GENERATORS = ["base64_32", "hex_32", "hex_64"] as const;
export type HostingSecretGenerator = (typeof HOSTING_SECRET_GENERATORS)[number];

export const HostingEnvVarSetInput = Schema.Struct({
  environment: Schema.optionalKey(Schema.Literals(["all", "production", "preview"])),
  key: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  value: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32_000))),
  generate: Schema.optionalKey(Schema.Literals(HOSTING_SECRET_GENERATORS)),
  isSecret: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "HostingEnvVarSetInput" });

export const HostingEjectAccount = Schema.Struct({
  id: Schema.String,
  pluginId: Schema.Literals(["cloudflare", "neon", "aws"]),
  displayName: Schema.String,
}).annotate({ identifier: "HostingEjectAccount" });
export type HostingEjectAccount = typeof HostingEjectAccount.Type;

export const HostingEjectSelection = Schema.Struct({
  cloudflareAccountId: Schema.NullOr(Schema.String),
  neonAccountId: Schema.NullOr(Schema.String),
  awsAccountId: Schema.NullOr(Schema.String),
}).annotate({ identifier: "HostingEjectSelection" });
export type HostingEjectSelection = typeof HostingEjectSelection.Type;

export const HostingEjectPlanView = Schema.Struct({
  projectSlug: Schema.String,
  runtime: HostingRuntimeSchema,
  resultingStatus: Schema.Literals(["managed", "partial", "ejected"]),
  containerRegistryPolicy: Schema.Literal("retained_managed"),
  containerRegistryNote: Schema.String,
  steps: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      provider: Schema.Literals(["cloudflare", "neon", "aws", "registry"]),
      action: Schema.Literals(["migrate", "keep_managed", "skip"]),
      title: Schema.String,
      detail: Schema.String,
      targetAccountName: Schema.optionalKey(Schema.String),
    }),
  ),
  warnings: Schema.Array(Schema.String),
  terraformHcl: Schema.String,
}).annotate({ identifier: "HostingEjectPlanView" });
export type HostingEjectPlanView = typeof HostingEjectPlanView.Type;

export const HostingEjectResult = Schema.Struct({
  ejectionId: Schema.String,
  status: Schema.Literals(["running", "completed", "failed"]),
  project: HostingProjectView,
  plan: HostingEjectPlanView,
  progress: Schema.Array(
    Schema.Struct({
      step: Schema.String,
      status: Schema.String,
      detail: Schema.String,
      at: IsoDateTime,
    }),
  ),
}).annotate({ identifier: "HostingEjectResult" });
export type HostingEjectResult = typeof HostingEjectResult.Type;
