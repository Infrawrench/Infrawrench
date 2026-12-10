/**
 * Database queries and helpers for Ombud one-click hosting projects,
 * deployments, branch previews, Hyperdrive databases, custom domains,
 * encrypted env vars, container registry images, and org membership checks
 * (for requiring maintainer opt-in on external branch previews).
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  DEFAULT_HOSTING_LIMITS,
  DEFAULT_HOSTING_PREVIEW_DOMAIN,
  DEFAULT_HOSTING_REGISTRY_HOST,
  clampRepoLimitsToOrg,
  hostingBranchHostname,
  hostingBranchSlug,
  hostingDeploymentHostname,
  hostingProductionHostname,
  hostingProjectSlug,
  type HostingDeploymentStatus,
  type HostingLimits,
  type HostingPreviewProtection,
  type HostingRuntime,
} from "@infrawrench/client-core";
import {
  gitContainerImages,
  gitContainerManifests,
  gitContainerTags,
  gitHostingBranches,
  gitHostingCustomDomains,
  gitHostingDatabases,
  gitHostingDeployments,
  gitHostingEjections,
  gitHostingEnvVars,
  gitHostingProjects,
  organizationMembers,
} from "@infrawrench/server-core/db/schema";
import { buildAad, decrypt, encrypt } from "@infrawrench/server-core/encryption";
import { getOrgHostingLimits } from "@infrawrench/server-core/hosting/settings";
import { db, newId } from "../db/client";
import type { Env } from "../env";

export type HostingProjectRow = typeof gitHostingProjects.$inferSelect;
export type HostingDatabaseRow = typeof gitHostingDatabases.$inferSelect;
export type HostingBranchRow = typeof gitHostingBranches.$inferSelect;
export type HostingDeploymentRow = typeof gitHostingDeployments.$inferSelect;
export type HostingDomainRow = typeof gitHostingCustomDomains.$inferSelect;
export type HostingEnvVarRow = typeof gitHostingEnvVars.$inferSelect;

export function previewDomainOf(env: Pick<Env, "HOSTING_PREVIEW_DOMAIN">): string {
  return env.HOSTING_PREVIEW_DOMAIN || DEFAULT_HOSTING_PREVIEW_DOMAIN;
}

export function registryHostOf(env: Pick<Env, "HOSTING_REGISTRY_HOST">): string {
  return env.HOSTING_REGISTRY_HOST || DEFAULT_HOSTING_REGISTRY_HOST;
}

export function generateShortDeployId(): string {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, "0");
  return out.slice(0, 8);
}

export async function getHostingProjectByRepo(
  repositoryId: string,
): Promise<HostingProjectRow | null> {
  const [row] = await db
    .select()
    .from(gitHostingProjects)
    .where(eq(gitHostingProjects.repositoryId, repositoryId))
    .limit(1);
  return row ?? null;
}

export async function getHostingProjectById(projectId: string): Promise<HostingProjectRow | null> {
  const [row] = await db
    .select()
    .from(gitHostingProjects)
    .where(eq(gitHostingProjects.id, projectId))
    .limit(1);
  return row ?? null;
}

export async function hasHostingProject(repositoryId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: gitHostingProjects.id })
    .from(gitHostingProjects)
    .where(
      and(eq(gitHostingProjects.repositoryId, repositoryId), eq(gitHostingProjects.enabled, true)),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Determine whether `userId` is a member of `organizationId`.
 * When false (or when a branch originates from a fork / unknown actor), branch
 * previews are treated as external and require explicit maintainer opt-in!
 */
export async function isExternalContributor(params: {
  readonly organizationId: string | null;
  readonly userId: string | null;
  readonly isFork?: boolean;
}): Promise<boolean> {
  if (params.isFork) return true;
  if (!params.organizationId) return false;
  if (!params.userId) return true;
  const [member] = await db
    .select({ id: organizationMembers.id })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, params.organizationId),
        eq(organizationMembers.userId, params.userId),
      ),
    )
    .limit(1);
  return member === undefined;
}

