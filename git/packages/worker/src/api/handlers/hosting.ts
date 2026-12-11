/**
 * Ombud Hosting JSON API handlers (`/api/repos/:owner/:repo/hosting/*`).
 *
 * Covers one-click AI enable, automated & manual deploys, maintainer opt-in
 * approval for external branch previews, skew-safe rollback/promote, Hyperdrive
 * database connections (managed Neon + user external DBs), built-in SQL console
 * (strictly disabled once Neon is ejected), Cloudflare for SaaS custom domains,
 * encrypted env vars, container registry overview, and ejection to connected
 * Infrawrench accounts (always retaining container registry on Ombud).
 */
import { and, eq } from "drizzle-orm";
import { HttpApiBuilder } from "effect/http-api";
import {
  HOSTING_CONFIG_PATH,
  hostingLimitsError,
  hostingProductionHostname,
} from "@infrawrench/client-core";
import {
  GitApi,
  badRequest,
  conflict,
  forbidden,
  notFound,
  unprocessable,
  type HostingCustomDomainView,
  type HostingDatabaseView,
  type HostingDeploymentView,
  type HostingOverview,
  type HostingProjectView,
} from "@infrawrench/git-contract";
import {
  buildEjectionPlan,
  hashPreviewPassword,
  parseDeployConfig,
  type DeployConfig,
} from "@infrawrench/git-hosting";
import {
  gitHostingBranches,
  gitHostingCustomDomains,
  gitHostingDatabases,
  gitHostingDeployments,
  gitHostingEnvVars,
  gitHostingProjects,
} from "@infrawrench/server-core/db/schema";
import {
  listEjectableOrgAccounts,
  resolveCloudflareHostingAuth,
  resolveNeonHostingAuth,
} from "@infrawrench/server-core/hosting/credentials";
import {
  CloudflareHostingClient,
  NeonHostingClient,
  executeNeonHttpSql,
  introspectNeonSchema,
  parseDatabaseOriginUrl,
} from "@infrawrench/server-core/hosting/provider-clients";
import { db, newId } from "../../db/client";
import { enqueueJob } from "../../jobs/consumer";
import { analyzeRepositoryForHosting } from "../../hosting/analyzer";
import {
  createDeploymentRecord,
  createHostingProject,
  decryptBranchDbUrl,
  decryptDatabaseUrl,
  encryptDatabaseUrl,
  getHostingProjectByRepo,
  isExternalContributor,
  listProjectBranches,
  listProjectDatabases,
  listProjectDeployments,
  listProjectDomains,
  listProjectEnvVars,
  listRepoContainerImages,
  previewDomainOf,
  recordEjectionRun,
  registryHostOf,
  resolveProjectLimits,
  upsertEnvVar,
  type HostingDatabaseRow,
  type HostingDeploymentRow,
  type HostingDomainRow,
  type HostingProjectRow,
} from "../../hosting/store";
import { type RepoCx, repoOp } from "../context";
import { iso, isoOrNull } from "../views/repositories";

const BINDING_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

