/**
 * Hosting: `/api/org/:orgId/hosting`, the organization-wide hosting settings,
 * Neon/AWS compute guardrails, usage summary, and hosted projects list.
 */
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  HOSTING_AWS_REGIONS,
  HOSTING_EJECT_STATUSES,
  HOSTING_NEON_REGIONS,
  HOSTING_PREVIEW_PROTECTIONS,
  HOSTING_RUNTIMES,
  HOSTING_USAGE_COMPONENTS,
} from "@infrawrench/client-core";
import { InvalidRequestMessage, RequiredPermission, SuccessDescription } from "../http/annotations";
import { withApiDefaults } from "../http/api-defaults";
import { BadRequest } from "../http/errors";
import { OrgAuth } from "../http/middleware-tags";
import { OrgParams } from "../http/schemas/common";

export const OrgHostingLimitsSchema = Schema.Struct({
  neonMinCu: Schema.Finite,
  neonMaxCu: Schema.Finite,
  neonSuspendTimeoutSeconds: Schema.Int,
  neonMaxStorageGb: Schema.Int,
  neonMaxPreviewBranches: Schema.Int,
  neonPreviewBranchTtlHours: Schema.Int,
  neonMonthlyBudgetCents: Schema.NullOr(Schema.Int),
  neonRegion: Schema.Literals(HOSTING_NEON_REGIONS),
  awsMemoryMb: Schema.Int,
  awsTimeoutSeconds: Schema.Int,
  awsMaxConcurrency: Schema.Int,
  awsSnapStartEnabled: Schema.Boolean,
  awsRegion: Schema.Literals(HOSTING_AWS_REGIONS),
  awsMonthlyBudgetCents: Schema.NullOr(Schema.Int),
  skewProtectionMaxAgeSeconds: Schema.Int,
  maxRetainedVersions: Schema.Int,
  defaultPreviewProtection: Schema.Literals(HOSTING_PREVIEW_PROTECTIONS),
  monthlyHostingBudgetCents: Schema.NullOr(Schema.Int),
}).annotate({ identifier: "OrgHostingLimits" });

export const OrgHostingLimitsPatchSchema = Schema.Struct({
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
  defaultPreviewProtection: Schema.optionalKey(Schema.Literals(HOSTING_PREVIEW_PROTECTIONS)),
  monthlyHostingBudgetCents: Schema.optionalKey(Schema.NullOr(Schema.Int)),
}).annotate({ identifier: "OrgHostingLimitsPatch" });

export const OrgHostingComponentPriceSchema = Schema.Struct({
  component: Schema.Literals(HOSTING_USAGE_COMPONENTS),
  label: Schema.String,
  category: Schema.Literals(["workers", "lambda", "neon", "hyperdrive", "registry", "domains"]),
  unitLabel: Schema.String,
  unitDivisor: Schema.Finite,
  includedMonthlyUnits: Schema.Finite,
  priceMicrosPerBlock: Schema.Finite,
  rateSummary: Schema.String,
  ejectable: Schema.Boolean,
}).annotate({ identifier: "OrgHostingComponentPrice" });

export const OrgHostingSettingsSchema = Schema.Struct({
  organizationId: Schema.String,
  limits: OrgHostingLimitsSchema,
  previewDomain: Schema.String,
  registryHost: Schema.String,
  pricing: Schema.Array(OrgHostingComponentPriceSchema),
  updatedAt: Schema.NullOr(Schema.String),
}).annotate({ identifier: "OrgHostingSettings" });

export const OrgHostingUsageLineSchema = Schema.Struct({
  component: Schema.Literals(HOSTING_USAGE_COMPONENTS),
  label: Schema.String,
  category: Schema.Literals(["workers", "lambda", "neon", "hyperdrive", "registry", "domains"]),
  unitLabel: Schema.String,
  totalUnits: Schema.Finite,
  includedUnits: Schema.Finite,
  billableUnits: Schema.Finite,
  estimatedCostMicros: Schema.Finite,
  rateSummary: Schema.String,
}).annotate({ identifier: "OrgHostingUsageLine" });

export const OrgHostingUsageSummarySchema = Schema.Struct({
  month: Schema.String,
  lines: Schema.Array(OrgHostingUsageLineSchema),
  totalEstimatedCostMicros: Schema.Finite,
  activeProjects: Schema.Int,
  managedProjects: Schema.Int,
  ejectedProjects: Schema.Int,
  activePreviewBranches: Schema.Int,
  customDomains: Schema.Int,
}).annotate({ identifier: "OrgHostingUsageSummary" });

export const OrgHostingProjectSummarySchema = Schema.Struct({
  id: Schema.String,
  repositoryId: Schema.String,
  repositoryFullName: Schema.String,
  slug: Schema.String,
  runtime: Schema.Literals(HOSTING_RUNTIMES),
  productionUrl: Schema.String,
  ejectStatus: Schema.Literals(HOSTING_EJECT_STATUSES),
  cloudflareEjected: Schema.Boolean,
  neonEjected: Schema.Boolean,
  awsEjected: Schema.Boolean,
  previewProtection: Schema.Literals(HOSTING_PREVIEW_PROTECTIONS),
  activePreviewBranches: Schema.Int,
  customDomainCount: Schema.Int,
  lastDeployedAt: Schema.NullOr(Schema.String),
}).annotate({ identifier: "OrgHostingProjectSummary" });

export const OrgHostingProjectListSchema = Schema.Struct({
  projects: Schema.Array(OrgHostingProjectSummarySchema),
}).annotate({ identifier: "OrgHostingProjectList" });

export class OrgHostingGroup extends HttpApiGroup.make("orgHosting")
  .add(
    HttpApiEndpoint.get("getSettings", "/settings", {
      params: OrgParams,
      success: OrgHostingSettingsSchema,
    })
      .annotate(RequiredPermission, "git:read")
      .annotate(OpenApi.Summary, "Get organization-wide Ombud hosting limits and pricing")
      .annotate(SuccessDescription, "Organization hosting limits, domains, and price catalog"),

    HttpApiEndpoint.put("updateSettings", "/settings", {
      params: OrgParams,
      payload: OrgHostingLimitsPatchSchema,
      success: OrgHostingSettingsSchema,
      error: [BadRequest],
    })
      .annotate(RequiredPermission, "git:admin")
      .annotate(OpenApi.Summary, "Update organization-wide Neon and AWS hosting limits")
      .annotate(SuccessDescription, "Updated organization hosting settings")
      .annotate(InvalidRequestMessage, "Invalid hosting limits"),

    HttpApiEndpoint.get("getUsage", "/usage", {
      params: OrgParams,
      query: {
        month: Schema.optionalKey(Schema.String),
      },
      success: OrgHostingUsageSummarySchema,
    })
      .annotate(RequiredPermission, "git:read")
      .annotate(OpenApi.Summary, "Get monthly managed hosting usage and estimated cost")
      .annotate(SuccessDescription, "Monthly hosting usage breakdown"),

    HttpApiEndpoint.get("listProjects", "/projects", {
      params: OrgParams,
      success: OrgHostingProjectListSchema,
    })
      .annotate(RequiredPermission, "git:read")
      .annotate(OpenApi.Summary, "List Ombud hosted projects in the organization")
      .annotate(SuccessDescription, "Hosted repository projects"),
  )
  .prefix("/api/org/:orgId/hosting")
  .middleware(OrgAuth)
  .annotate(OpenApi.Title, "Hosting") {}

export class OrgHostingApi extends withApiDefaults(HttpApi.make("hosting").add(OrgHostingGroup)) {}
