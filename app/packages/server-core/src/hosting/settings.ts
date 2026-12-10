/**
 * Organization-level hosting limits settings and project summaries.
 * Drives Settings > Hosting in the Infrawrench app and enforces org ceilings
 * across repositories hosted on Ombud.
 */
import { desc, eq, isNull, sql } from "drizzle-orm";
import {
  DEFAULT_HOSTING_LIMITS,
  DEFAULT_HOSTING_PREVIEW_DOMAIN,
  DEFAULT_HOSTING_REGISTRY_HOST,
  HOSTING_PRICING_LIST,
  hostingLimitsError,
  hostingProductionHostname,
  type HostingAwsRegion,
  type HostingLimits,
  type HostingNeonRegion,
  type OrgHostingProjectSummary,
  type OrgHostingSettings,
} from "@infrawrench/client-core";

import { db } from "../db/client.js";
import {
  gitHostingBranches,
  gitHostingCustomDomains,
  gitHostingProjects,
  gitNamespaces,
  gitRepositories,
  orgHostingSettings,
} from "../db/schema.js";

function rowToLimits(row: typeof orgHostingSettings.$inferSelect): HostingLimits {
  return {
    neonMinCu: row.neonMinCu,
    neonMaxCu: row.neonMaxCu,
    neonSuspendTimeoutSeconds: row.neonSuspendTimeoutSeconds,
    neonMaxStorageGb: row.neonMaxStorageGb,
    neonMaxPreviewBranches: row.neonMaxPreviewBranches,
    neonPreviewBranchTtlHours: row.neonPreviewBranchTtlHours,
    neonMonthlyBudgetCents: row.neonMonthlyBudgetCents,
    neonRegion: row.neonRegion as HostingNeonRegion,
    awsMemoryMb: row.awsMemoryMb,
    awsTimeoutSeconds: row.awsTimeoutSeconds,
    awsMaxConcurrency: row.awsMaxConcurrency,
    awsSnapStartEnabled: row.awsSnapStartEnabled,
    awsRegion: row.awsRegion as HostingAwsRegion,
    awsMonthlyBudgetCents: row.awsMonthlyBudgetCents,
    skewProtectionMaxAgeSeconds: row.skewProtectionMaxAgeSeconds,
    maxRetainedVersions: row.maxRetainedVersions,
    defaultPreviewProtection: row.defaultPreviewProtection,
    monthlyHostingBudgetCents: row.monthlyHostingBudgetCents,
  };
}

export async function getOrgHostingLimits(organizationId: string): Promise<HostingLimits> {
  const [row] = await db
    .select()
    .from(orgHostingSettings)
    .where(eq(orgHostingSettings.organizationId, organizationId))
    .limit(1);
  return row ? rowToLimits(row) : DEFAULT_HOSTING_LIMITS;
}

export async function getOrgHostingSettings(organizationId: string): Promise<OrgHostingSettings> {
  const [row] = await db
    .select()
    .from(orgHostingSettings)
    .where(eq(orgHostingSettings.organizationId, organizationId))
    .limit(1);
  return {
    organizationId,
    limits: row ? rowToLimits(row) : DEFAULT_HOSTING_LIMITS,
    previewDomain: process.env["HOSTING_PREVIEW_DOMAIN"] || DEFAULT_HOSTING_PREVIEW_DOMAIN,
    registryHost: process.env["HOSTING_REGISTRY_HOST"] || DEFAULT_HOSTING_REGISTRY_HOST,
    pricing: HOSTING_PRICING_LIST,
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
  };
}

export class HostingSettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostingSettingsValidationError";
  }
}