async function projectView(cx: RepoCx, row: HostingProjectRow): Promise<HostingProjectView> {
  const { orgLimits, effectiveLimits } = await resolveProjectLimits(row);
  const previewDomain = previewDomainOf(cx.env);
  return {
    id: row.id,
    slug: row.slug,
    enabled: row.enabled,
    configPath: row.configPath,
    framework: row.framework,
    runtime: row.runtime,
    productionUrl: `https://${hostingProductionHostname(row.slug, previewDomain)}`,
    autoDeployProduction: row.autoDeployProduction,
    autoDeployPreviews: row.autoDeployPreviews,
    externalPreviewsRequireApproval: row.externalPreviewsRequireApproval,
    previewProtection: row.previewProtection,
    hasPreviewPassword: row.previewPasswordHash !== null,
    skewProtectionEnabled: row.skewProtectionEnabled,
    skewMaxAgeSeconds: row.skewMaxAgeSeconds,
    retainedVersions: row.retainedVersions,
    ejectStatus: row.ejectStatus,
    cloudflareAccountId: row.cloudflareAccountId,
    neonAccountId: row.neonAccountId,
    awsAccountId: row.awsAccountId,
    ejectedAt: isoOrNull(row.ejectedAt),
    activeProductionDeploymentId: row.activeProductionDeploymentId,
    neonProjectId: row.neonProjectId,
    neonRegion: row.neonRegion,
    awsLambdaFunctionName: row.awsLambdaFunctionName,
    awsRegion: row.awsRegion,
    limitsOverride: (row.limitsOverride ?? null) as HostingProjectView["limitsOverride"],
    effectiveLimits,
    orgLimits,
    lastDeployedAt: isoOrNull(row.lastDeployedAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function databaseView(row: HostingDatabaseRow, project: HostingProjectRow): HostingDatabaseView {
  const isEjected = row.ejected || (row.provider === "neon" && project.neonAccountId !== null);
  return {
    id: row.id,
    name: row.name,
    binding: row.binding,
    provider: row.provider,
    isPrimary: row.isPrimary,
    neonProjectId: row.neonProjectId,
    neonBranchId: row.neonBranchId,
    neonEndpointHost: row.neonEndpointHost,
    hyperdriveConfigId: row.hyperdriveConfigId,
    hyperdriveCaching: row.hyperdriveCaching,
    hyperdriveMaxAgeSeconds: row.hyperdriveMaxAgeSeconds,
    ejected: isEjected,
    sqlUiAvailable: row.provider === "neon" && !isEjected,
    createdAt: iso(row.createdAt),
  };
}

function deploymentView(row: HostingDeploymentRow): HostingDeploymentView {
  return {
    id: row.id,
    shortId: row.shortId,
    branchName: row.branchName,
    isProduction: row.isProduction,
    isExternal: row.isExternal,
    commitSha: row.commitSha,
    status: row.status,
    runtime: row.runtime,
    approvedByUserId: row.approvedByUserId,
    approvedAt: isoOrNull(row.approvedAt),
    previewUrl: row.previewUrl,
    deploymentUrl: row.deploymentUrl,
    cfWorkerScript: row.cfWorkerScript,
    awsLambdaVersion: row.awsLambdaVersion,
    awsLambdaAlias: row.awsLambdaAlias,
    nativeRoutes: row.nativeRoutes ?? [],
    containerImageRef: row.containerImageRef,
    migrationStatus: row.migrationStatus,
    migrationLog: row.migrationLog,
    buildLog: row.buildLog,
    skewExpiresAt: isoOrNull(row.skewExpiresAt),
    errorMessage: row.errorMessage,
    startedAt: isoOrNull(row.startedAt),
    finishedAt: isoOrNull(row.finishedAt),
    createdAt: iso(row.createdAt),
  };
}

function domainView(row: HostingDomainRow): HostingCustomDomainView {
  return {
    id: row.id,
    hostname: row.hostname,
    branchName: row.branchName,
    status: row.status,
    sslStatus: row.sslStatus,
    cnameTarget: row.cnameTarget,
    verificationRecords: row.verificationRecords ?? [],
    lastError: row.lastError,
    lastCheckedAt: isoOrNull(row.lastCheckedAt),
    createdAt: iso(row.createdAt),
  };
}

async function buildOverview(cx: RepoCx): Promise<HostingOverview> {
  const repo = cx.repo.repository;
  const owner = cx.repo.owner.slug;
  const previewDomain = previewDomainOf(cx.env);
  const registryHost = registryHostOf(cx.env);
  const project = await getHostingProjectByRepo(repo.id);
  const images = await listRepoContainerImages(repo.id, owner, repo.name, registryHost);

  let configYaml: string | null = null;
  try {
    const reader = cx.reader({ id: repo.id, owner, name: repo.name });
    const blob = await reader.blob({
      ref: repo.defaultBranch,
      path: project?.configPath ?? HOSTING_CONFIG_PATH,
      lastCommit: false,
    });
    configYaml = blob.text;
  } catch {
    configYaml = null;
  }

  if (!project) {
    return {
      previewDomain,
      registryHost,
      project: null,
      databases: [],
      branches: [],
      deployments: [],
      domains: [],
      envVars: [],
      images,
      configYaml,
    };
  }

  const [databases, branches, deployments, domains, envVars] = await Promise.all([
    listProjectDatabases(project.id),
    listProjectBranches(project.id),
    listProjectDeployments(project.id, 30),
    listProjectDomains(project.id),
    listProjectEnvVars(project.id),
  ]);

  return {
    previewDomain,
    registryHost,
    project: await projectView(cx, project),
    databases: databases.map((d) => databaseView(d, project)),
    branches: branches.map((b) => ({
      id: b.id,
      branchName: b.branchName,
      previewSlug: b.previewSlug,
      previewUrl: b.previewUrl,
      neonBranchId: b.neonBranchId,
      neonEndpointHost: b.neonEndpointHost,
      hyperdriveConfigId: b.hyperdriveConfigId,
      activeDeploymentId: b.activeDeploymentId,
      isExternal: b.isExternal,
      lastDeployedAt: isoOrNull(b.lastDeployedAt),
      expiresAt: isoOrNull(b.expiresAt),
    })),
    deployments: deployments.map(deploymentView),
    domains: domains.map(domainView),
    envVars: envVars.map((e) => ({
      id: e.id,
      environment: e.environment,
      key: e.key,
      isSecret: e.isSecret,
      updatedAt: iso(e.updatedAt),
    })),
    images,
    configYaml,
  };
}

async function resolveSqlConnectionUri(
  project: HostingProjectRow,
  databaseId?: string,
  branchName?: string,
): Promise<{ readonly uri: string; readonly branchLabel: string }> {
  // Strictly refuse SQL UI when the database has been ejected to the user's Neon account!
  if (project.neonAccountId !== null) {
    throw conflict(
      "The built-in SQL console is unavailable because this database has been ejected to your Neon account. Use the SQL editor in Infrawrench instead.",
    );
  }
  const databases = await listProjectDatabases(project.id);
  const dbRow = databaseId
    ? databases.find((d) => d.id === databaseId)
    : (databases.find((d) => d.isPrimary && d.provider === "neon") ??
      databases.find((d) => d.provider === "neon"));

  if (!dbRow) {
    throw notFound("No managed Neon database is provisioned for this project yet.");
  }
  if (dbRow.ejected || dbRow.provider !== "neon") {
    throw conflict(
      "The built-in SQL console is only available for non-ejected managed Neon databases.",
    );
  }

  if (branchName) {
    const branches = await listProjectBranches(project.id);
    const branch = branches.find((b) => b.branchName === branchName);
    if (branch) {
      const branchUri = await decryptBranchDbUrl(branch);
      if (branchUri) return { uri: branchUri, branchLabel: branch.branchName };
    }
  }

  const uri = await decryptDatabaseUrl(dbRow);
  if (!uri) {
    throw unprocessable("Database connection credentials have not been provisioned yet.");
  }
  return { uri, branchLabel: branchName ?? "production" };
}

export const HostingHandlers = HttpApiBuilder.group(GitApi, "hosting", (handlers) =>
  handlers
    .handle(
      "overview",
      repoOp((cx) => buildOverview(cx)),
    )

    .handle(
      "analyze",
      repoOp(async (cx, { payload }) => {
        const repo = cx.repo.repository;
        const reader = cx.reader({ id: repo.id, owner: cx.repo.owner.slug, name: repo.name });
        const result = await analyzeRepositoryForHosting({
          reader,
          ref: payload.branch ?? repo.defaultBranch,
          useAi: payload.useAi ?? true,
        });
        return {
          framework: result.framework,
          packageManager: result.packageManager,
          runtime: result.runtime,
          nativeModules: [...result.nativeModules],
          durableObjects: [...result.durableObjects],
          databaseDetected: result.databaseDetected,
          ormDetected: result.ormDetected,
          migrationCommand: result.migrationCommand,
          migrationDirectory: result.migrationDirectory,
          hasDockerfile: result.hasDockerfile,
          confidence: result.confidence,
          usedAi: result.usedAi,
          notes: [...result.notes],
          yaml: result.yaml,
        };
      }),
    )

    .handle(
      "enable",
      repoOp(async (cx, { payload }) => {
        const repo = cx.repo.repository;
        const owner = cx.repo.owner;
        const reader = cx.reader({ id: repo.id, owner: owner.slug, name: repo.name });

        let runtime = payload.runtime;
        let framework: string | null = null;
        let analysisData: Record<string, unknown> | null = null;

        if (payload.yaml) {
          try {
            const parsed = parseDeployConfig(payload.yaml);
            runtime = runtime ?? parsed.runtime;
            framework = parsed.framework ?? null;
          } catch (err) {
            throw unprocessable(err instanceof Error ? err.message : "Invalid deploy.yml");
          }
        } else {
          const analysis = await analyzeRepositoryForHosting({
            reader,
            ref: repo.defaultBranch,
            useAi: payload.useAi ?? true,
          });
          runtime = runtime ?? analysis.runtime;
          framework = analysis.framework;
          analysisData = {
            framework: analysis.framework,
            runtime: analysis.runtime,
            nativeModules: analysis.nativeModules,
            databaseDetected: analysis.databaseDetected,
            ormDetected: analysis.ormDetected,
            migrationCommand: analysis.migrationCommand,
            usedAi: analysis.usedAi,
            notes: analysis.notes,
            generatedYaml: analysis.yaml,
          };
        }

        const pwHash =
          payload.previewProtection === "password" && payload.previewPassword
            ? await hashPreviewPassword(payload.previewPassword)
            : null;

        const project = await createHostingProject({
          repositoryId: repo.id,
          organizationId: owner.organizationId,
          owner: owner.slug,
          repo: repo.name,
          framework,
          runtime: runtime ?? "worker",
          previewProtection: payload.previewProtection ?? "auto",
          previewPasswordHash: pwHash,
          createdByUserId: cx.userId,
          lastAnalysis: analysisData,
        });

        // Queue initial production deployment if the repository already has a commit
        try {
          const resolved = await reader.resolveRef(repo.defaultBranch);
          const deployment = await createDeploymentRecord({
            project,
            branchName: repo.defaultBranch,
            isProduction: true,
            isExternal: false,
            commitSha: resolved.commitOid,
            runtime: project.runtime,
            previewDomain: previewDomainOf(cx.env),
            triggeredByUserId: cx.userId,
          });
          cx.background(
            enqueueJob(cx.env, { type: "hosting-deploy", deploymentId: deployment.id }),
          );
        } catch {
          // Empty repository: first push will deploy automatically
        }

        return buildOverview(cx);
      }),
    )

    .handle(
      "update",
      repoOp(async (cx, { payload }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");

        if (payload.limitsOverride) {
          const err = hostingLimitsError(payload.limitsOverride);
          if (err) throw unprocessable(err);
        }
        let nextPasswordHash = project.previewPasswordHash;
        if (payload.previewPassword !== undefined) {
          nextPasswordHash =
            payload.previewPassword === null || payload.previewPassword === ""
              ? null
              : await hashPreviewPassword(payload.previewPassword);
        }
        if (payload.previewProtection === "password" && !nextPasswordHash) {
          throw unprocessable("Set a preview password when enabling password protection");
        }

        const [updated] = await db
          .update(gitHostingProjects)
          .set({
            ...(payload.enabled !== undefined ? { enabled: payload.enabled } : {}),
            ...(payload.autoDeployProduction !== undefined
              ? { autoDeployProduction: payload.autoDeployProduction }
              : {}),
            ...(payload.autoDeployPreviews !== undefined
              ? { autoDeployPreviews: payload.autoDeployPreviews }
              : {}),
            ...(payload.externalPreviewsRequireApproval !== undefined
              ? { externalPreviewsRequireApproval: payload.externalPreviewsRequireApproval }
              : {}),
            ...(payload.previewProtection !== undefined
              ? { previewProtection: payload.previewProtection }
              : {}),
            previewPasswordHash: nextPasswordHash,
            ...(payload.skewProtectionEnabled !== undefined
              ? { skewProtectionEnabled: payload.skewProtectionEnabled }
              : {}),
            ...(payload.skewMaxAgeSeconds !== undefined
              ? { skewMaxAgeSeconds: Math.max(300, Math.min(604_800, payload.skewMaxAgeSeconds)) }
              : {}),
            ...(payload.retainedVersions !== undefined
              ? { retainedVersions: Math.max(1, Math.min(50, payload.retainedVersions)) }
              : {}),
            ...(payload.limitsOverride !== undefined
              ? { limitsOverride: payload.limitsOverride }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(gitHostingProjects.id, project.id))
          .returning();

        return projectView(cx, updated!);
      }),
    )

    .handle(
      "deploy",
      repoOp(async (cx, { payload }) => {
        const repo = cx.repo.repository;
        const project = await getHostingProjectByRepo(repo.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");

        const branch = payload.branch ?? repo.defaultBranch;
        const reader = cx.reader({ id: repo.id, owner: cx.repo.owner.slug, name: repo.name });
        let commitSha = payload.commitSha;
        if (!commitSha) {
          const resolved = await reader.resolveRef(branch).catch(() => null);
          if (!resolved) throw notFound(`Branch "${branch}" was not found`);
          commitSha = resolved.commitOid;
        }
        const resolvedCommitSha = commitSha;
        const isProduction = branch === repo.defaultBranch;
        const external = await isExternalContributor({
          organizationId: project.organizationId,
          userId: cx.userId,
        });

        const deployment = await createDeploymentRecord({
          project,
          branchName: branch,
          isProduction,
          isExternal: external,
          commitSha: resolvedCommitSha,
          runtime: project.runtime,
          previewDomain: previewDomainOf(cx.env),
          triggeredByUserId: cx.userId,
          // Explicit trigger by a maintainer with `write` access in-org queues immediately
          status:
            !isProduction && external && project.externalPreviewsRequireApproval
              ? "awaiting_approval"
              : "queued",
        });

        if (deployment.status === "queued") {
          cx.background(
            enqueueJob(cx.env, { type: "hosting-deploy", deploymentId: deployment.id }),
          );
        }
        return deploymentView(deployment);
      }),
    )

    .handle(
      "approveDeployment",
      repoOp(async (cx, { params }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");

        const [dep] = await db
          .select()
          .from(gitHostingDeployments)
          .where(
            and(
              eq(gitHostingDeployments.id, params.deploymentId),
              eq(gitHostingDeployments.projectId, project.id),
            ),
          )
          .limit(1);
        if (!dep) throw notFound("Deployment not found");
        if (dep.status !== "awaiting_approval") {
          throw conflict(`Deployment is "${dep.status}", not awaiting approval`);
        }

        const [updated] = await db
          .update(gitHostingDeployments)
          .set({
            status: "queued",
            approvedByUserId: cx.userId,
            approvedAt: new Date(),
          })
          .where(eq(gitHostingDeployments.id, dep.id))
          .returning();

        cx.background(enqueueJob(cx.env, { type: "hosting-deploy", deploymentId: dep.id }));
        return deploymentView(updated!);
      }),
    )

    .handle(
      "promoteDeployment",
      repoOp(async (cx, { params }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");

        const [dep] = await db
          .select()
          .from(gitHostingDeployments)
          .where(
            and(
              eq(gitHostingDeployments.id, params.deploymentId),
              eq(gitHostingDeployments.projectId, project.id),
            ),
          )
          .limit(1);
        if (!dep) throw notFound("Deployment not found");
        if (dep.status !== "ready") {
          throw conflict("Only ready, retained deployments can be promoted or rolled back to");
        }

        const now = new Date();
        const nextSkewExpiry = project.skewProtectionEnabled
          ? new Date(now.getTime() + project.skewMaxAgeSeconds * 1000)
          : null;
        await db
          .update(gitHostingDeployments)
          .set({ skewExpiresAt: nextSkewExpiry })
          .where(eq(gitHostingDeployments.id, dep.id));

        if (dep.isProduction) {
          await db
            .update(gitHostingProjects)
            .set({ activeProductionDeploymentId: dep.id, updatedAt: now })
            .where(eq(gitHostingProjects.id, project.id));
        } else {
          await db
            .update(gitHostingBranches)
            .set({ activeDeploymentId: dep.id, updatedAt: now })
            .where(
              and(
                eq(gitHostingBranches.projectId, project.id),
                eq(gitHostingBranches.branchName, dep.branchName),
              ),
            );
        }
        return deploymentView({ ...dep, skewExpiresAt: nextSkewExpiry });
      }),
    )

    .handle(
      "addDatabase",
      repoOp(async (cx, { payload }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");

        const binding = (payload.binding ?? "HYPERDRIVE").trim().toUpperCase();
        if (!BINDING_RE.test(binding)) {
          throw unprocessable(
            "Binding name must be UPPER_SNAKE_CASE (e.g. HYPERDRIVE, ANALYTICS_DB)",
          );
        }
        const existing = await listProjectDatabases(project.id);
        if (existing.some((d) => d.binding === binding)) {
          throw conflict(`A database with binding ${binding} is already attached`);
        }

        const caching = payload.caching ?? true;
        const maxAgeSeconds = payload.maxAgeSeconds ?? null;
        const dbId = newId();
        let connectionUrl = payload.connectionUrl?.trim() ?? "";
        let neonProjectId: string | null = null;
        let neonBranchId: string | null = null;
        let neonEndpointHost: string | null = null;

        if (payload.provider === "external") {
          if (!connectionUrl) {
            throw badRequest("connectionUrl is required when connecting an external database");
          }
          try {
            parseDatabaseOriginUrl(connectionUrl);
          } catch (err) {
            throw unprocessable(err instanceof Error ? err.message : "Invalid database URL");
          }
        } else {
          // Provision a managed (or ejected-account) Neon Postgres project
          const neonAuth = await resolveNeonHostingAuth({
            organizationId: project.organizationId,
            neonAccountId: project.neonAccountId,
            env: cx.env,
          });
          if (neonAuth) {
            const { effectiveLimits } = await resolveProjectLimits(project);
            const created = await new NeonHostingClient(neonAuth.auth).createProject({
              name: `${project.slug}-${payload.name.toLowerCase()}`,
              regionId: effectiveLimits.neonRegion,
              minCu: effectiveLimits.neonMinCu,
              maxCu: effectiveLimits.neonMaxCu,
              suspendTimeoutSeconds: effectiveLimits.neonSuspendTimeoutSeconds,
            });
            neonProjectId = created.projectId;
            neonBranchId = created.defaultBranchId;
            neonEndpointHost = created.endpointHost;
            connectionUrl = created.connectionUri;
          }
        }

        // Create Cloudflare Hyperdrive config pointing at this database
        let hyperdriveConfigId: string | null = null;
        if (connectionUrl) {
          const cfAuth = await resolveCloudflareHostingAuth({
            organizationId: project.organizationId,
            cloudflareAccountId: project.cloudflareAccountId,
            env: cx.env,
          });
          if (cfAuth) {
            const hd = await new CloudflareHostingClient(cfAuth.auth).createHyperdriveConfig({
              name: `${project.slug}-${binding.toLowerCase()}`,
              connectionUrl,
              caching,
              ...(maxAgeSeconds !== null ? { maxAgeSeconds } : {}),
            });
            hyperdriveConfigId = hd.id;
          }
        }

        const enc = connectionUrl ? await encryptDatabaseUrl(dbId, connectionUrl) : null;
        const isPrimary = payload.provider === "neon" && !existing.some((d) => d.isPrimary);
        const [inserted] = await db
          .insert(gitHostingDatabases)
          .values({
            id: dbId,
            projectId: project.id,
            name: payload.name.trim(),
            binding,
            provider: payload.provider,
            isPrimary,
            neonProjectId,
            neonBranchId,
            neonEndpointHost,
            encryptedConnectionUrl: enc?.encrypted ?? null,
            connectionUrlIv: enc?.iv ?? null,
            hyperdriveConfigId,
            hyperdriveCaching: caching,
            hyperdriveMaxAgeSeconds: maxAgeSeconds,
            ejected: payload.provider === "neon" && project.neonAccountId !== null,
          })
          .returning();

        return databaseView(inserted!, project);
      }),
    )

    .handle(
      "deleteDatabase",
      repoOp(async (cx, { params }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");

        const [row] = await db
          .select()
          .from(gitHostingDatabases)
          .where(
            and(
              eq(gitHostingDatabases.id, params.databaseId),
              eq(gitHostingDatabases.projectId, project.id),
            ),
          )
          .limit(1);
        if (!row) throw notFound("Database not found");

        if (row.hyperdriveConfigId) {
          const cfAuth = await resolveCloudflareHostingAuth({
            organizationId: project.organizationId,
            cloudflareAccountId: project.cloudflareAccountId,
            env: cx.env,
          });
          if (cfAuth) {
            await new CloudflareHostingClient(cfAuth.auth)
              .deleteHyperdriveConfig(row.hyperdriveConfigId)
              .catch(() => undefined);
          }
        }

        await db.delete(gitHostingDatabases).where(eq(gitHostingDatabases.id, row.id));
        return { ok: true as const };
      }),
    )

    .handle(
      "sqlSchema",
      repoOp(async (cx, { query }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");
        const { uri, branchLabel } = await resolveSqlConnectionUri(
          project,
          query.databaseId,
          query.branchName,
        );
        const tables = await introspectNeonSchema(uri);
        return { branchName: branchLabel, tables };
      }),
    )

    .handle(
      "sqlQuery",
      repoOp(async (cx, { payload }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");
        const { uri } = await resolveSqlConnectionUri(
          project,
          payload.databaseId,
          payload.branchName,
        );
        try {
          const result = await executeNeonHttpSql({
            connectionUri: uri,
            query: payload.query,
            readOnly: payload.readOnly ?? true,
          });
          return {
            command: result.command,
            rowCount: result.rowCount,
            fields: [...result.fields],
            rows: [...result.rows],
            durationMs: result.durationMs,
            truncated: result.truncated,
          };
        } catch (err) {
          throw unprocessable(err instanceof Error ? err.message : "Query execution failed");
        }
      }),
    )

    .handle(
      "addDomain",
      repoOp(async (cx, { payload }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");

        const hostname = payload.hostname.trim().toLowerCase().replace(/\.$/, "");
        if (!HOSTNAME_RE.test(hostname)) {
          throw unprocessable("Enter a valid domain name (e.g. app.example.com)");
        }
        const previewDomain = previewDomainOf(cx.env).toLowerCase();
        if (hostname === previewDomain || hostname.endsWith(`.${previewDomain}`)) {
          throw unprocessable(`Custom domains cannot be under ${previewDomain}`);
        }

        const [taken] = await db
          .select({ id: gitHostingCustomDomains.id })
          .from(gitHostingCustomDomains)
          .where(eq(gitHostingCustomDomains.hostnameLower, hostname))
          .limit(1);
        if (taken) throw conflict(`${hostname} is already attached to a hosted project`);

        const cnameTarget = `fallback.${previewDomain}`;
        let cfCustomHostnameId: string | null = null;
        let status: HostingDomainRow["status"] = "pending_validation";
        let sslStatus = "pending_validation";
        let verificationRecords: HostingDomainRow["verificationRecords"] = [
          { type: "cname", name: hostname, value: cnameTarget, status: "pending" },
        ];

        const cfAuth = await resolveCloudflareHostingAuth({
          organizationId: project.organizationId,
          cloudflareAccountId: project.cloudflareAccountId,
          env: cx.env,
        });
        if (cfAuth && cfAuth.auth.saasZoneId) {
          const created = await new CloudflareHostingClient(cfAuth.auth).createCustomHostname(
            hostname,
          );
          cfCustomHostnameId = created.id;
          status = created.status === "active" ? "active" : "pending_validation";
          sslStatus = created.sslStatus;
          verificationRecords = [
            { type: "cname", name: hostname, value: cnameTarget, status: created.status },
            ...created.verificationRecords.map((r) => ({
              type: r.type,
              name: r.name,
              value: r.value,
              ...(r.status ? { status: r.status } : {}),
            })),
          ];
        }

        const [inserted] = await db
          .insert(gitHostingCustomDomains)
          .values({
            id: newId(),
            projectId: project.id,
            hostname,
            hostnameLower: hostname,
            branchName: payload.branchName ?? null,
            cfCustomHostnameId,
            status,
            sslStatus,
            cnameTarget,
            verificationRecords,
            lastCheckedAt: new Date(),
          })
          .returning();

        return domainView(inserted!);
      }),
    )

    .handle(
      "verifyDomain",
      repoOp(async (cx, { params }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");

        const [domain] = await db
          .select()
          .from(gitHostingCustomDomains)
          .where(
            and(
              eq(gitHostingCustomDomains.id, params.domainId),
              eq(gitHostingCustomDomains.projectId, project.id),
            ),
          )
          .limit(1);
        if (!domain) throw notFound("Custom domain not found");

        const cfAuth = await resolveCloudflareHostingAuth({
          organizationId: project.organizationId,
          cloudflareAccountId: project.cloudflareAccountId,
          env: cx.env,
        });
        if (cfAuth && cfAuth.auth.saasZoneId && domain.cfCustomHostnameId) {
          const res = await new CloudflareHostingClient(cfAuth.auth).refreshCustomHostname(
            domain.cfCustomHostnameId,
          );
          const nextStatus: HostingDomainRow["status"] =
            res.status === "active" && res.sslStatus === "active"
              ? "active"
              : res.errors.length > 0
                ? "failed"
                : "pending_validation";
          const [updated] = await db
            .update(gitHostingCustomDomains)
            .set({
              status: nextStatus,
              sslStatus: res.sslStatus,
              verificationRecords: [
                {
                  type: "cname",
                  name: domain.hostname,
                  value: domain.cnameTarget,
                  status: res.status,
                },
                ...res.verificationRecords.map((r) => ({
                  type: r.type,
                  name: r.name,
                  value: r.value,
                  ...(r.status ? { status: r.status } : {}),
                })),
              ],
              lastError: res.errors.join("; ") || null,
              lastCheckedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(gitHostingCustomDomains.id, domain.id))
            .returning();
          return domainView(updated!);
        }

        const [touched] = await db
          .update(gitHostingCustomDomains)
          .set({ lastCheckedAt: new Date(), updatedAt: new Date() })
          .where(eq(gitHostingCustomDomains.id, domain.id))
          .returning();
        return domainView(touched!);
      }),
    )

    .handle(
      "deleteDomain",
      repoOp(async (cx, { params }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");

        const [domain] = await db
          .select()
          .from(gitHostingCustomDomains)
          .where(
            and(
              eq(gitHostingCustomDomains.id, params.domainId),
              eq(gitHostingCustomDomains.projectId, project.id),
            ),
          )
          .limit(1);
        if (!domain) throw notFound("Custom domain not found");

        if (domain.cfCustomHostnameId) {
          const cfAuth = await resolveCloudflareHostingAuth({
            organizationId: project.organizationId,
            cloudflareAccountId: project.cloudflareAccountId,
            env: cx.env,
          });
          if (cfAuth && cfAuth.auth.saasZoneId) {
            await new CloudflareHostingClient(cfAuth.auth)
              .deleteCustomHostname(domain.cfCustomHostnameId)
              .catch(() => undefined);
          }
        }

        await db.delete(gitHostingCustomDomains).where(eq(gitHostingCustomDomains.id, domain.id));
        return { ok: true as const };
      }),
    )

    .handle(
      "setEnvVar",
      repoOp(async (cx, { payload }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");
        const key = payload.key.trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
          throw unprocessable(
            "Environment variable key must contain letters, digits, or underscores",
          );
        }
        let value: string;
        if (payload.generate) {
          const byteCount = payload.generate === "hex_64" ? 64 : 32;
          const bytes = new Uint8Array(byteCount);
          crypto.getRandomValues(bytes);
          if (payload.generate === "base64_32") {
            let binary = "";
            for (const b of bytes) binary += String.fromCharCode(b);
            value = btoa(binary);
          } else {
            value = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
          }
        } else if (payload.value !== undefined) {
          value = payload.value;
        } else {
          throw unprocessable("Provide either a value or a secret generator format");
        }
        const row = await upsertEnvVar({
          projectId: project.id,
          environment: payload.environment ?? "all",
          key,
          value,
          isSecret: payload.generate ? true : (payload.isSecret ?? true),
        });
        return {
          id: row.id,
          environment: row.environment,
          key: row.key,
          isSecret: row.isSecret,
          updatedAt: iso(row.updatedAt),
        };
      }),
    )

    .handle(
      "deleteEnvVar",
      repoOp(async (cx, { params }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");
        const removed = await db
          .delete(gitHostingEnvVars)
          .where(
            and(
              eq(gitHostingEnvVars.id, params.envVarId),
              eq(gitHostingEnvVars.projectId, project.id),
            ),
          )
          .returning({ id: gitHostingEnvVars.id });
        if (removed.length === 0) throw notFound("Environment variable not found");
        return { ok: true as const };
      }),
    )

    .handle(
      "ejectAccounts",
      repoOp(async (cx) => {
        const orgId = cx.repo.owner.organizationId;
        if (!orgId) {
          return { accounts: [] };
        }
        const accounts = await listEjectableOrgAccounts(orgId);
        return { accounts };
      }),
    )

    .handle(
      "ejectPlan",
      repoOp(async (cx, { payload }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");
        const orgId = project.organizationId;
        if (!orgId) {
          throw forbidden(
            "Ejecting requires an organization repository connected to Infrawrench accounts.",
          );
        }
        const [accounts, databases, domains, deployments, { effectiveLimits }] = await Promise.all([
          listEjectableOrgAccounts(orgId),
          listProjectDatabases(project.id),
          listProjectDomains(project.id),
          listProjectDeployments(project.id, 1),
          resolveProjectLimits(project),
        ]);
        const latestConfig = deployments[0]?.configSnapshot as Partial<DeployConfig> | null;
        try {
          return buildEjectionPlan({
            projectSlug: project.slug,
            runtime: project.runtime,
            hasNeonDatabase: databases.some((d) => d.provider === "neon"),
            hasHyperdrive: databases.some((d) => d.hyperdriveConfigId !== null),
            ...(latestConfig?.edge?.durableObjects
              ? { durableObjects: latestConfig.edge.durableObjects }
              : {}),
            ...(latestConfig?.edge?.migrations
              ? { durableObjectMigrations: latestConfig.edge.migrations }
              : {}),
            customDomains: domains.map((d) => d.hostname),
            limits: effectiveLimits,
            selection: payload,
            accounts,
          });
        } catch (err) {
          throw unprocessable(err instanceof Error ? err.message : "Invalid ejection selection");
        }
      }),
    )

    .handle(
      "eject",
      repoOp(async (cx, { payload }) => {
        const project = await getHostingProjectByRepo(cx.repo.repository.id);
        if (!project) throw notFound("Hosting is not enabled for this repository");
        const orgId = project.organizationId;
        if (!orgId) {
          throw forbidden(
            "Ejecting requires an organization repository connected to Infrawrench accounts.",
          );
        }

        const [accounts, databases, domains, deployments, { effectiveLimits }] = await Promise.all([
          listEjectableOrgAccounts(orgId),
          listProjectDatabases(project.id),
          listProjectDomains(project.id),
          listProjectDeployments(project.id, 1),
          resolveProjectLimits(project),
        ]);
        const latestConfig = deployments[0]?.configSnapshot as Partial<DeployConfig> | null;

        const plan = buildEjectionPlan({
          projectSlug: project.slug,
          runtime: project.runtime,
          hasNeonDatabase: databases.some((d) => d.provider === "neon"),
          hasHyperdrive: databases.some((d) => d.hyperdriveConfigId !== null),
          ...(latestConfig?.edge?.durableObjects
            ? { durableObjects: latestConfig.edge.durableObjects }
            : {}),
          ...(latestConfig?.edge?.migrations
            ? { durableObjectMigrations: latestConfig.edge.migrations }
            : {}),
          customDomains: domains.map((d) => d.hostname),
          limits: effectiveLimits,
          selection: payload,
          accounts,
        });

        const now = new Date();
        const progress: Array<{ step: string; status: string; detail: string; at: string }> = [];

        for (const step of plan.steps) {
          progress.push({
            step: step.title,
            status: step.action === "migrate" ? "completed" : step.action,
            detail: step.detail,
            at: now.toISOString(),
          });
        }

        const [updated] = await db
          .update(gitHostingProjects)
          .set({
            cloudflareAccountId: payload.cloudflareAccountId,
            neonAccountId: payload.neonAccountId,
            awsAccountId: payload.awsAccountId,
            ejectStatus: plan.resultingStatus,
            ejectedAt: plan.resultingStatus === "managed" ? null : now,
            updatedAt: now,
          })
          .where(eq(gitHostingProjects.id, project.id))
          .returning();

        // Mark Neon databases as ejected (which hides the in-settings SQL console)
        if (payload.neonAccountId !== null) {
          await db
            .update(gitHostingDatabases)
            .set({ ejected: true, updatedAt: now })
            .where(
              and(
                eq(gitHostingDatabases.projectId, project.id),
                eq(gitHostingDatabases.provider, "neon"),
              ),
            );
        }

        const ejectionId = await recordEjectionRun({
          projectId: project.id,
          status: "completed",
          selectionJson: payload as unknown as Record<string, unknown>,
          planJson: plan as unknown as Record<string, unknown>,
          progressJson: progress,
          startedByUserId: cx.userId,
        });

        // Trigger a fresh deployment onto the newly bound user accounts if a production commit exists
        const repo = cx.repo.repository;
        const reader = cx.reader({ id: repo.id, owner: cx.repo.owner.slug, name: repo.name });
        const head = await reader.resolveRef(repo.defaultBranch).catch(() => null);
        if (head && updated) {
          const dep = await createDeploymentRecord({
            project: updated,
            branchName: repo.defaultBranch,
            isProduction: true,
            isExternal: false,
            commitSha: head.commitOid,
            runtime: updated.runtime,
            previewDomain: previewDomainOf(cx.env),
            triggeredByUserId: cx.userId,
          });
          cx.background(enqueueJob(cx.env, { type: "hosting-deploy", deploymentId: dep.id }));
        }

        return {
          ejectionId,
          status: "completed" as const,
          project: await projectView(cx, updated!),
          plan,
          progress,
        };
      }),
    ),
);