export async function resolveProjectLimits(project: HostingProjectRow): Promise<{
  readonly orgLimits: HostingLimits;
  readonly effectiveLimits: HostingLimits;
}> {
  const orgLimits = project.organizationId
    ? await getOrgHostingLimits(project.organizationId)
    : DEFAULT_HOSTING_LIMITS;
  const effectiveLimits = clampRepoLimitsToOrg(orgLimits, project.limitsOverride);
  return { orgLimits, effectiveLimits };
}

/** Allocate a globally unique slug on `*.ombudpreviews.com` for a repository. */
export async function allocateUniqueSlug(owner: string, repo: string): Promise<string> {
  const base = hostingProjectSlug(owner, repo);
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = attempt === 0 ? base : `${base.slice(0, 31)}-${attempt + 1}`;
    const [existing] = await db
      .select({ id: gitHostingProjects.id })
      .from(gitHostingProjects)
      .where(eq(gitHostingProjects.slugLower, candidate.toLowerCase()))
      .limit(1);
    if (!existing) return candidate;
  }
  return `${base.slice(0, 27)}-${generateShortDeployId()}`;
}

export async function createHostingProject(params: {
  readonly repositoryId: string;
  readonly organizationId: string | null;
  readonly owner: string;
  readonly repo: string;
  readonly framework: string | null;
  readonly runtime: HostingRuntime;
  readonly previewProtection: HostingPreviewProtection;
  readonly previewPasswordHash?: string | null;
  readonly createdByUserId: string | null;
  readonly lastAnalysis?: Record<string, unknown> | null;
}): Promise<HostingProjectRow> {
  const existing = await getHostingProjectByRepo(params.repositoryId);
  if (existing) return existing;

  const orgLimits = params.organizationId
    ? await getOrgHostingLimits(params.organizationId)
    : DEFAULT_HOSTING_LIMITS;
  const slug = await allocateUniqueSlug(params.owner, params.repo);
  const now = new Date();
  const [inserted] = await db
    .insert(gitHostingProjects)
    .values({
      id: newId(),
      repositoryId: params.repositoryId,
      organizationId: params.organizationId,
      slug,
      slugLower: slug.toLowerCase(),
      enabled: true,
      framework: params.framework,
      runtime: params.runtime,
      previewProtection: params.previewProtection ?? orgLimits.defaultPreviewProtection,
      previewPasswordHash: params.previewPasswordHash ?? null,
      skewProtectionEnabled: true,
      skewMaxAgeSeconds: orgLimits.skewProtectionMaxAgeSeconds,
      retainedVersions: orgLimits.maxRetainedVersions,
      neonRegion: orgLimits.neonRegion,
      awsRegion: orgLimits.awsRegion,
      lastAnalysis: params.lastAnalysis ?? null,
      createdByUserId: params.createdByUserId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return inserted!;
}

export async function listProjectDatabases(projectId: string): Promise<HostingDatabaseRow[]> {
  return db
    .select()
    .from(gitHostingDatabases)
    .where(eq(gitHostingDatabases.projectId, projectId))
    .orderBy(desc(gitHostingDatabases.isPrimary), gitHostingDatabases.createdAt);
}

export async function listProjectBranches(projectId: string): Promise<HostingBranchRow[]> {
  return db
    .select()
    .from(gitHostingBranches)
    .where(and(eq(gitHostingBranches.projectId, projectId), isNull(gitHostingBranches.deletedAt)))
    .orderBy(desc(gitHostingBranches.updatedAt));
}

export async function listProjectDeployments(
  projectId: string,
  limit = 30,
): Promise<HostingDeploymentRow[]> {
  return db
    .select()
    .from(gitHostingDeployments)
    .where(eq(gitHostingDeployments.projectId, projectId))
    .orderBy(desc(gitHostingDeployments.createdAt))
    .limit(limit);
}

export async function listProjectDomains(projectId: string): Promise<HostingDomainRow[]> {
  return db
    .select()
    .from(gitHostingCustomDomains)
    .where(eq(gitHostingCustomDomains.projectId, projectId))
    .orderBy(gitHostingCustomDomains.createdAt);
}

export async function listProjectEnvVars(projectId: string): Promise<HostingEnvVarRow[]> {
  return db
    .select()
    .from(gitHostingEnvVars)
    .where(eq(gitHostingEnvVars.projectId, projectId))
    .orderBy(gitHostingEnvVars.key);
}

export async function decryptDatabaseUrl(row: {
  readonly id: string;
  readonly encryptedConnectionUrl: string | null;
  readonly connectionUrlIv: string | null;
}): Promise<string | null> {
  if (!row.encryptedConnectionUrl || !row.connectionUrlIv) return null;
  return decrypt(
    row.encryptedConnectionUrl,
    row.connectionUrlIv,
    buildAad("gitHostingDatabase", row.id, "connectionUrl"),
  );
}

export async function encryptDatabaseUrl(
  id: string,
  connectionUrl: string,
): Promise<{ readonly encrypted: string; readonly iv: string }> {
  const { ciphertext, iv } = await encrypt(
    connectionUrl,
    buildAad("gitHostingDatabase", id, "connectionUrl"),
  );
  return { encrypted: ciphertext, iv };
}

export async function encryptBranchDbUrl(
  id: string,
  connectionUrl: string,
): Promise<{ readonly encrypted: string; readonly iv: string }> {
  const { ciphertext, iv } = await encrypt(
    connectionUrl,
    buildAad("gitHostingBranch", id, "dbUrl"),
  );
  return { encrypted: ciphertext, iv };
}

export async function decryptBranchDbUrl(row: {
  readonly id: string;
  readonly encryptedDbUrl: string | null;
  readonly dbUrlIv: string | null;
}): Promise<string | null> {
  if (!row.encryptedDbUrl || !row.dbUrlIv) return null;
  return decrypt(row.encryptedDbUrl, row.dbUrlIv, buildAad("gitHostingBranch", row.id, "dbUrl"));
}

export async function upsertEnvVar(params: {
  readonly projectId: string;
  readonly environment: "all" | "production" | "preview";
  readonly key: string;
  readonly value: string;
  readonly isSecret: boolean;
}): Promise<HostingEnvVarRow> {
  const id = newId();
  const { ciphertext, iv } = await encrypt(
    params.value,
    buildAad("gitHostingEnvVar", params.projectId, `${params.environment}:${params.key}`),
  );
  const now = new Date();
  const [row] = await db
    .insert(gitHostingEnvVars)
    .values({
      id,
      projectId: params.projectId,
      environment: params.environment,
      key: params.key,
      encryptedValue: ciphertext,
      valueIv: iv,
      isSecret: params.isSecret,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [gitHostingEnvVars.projectId, gitHostingEnvVars.environment, gitHostingEnvVars.key],
      set: {
        encryptedValue: ciphertext,
        valueIv: iv,
        isSecret: params.isSecret,
        updatedAt: now,
      },
    })
    .returning();
  return row!;
}

export async function loadDecryptedEnvVars(
  projectId: string,
  isProduction: boolean,
): Promise<Record<string, string>> {
  const rows = await listProjectEnvVars(projectId);
  const out: Record<string, string> = {};
  const scope = isProduction ? "production" : "preview";
  // Apply "all" first, then environment-specific overrides
  for (const r of rows.filter((x) => x.environment === "all")) {
    out[r.key] = await decrypt(
      r.encryptedValue,
      r.valueIv,
      buildAad("gitHostingEnvVar", projectId, `${r.environment}:${r.key}`),
    );
  }
  for (const r of rows.filter((x) => x.environment === scope)) {
    out[r.key] = await decrypt(
      r.encryptedValue,
      r.valueIv,
      buildAad("gitHostingEnvVar", projectId, `${r.environment}:${r.key}`),
    );
  }
  return out;
}

export async function createDeploymentRecord(params: {
  readonly project: HostingProjectRow;
  readonly branchName: string;
  readonly isProduction: boolean;
  readonly isExternal: boolean;
  readonly commitSha: string;
  readonly runtime: HostingRuntime;
  readonly previewDomain: string;
  readonly triggeredByUserId: string | null;
  readonly status?: HostingDeploymentStatus;
}): Promise<HostingDeploymentRow> {
  const shortId = generateShortDeployId();
  const previewHost = params.isProduction
    ? hostingProductionHostname(params.project.slug, params.previewDomain)
    : hostingBranchHostname(params.project.slug, params.branchName, params.previewDomain);
  const deployHost = hostingDeploymentHostname(params.project.slug, shortId, params.previewDomain);
  const initialStatus: HostingDeploymentStatus =
    params.status ??
    (!params.isProduction && params.isExternal && params.project.externalPreviewsRequireApproval
      ? "awaiting_approval"
      : "queued");

  const [row] = await db
    .insert(gitHostingDeployments)
    .values({
      id: newId(),
      shortId,
      projectId: params.project.id,
      branchName: params.branchName,
      isProduction: params.isProduction,
      isExternal: params.isExternal,
      commitSha: params.commitSha,
      status: initialStatus,
      runtime: params.runtime,
      previewUrl: `https://${previewHost}`,
      deploymentUrl: `https://${deployHost}`,
      triggeredByUserId: params.triggeredByUserId,
    })
    .returning();

  // Upsert branch preview tracking row for non-production branches
  if (!params.isProduction) {
    const branchSlug = hostingBranchSlug(params.branchName);
    const { effectiveLimits } = await resolveProjectLimits(params.project);
    const expiresAt = new Date(Date.now() + effectiveLimits.neonPreviewBranchTtlHours * 3600_000);
    await db
      .insert(gitHostingBranches)
      .values({
        id: newId(),
        projectId: params.project.id,
        branchName: params.branchName,
        previewSlug: branchSlug,
        previewUrl: `https://${previewHost}`,
        isExternal: params.isExternal,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [gitHostingBranches.projectId, gitHostingBranches.branchName],
        set: {
          previewUrl: `https://${previewHost}`,
          isExternal: params.isExternal,
          expiresAt,
          deletedAt: null,
          updatedAt: new Date(),
        },
      });
  }

  return row!;
}

export async function listRepoContainerImages(
  repositoryId: string,
  owner: string,
  repo: string,
  registryHost: string,
) {
  const images = await db
    .select()
    .from(gitContainerImages)
    .where(eq(gitContainerImages.repositoryId, repositoryId))
    .orderBy(desc(gitContainerImages.updatedAt));

  const out = [];
  for (const img of images) {
    const tagRows = await db
      .select({
        tag: gitContainerTags.tag,
        digest: gitContainerTags.digest,
        updatedAt: gitContainerTags.updatedAt,
        sizeBytes: gitContainerManifests.sizeBytes,
        totalLayerBytes: gitContainerManifests.totalLayerBytes,
        platforms: gitContainerManifests.platforms,
      })
      .from(gitContainerTags)
      .innerJoin(gitContainerManifests, eq(gitContainerManifests.id, gitContainerTags.manifestId))
      .where(eq(gitContainerTags.imageId, img.id))
      .orderBy(desc(gitContainerTags.updatedAt));

    out.push({
      id: img.id,
      name: img.name,
      fullReference: `${registryHost}/${owner.toLowerCase()}/${repo.toLowerCase()}/${img.name}`,
      totalBytes: Number(img.totalBytes ?? 0),
      tags: tagRows.map((t) => ({
        tag: t.tag,
        digest: t.digest,
        sizeBytes: Number(t.sizeBytes ?? 0) + Number(t.totalLayerBytes ?? 0),
        platforms: t.platforms ?? [],
        updatedAt: t.updatedAt.toISOString(),
      })),
      updatedAt: img.updatedAt.toISOString(),
    });
  }
  return out;
}

export async function recordEjectionRun(params: {
  readonly projectId: string;
  readonly status: "running" | "completed" | "failed";
  readonly selectionJson: Record<string, unknown>;
  readonly planJson: Record<string, unknown>;
  readonly progressJson: Array<{ step: string; status: string; detail: string; at: string }>;
  readonly startedByUserId: string | null;
  readonly errorMessage?: string | null;
}): Promise<string> {
  const id = newId();
  const now = new Date();
  await db.insert(gitHostingEjections).values({
    id,
    projectId: params.projectId,
    status: params.status,
    selectionJson: params.selectionJson,
    planJson: params.planJson,
    progressJson: params.progressJson,
    startedByUserId: params.startedByUserId,
    errorMessage: params.errorMessage ?? null,
    startedAt: now,
    finishedAt: params.status === "running" ? null : now,
  });
  return id;
}