export async function updateOrgHostingSettings(
  organizationId: string,
  patch: Partial<HostingLimits>,
  updatedByUserId: string | null,
): Promise<OrgHostingSettings> {
  const current = await getOrgHostingLimits(organizationId);
  const merged: HostingLimits = {
    ...current,
    ...patch,
  };
  const err = hostingLimitsError(merged);
  if (err) throw new HostingSettingsValidationError(err);

  const now = new Date();
  await db
    .insert(orgHostingSettings)
    .values({
      organizationId,
      neonMinCu: merged.neonMinCu,
      neonMaxCu: merged.neonMaxCu,
      neonSuspendTimeoutSeconds: merged.neonSuspendTimeoutSeconds,
      neonMaxStorageGb: merged.neonMaxStorageGb,
      neonMaxPreviewBranches: merged.neonMaxPreviewBranches,
      neonPreviewBranchTtlHours: merged.neonPreviewBranchTtlHours,
      neonMonthlyBudgetCents: merged.neonMonthlyBudgetCents,
      neonRegion: merged.neonRegion,
      awsMemoryMb: merged.awsMemoryMb,
      awsTimeoutSeconds: merged.awsTimeoutSeconds,
      awsMaxConcurrency: merged.awsMaxConcurrency,
      awsSnapStartEnabled: merged.awsSnapStartEnabled,
      awsRegion: merged.awsRegion,
      awsMonthlyBudgetCents: merged.awsMonthlyBudgetCents,
      skewProtectionMaxAgeSeconds: merged.skewProtectionMaxAgeSeconds,
      maxRetainedVersions: merged.maxRetainedVersions,
      defaultPreviewProtection: merged.defaultPreviewProtection,
      monthlyHostingBudgetCents: merged.monthlyHostingBudgetCents,
      updatedByUserId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: orgHostingSettings.organizationId,
      set: {
        neonMinCu: merged.neonMinCu,
        neonMaxCu: merged.neonMaxCu,
        neonSuspendTimeoutSeconds: merged.neonSuspendTimeoutSeconds,
        neonMaxStorageGb: merged.neonMaxStorageGb,
        neonMaxPreviewBranches: merged.neonMaxPreviewBranches,
        neonPreviewBranchTtlHours: merged.neonPreviewBranchTtlHours,
        neonMonthlyBudgetCents: merged.neonMonthlyBudgetCents,
        neonRegion: merged.neonRegion,
        awsMemoryMb: merged.awsMemoryMb,
        awsTimeoutSeconds: merged.awsTimeoutSeconds,
        awsMaxConcurrency: merged.awsMaxConcurrency,
        awsSnapStartEnabled: merged.awsSnapStartEnabled,
        awsRegion: merged.awsRegion,
        awsMonthlyBudgetCents: merged.awsMonthlyBudgetCents,
        skewProtectionMaxAgeSeconds: merged.skewProtectionMaxAgeSeconds,
        maxRetainedVersions: merged.maxRetainedVersions,
        defaultPreviewProtection: merged.defaultPreviewProtection,
        monthlyHostingBudgetCents: merged.monthlyHostingBudgetCents,
        updatedByUserId,
        updatedAt: now,
      },
    });

  return getOrgHostingSettings(organizationId);
}

export async function listOrgHostingProjects(
  organizationId: string,
): Promise<OrgHostingProjectSummary[]> {
  const previewDomain = process.env["HOSTING_PREVIEW_DOMAIN"] || DEFAULT_HOSTING_PREVIEW_DOMAIN;
  const rows = await db
    .select({
      id: gitHostingProjects.id,
      repositoryId: gitHostingProjects.repositoryId,
      repoName: gitRepositories.name,
      namespaceSlug: gitNamespaces.slug,
      slug: gitHostingProjects.slug,
      runtime: gitHostingProjects.runtime,
      ejectStatus: gitHostingProjects.ejectStatus,
      cloudflareAccountId: gitHostingProjects.cloudflareAccountId,
      neonAccountId: gitHostingProjects.neonAccountId,
      awsAccountId: gitHostingProjects.awsAccountId,
      previewProtection: gitHostingProjects.previewProtection,
      lastDeployedAt: gitHostingProjects.lastDeployedAt,
      activePreviewBranches: sql<number>`(
        SELECT count(*)::int FROM ${gitHostingBranches} b
        WHERE b.project_id = ${gitHostingProjects.id} AND b.deleted_at IS NULL
      )`,
      customDomainCount: sql<number>`(
        SELECT count(*)::int FROM ${gitHostingCustomDomains} d
        WHERE d.project_id = ${gitHostingProjects.id} AND d.status <> 'deleting'
      )`,
    })
    .from(gitHostingProjects)
    .innerJoin(gitRepositories, eq(gitRepositories.id, gitHostingProjects.repositoryId))
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
    .where(eq(gitHostingProjects.organizationId, organizationId))
    .orderBy(desc(gitHostingProjects.updatedAt));

  return rows.map((r) => ({
    id: r.id,
    repositoryId: r.repositoryId,
    repositoryFullName: `${r.namespaceSlug}/${r.repoName}`,
    slug: r.slug,
    runtime: r.runtime,
    productionUrl: `https://${hostingProductionHostname(r.slug, previewDomain)}`,
    ejectStatus: r.ejectStatus,
    cloudflareEjected: r.cloudflareAccountId !== null,
    neonEjected: r.neonAccountId !== null,
    awsEjected: r.awsAccountId !== null,
    previewProtection: r.previewProtection,
    activePreviewBranches: Number(r.activePreviewBranches ?? 0),
    customDomainCount: Number(r.customDomainCount ?? 0),
    lastDeployedAt: r.lastDeployedAt ? r.lastDeployedAt.toISOString() : null,
  }));
}

/** Count active non-deleted preview branches for a project (used to enforce `neonMaxPreviewBranches`). */
export async function countActivePreviewBranches(projectId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(gitHostingBranches)
    .where(
      sql`${gitHostingBranches.projectId} = ${projectId} AND ${isNull(gitHostingBranches.deletedAt)}`,
    );
  return Number(row?.count ?? 0);
}
