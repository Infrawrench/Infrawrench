/**
 * Queue jobs for automated Ombud hosting deployments and preview teardown:
 * - `runHostingDeployJob`: provisions Neon project/branch + Hyperdrive config,
 *   runs pre-deploy database migrations, deploys immutable skew-protected
 *   Cloudflare Worker scripts and AWS Lambda SnapStart aliases, prunes expired
 *   skew versions, and publishes `Ombud Hosting / Production|Preview` commit
 *   statuses.
 * - `runHostingCleanupJob`: tears down Neon preview branches, Hyperdrive
 *   configs, and preview Worker/Lambda aliases when a git branch is merged or
 *   deleted.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { HOSTING_CONFIG_PATH } from "@infrawrench/client-core";
import {
  DEFAULT_SKEW_PROTECTION,
  lambdaAliasForDeployment,
  parseDeployConfig,
  partitionSkewVersions,
  workerScriptForDeployment,
  workerScriptForStatefulEnvironment,
  type DeployConfig,
} from "@infrawrench/git-hosting";
import {
  gitCommitStatuses,
  gitHostingBranches,
  gitHostingDatabases,
  gitHostingDeployments,
  gitHostingProjects,
  gitNamespaces,
  gitRepositories,
} from "@infrawrench/server-core/db/schema";
import {
  resolveAwsHostingAuth,
  resolveCloudflareHostingAuth,
  resolveNeonHostingAuth,
} from "@infrawrench/server-core/hosting/credentials";
import {
  AwsLambdaSnapStartClient,
  CloudflareHostingClient,
  NeonHostingClient,
} from "@infrawrench/server-core/hosting/provider-clients";
import { db, newId } from "../db/client";
import type { Env } from "../env";
import type { JobOutcome } from "../jobs/consumer";
import { repoReaderFor } from "../repo/select";
import { analyzeRepositoryForHosting } from "./analyzer";
import {
  buildHostingDeploymentInContainer,
  resolveDeploymentDurableObjects,
  wrapArtifactWithNativeRoutes,
} from "./build";
import {
  decryptBranchDbUrl,
  decryptDatabaseUrl,
  encryptBranchDbUrl,
  encryptDatabaseUrl,
  listProjectDatabases,
  loadDecryptedEnvVars,
  registryHostOf,
  resolveProjectLimits,
} from "./store";

function hostingStatusContext(isProduction: boolean): string {
  return isProduction ? "Ombud Hosting / Production" : "Ombud Hosting / Preview";
}

export async function runHostingDeployJob(env: Env, deploymentId: string): Promise<JobOutcome> {
  const [dep] = await db
    .select()
    .from(gitHostingDeployments)
    .where(eq(gitHostingDeployments.id, deploymentId))
    .limit(1);
  if (!dep) return {};
  // External branch previews pause until a maintainer explicitly approves that exact commit!
  if (dep.status === "awaiting_approval") return {};
  if (dep.status === "ready" || dep.status === "failed" || dep.status === "pruned") return {};

  const [projRow] = await db
    .select({
      project: gitHostingProjects,
      repo: gitRepositories,
      ownerSlug: gitNamespaces.slug,
    })
    .from(gitHostingProjects)
    .innerJoin(gitRepositories, eq(gitRepositories.id, gitHostingProjects.repositoryId))
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
    .where(eq(gitHostingProjects.id, dep.projectId))
    .limit(1);
  if (!projRow) return {};

  const { project, repo, ownerSlug } = projRow;
  const logs: string[] = [];
  const startedAt = new Date();
  const statusContext = hostingStatusContext(dep.isProduction);

  const publishStatus = async (
    state: "pending" | "success" | "failure",
    description: string,
    targetUrl?: string,
  ) => {
    const now = new Date();
    await db
      .insert(gitCommitStatuses)
      .values({
        id: newId(),
        repositoryId: repo.id,
        sha: dep.commitSha,
        context: statusContext,
        state,
        description,
        targetUrl: targetUrl ?? dep.previewUrl,
        creatorUserId: dep.triggeredByUserId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [gitCommitStatuses.repositoryId, gitCommitStatuses.sha, gitCommitStatuses.context],
        set: {
          state,
          description,
          targetUrl: targetUrl ?? dep.previewUrl,
          updatedAt: now,
        },
      })
      .catch(() => undefined);
  };

  await db
    .update(gitHostingDeployments)
    .set({ status: "analyzing", startedAt })
    .where(eq(gitHostingDeployments.id, dep.id));
  await publishStatus("pending", `Deploying ${dep.branchName} (${dep.shortId})...`);

  try {
    const { effectiveLimits } = await resolveProjectLimits(project);
    const reader = repoReaderFor(env, { id: repo.id, owner: ownerSlug, name: repo.name });

    // 1. Load `.infrawrench/deploy.yml` at commitSha, or fall back to static/AI analyzer
    let config: DeployConfig;
    try {
      const configBlob = await reader.blob({
        ref: dep.commitSha,
        path: project.configPath || HOSTING_CONFIG_PATH,
        lastCommit: false,
      });
      if (configBlob.text) {
        config = parseDeployConfig(configBlob.text);
        logs.push(`Loaded ${project.configPath} at ${dep.commitSha.slice(0, 7)}.`);
      } else {
        const analysis = await analyzeRepositoryForHosting({
          reader,
          ref: dep.commitSha,
          useAi: false,
        });
        config = analysis.config;
        logs.push(
          `No ${project.configPath} found; inferred ${config.runtime} (${analysis.framework}).`,
        );
      }
    } catch {
      const analysis = await analyzeRepositoryForHosting({
        reader,
        ref: dep.commitSha,
        useAi: false,
      });
      config = analysis.config;
      logs.push(`Analyzed repository -> ${config.runtime} (${analysis.framework}).`);
    }

    await db
      .update(gitHostingDeployments)
      .set({
        status: "building",
        runtime: config.runtime,
        nativeRoutes: [...(config.lambda?.nativeRoutes ?? [])],
        configSnapshot: config as unknown as Record<string, unknown>,
      })
      .where(eq(gitHostingDeployments.id, dep.id));

    // 2. Provision Neon database (project or preview branch) & Cloudflare Hyperdrive configs
    const cfAuth = await resolveCloudflareHostingAuth({
      organizationId: project.organizationId,
      cloudflareAccountId: project.cloudflareAccountId,
      env,
    });
    const neonAuth = await resolveNeonHostingAuth({
      organizationId: project.organizationId,
      neonAccountId: project.neonAccountId,
      env,
    });
    const cfClient = cfAuth ? new CloudflareHostingClient(cfAuth.auth) : null;
    const neonClient = neonAuth ? new NeonHostingClient(neonAuth.auth) : null;

    const hyperdriveBindings: Array<{ name: string; id: string }> = [];
    const envVars = await loadDecryptedEnvVars(project.id, dep.isProduction);
    envVars["OMBUD_DEPLOYMENT_ID"] = dep.shortId;
    envVars["OMBUD_BRANCH"] = dep.branchName;
    envVars["OMBUD_ENVIRONMENT"] = dep.isProduction ? "production" : "preview";

    const databases = await listProjectDatabases(project.id);
    let primaryDb = databases.find((d) => d.isPrimary) ?? null;

    // Auto-provision primary Neon project if deploy.yml requests Neon and none exists yet
    if (config.database?.provider === "neon" && !primaryDb && neonClient) {
      logs.push(
        `Provisioning Neon Postgres (${effectiveLimits.neonMinCu}-${effectiveLimits.neonMaxCu} CU, ${effectiveLimits.neonRegion})...`,
      );
      const created = await neonClient.createProject({
        name: project.slug,
        regionId: config.database.region ?? effectiveLimits.neonRegion,
        pgVersion: config.database.pgVersion ?? 17,
        minCu: effectiveLimits.neonMinCu,
        maxCu: effectiveLimits.neonMaxCu,
        suspendTimeoutSeconds: effectiveLimits.neonSuspendTimeoutSeconds,
      });
      const dbId = newId();
      const enc = await encryptDatabaseUrl(dbId, created.connectionUri);
      let hdId: string | null = null;
      if (config.database.hyperdrive.enabled && cfClient) {
        const hd = await cfClient.createHyperdriveConfig({
          name: `${project.slug}-primary`,
          connectionUrl: created.connectionUri,
          caching: config.database.hyperdrive.caching,
          ...(config.database.hyperdrive.maxAgeSeconds !== undefined
            ? { maxAgeSeconds: config.database.hyperdrive.maxAgeSeconds }
            : {}),
        });
        hdId = hd.id;
        logs.push(
          `Created Cloudflare Hyperdrive config ${hd.id} (${config.database.hyperdrive.binding}).`,
        );
      }
      const [inserted] = await db
        .insert(gitHostingDatabases)
        .values({
          id: dbId,
          projectId: project.id,
          name: "primary",
          binding: config.database.hyperdrive.binding,
          provider: "neon",
          isPrimary: true,
          neonProjectId: created.projectId,
          neonBranchId: created.defaultBranchId,
          neonEndpointHost: created.endpointHost,
          encryptedConnectionUrl: enc.encrypted,
          connectionUrlIv: enc.iv,
          hyperdriveConfigId: hdId,
          hyperdriveCaching: config.database.hyperdrive.caching,
          hyperdriveMaxAgeSeconds: config.database.hyperdrive.maxAgeSeconds ?? null,
          ejected: project.neonAccountId !== null,
        })
        .returning();
      primaryDb = inserted!;
      await db
        .update(gitHostingProjects)
        .set({
          neonProjectId: created.projectId,
          neonRegion: created.regionId,
          neonDefaultBranchId: created.defaultBranchId,
          updatedAt: new Date(),
        })
        .where(eq(gitHostingProjects.id, project.id));
    }

    // Create/reuse Neon preview branch + Hyperdrive for branch previews
    if (
      !dep.isProduction &&
      primaryDb?.neonProjectId &&
      config.previews.branchDatabase &&
      neonClient
    ) {
      const [branchRow] = await db
        .select()
        .from(gitHostingBranches)
        .where(
          and(
            eq(gitHostingBranches.projectId, project.id),
            eq(gitHostingBranches.branchName, dep.branchName),
          ),
        )
        .limit(1);

      if (branchRow && !branchRow.neonBranchId) {
        const activeBranches = await db
          .select({ id: gitHostingBranches.id })
          .from(gitHostingBranches)
          .where(
            and(eq(gitHostingBranches.projectId, project.id), isNull(gitHostingBranches.deletedAt)),
          );
        if (activeBranches.length > effectiveLimits.neonMaxPreviewBranches) {
          throw new Error(
            `Active preview branches exceed limit (${effectiveLimits.neonMaxPreviewBranches}). Increase Neon preview branch limit in Settings > Hosting.`,
          );
        }
        const neonBranch = await neonClient.createBranch({
          projectId: primaryDb.neonProjectId,
          name: `preview-${branchRow.previewSlug}`,
          ...(primaryDb.neonBranchId ? { parentBranchId: primaryDb.neonBranchId } : {}),
          minCu: effectiveLimits.neonMinCu,
          maxCu: effectiveLimits.neonMaxCu,
          suspendTimeoutSeconds: effectiveLimits.neonSuspendTimeoutSeconds,
        });
        const enc = await encryptBranchDbUrl(branchRow.id, neonBranch.connectionUri);
        let branchHdId: string | null = null;
        if (cfClient) {
          const hd = await cfClient.createHyperdriveConfig({
            name: `${project.slug}-${branchRow.previewSlug}`,
            connectionUrl: neonBranch.connectionUri,
            caching: primaryDb.hyperdriveCaching,
          });
          branchHdId = hd.id;
        }
        await db
          .update(gitHostingBranches)
          .set({
            neonBranchId: neonBranch.branchId,
            neonEndpointHost: neonBranch.endpointHost,
            encryptedDbUrl: enc.encrypted,
            dbUrlIv: enc.iv,
            hyperdriveConfigId: branchHdId,
            updatedAt: new Date(),
          })
          .where(eq(gitHostingBranches.id, branchRow.id));
        if (branchHdId) hyperdriveBindings.push({ name: primaryDb.binding, id: branchHdId });
        envVars["DATABASE_URL"] = neonBranch.connectionUri;
        logs.push(`Provisioned Neon preview branch ${neonBranch.branchId} + Hyperdrive.`);
      } else if (branchRow?.hyperdriveConfigId) {
        hyperdriveBindings.push({ name: primaryDb.binding, id: branchRow.hyperdriveConfigId });
        if (!envVars["DATABASE_URL"]) {
          const branchUri = await decryptBranchDbUrl(branchRow);
          if (branchUri) envVars["DATABASE_URL"] = branchUri;
        }
      }
    }

    // Bind all project Hyperdrive configs (primary for prod + any user-connected external DBs)
    for (const d of databases) {
      if (d.hyperdriveConfigId && !hyperdriveBindings.some((b) => b.name === d.binding)) {
        hyperdriveBindings.push({ name: d.binding, id: d.hyperdriveConfigId });
      }
      if (dep.isProduction && d.isPrimary && !envVars["DATABASE_URL"]) {
        const uri = await decryptDatabaseUrl(d);
        if (uri) envVars["DATABASE_URL"] = uri;
      }
    }

    // 3. Build repository in ephemeral container, run pre-deploy migrations, and pack real artifacts
    const migrationCmd = config.database?.migrations?.command;
    const runMigrations =
      Boolean(migrationCmd) &&
      (dep.isProduction || config.database?.migrations?.runOnPreview !== false);
    let migrationStatus: "none" | "succeeded" = "none";
    let migrationLog: string | null = null;

    let workerScript = workerScriptForDeployment(project.slug, dep.shortId);
    const nativeRoutes = config.lambda?.nativeRoutes ?? [];
    let cfVersionId: string | null = null;

    if (cfClient) {
      const built = await buildHostingDeploymentInContainer({
        env,
        repositoryId: repo.id,
        deploymentId: dep.id,
        shortId: dep.shortId,
        branchName: dep.branchName,
        commitSha: dep.commitSha,
        isProduction: dep.isProduction,
        config,
        databaseUrl: envVars["DATABASE_URL"],
        runMigrations,
        migrationCmd,
        migrationLockTimeoutSeconds: config.database?.migrations?.lockTimeoutSeconds,
        async onStage(stage) {
          if (stage === "migrating") {
            await db
              .update(gitHostingDeployments)
              .set({ status: "migrating", migrationStatus: "running" })
              .where(eq(gitHostingDeployments.id, dep.id));
          }
        },
      });
      logs.push(...built.logs);
      migrationStatus = built.migrationStatus;
      migrationLog = built.migrationLog;

      // 4. Deploy Cloudflare Worker bundle + static assets (+ Durable Objects & migrations when configured)
      await db
        .update(gitHostingDeployments)
        .set({ status: "deploying", migrationStatus, migrationLog })
        .where(eq(gitHostingDeployments.id, dep.id));

      const { durableObjectBindings, durableObjectMigrations, hasLocalDurableObjects } =
        resolveDeploymentDurableObjects(config, built.artifact);

      if (hasLocalDurableObjects) {
        workerScript = workerScriptForStatefulEnvironment({
          projectSlug: project.slug,
          branchName: dep.branchName,
          isProduction: dep.isProduction,
        });
        logs.push(
          `Using stable Worker script "${workerScript}" to preserve Durable Object state across deployments (${durableObjectBindings.map((b) => `${b.name} -> ${b.className}`).join(", ") || "migrations"}).`,
        );
      }

      const finalArtifact =
        config.runtime === "hybrid" && nativeRoutes.length > 0
          ? wrapArtifactWithNativeRoutes(built.artifact, dep.shortId, nativeRoutes)
          : built.artifact;

      const deployed = await cfClient.deployWorkerScript({
        scriptName: workerScript,
        ...(cfAuth?.dispatchNamespace !== undefined
          ? { dispatchNamespace: cfAuth.dispatchNamespace }
          : {}),
        modules: finalArtifact.modules,
        ...(finalArtifact.mainModule ? { mainModule: finalArtifact.mainModule } : {}),
        ...(finalArtifact.assets ? { assets: finalArtifact.assets } : {}),
        ...(finalArtifact.compatibilityDate
          ? { compatibilityDate: finalArtifact.compatibilityDate }
          : config.edge?.compatibilityDate
            ? { compatibilityDate: config.edge.compatibilityDate }
            : {}),
        ...(finalArtifact.compatibilityFlags
          ? { compatibilityFlags: finalArtifact.compatibilityFlags }
          : config.edge?.compatibilityFlags
            ? { compatibilityFlags: config.edge.compatibilityFlags }
            : {}),
        hyperdriveBindings,
        ...(durableObjectBindings.length > 0 ? { durableObjectBindings } : {}),
        ...(durableObjectMigrations.length > 0 ? { durableObjectMigrations } : {}),
        envVars,
      });
      cfVersionId = deployed.etag ?? deployed.id;
      logs.push(
        `Deployed ${hasLocalDurableObjects ? "stateful" : "immutable"} Cloudflare Worker ${workerScript} (${finalArtifact.summary}${
          deployed.migrationTag ? `, DO migration: ${deployed.migrationTag}` : ""
        }, ${cfAuth?.managed ? "managed" : "ejected"}).`,
      );
    } else {
      const { hasLocalDurableObjects } = resolveDeploymentDurableObjects(config, null);
      if (hasLocalDurableObjects) {
        workerScript = workerScriptForStatefulEnvironment({
          projectSlug: project.slug,
          branchName: dep.branchName,
          isProduction: dep.isProduction,
        });
      }
      await db
        .update(gitHostingDeployments)
        .set({ status: "deploying", migrationStatus, migrationLog })
        .where(eq(gitHostingDeployments.id, dep.id));
      logs.push(
        `Cloudflare hosting credentials unset; recorded deployment manifest for ${workerScript}.`,
      );
    }

    // 5. Deploy immutable AWS Lambda SnapStart version + skew alias when runtime is hybrid
    let awsLambdaVersion: string | null = null;
    let awsLambdaAlias: string | null = null;
    let awsLambdaUrl: string | null = null;
    let containerImageRef: string | null = null;
    if (config.runtime === "hybrid" && config.lambda?.enabled) {
      const regHost = registryHostOf(env);
      containerImageRef =
        config.lambda.containerImage ??
        `${regHost}/${ownerSlug.toLowerCase()}/${repo.name.toLowerCase()}/lambda:${dep.shortId}`;
      awsLambdaAlias = lambdaAliasForDeployment(dep.shortId);

      const awsAuth = await resolveAwsHostingAuth({
        organizationId: project.organizationId,
        awsAccountId: project.awsAccountId,
        preferredRegion: effectiveLimits.awsRegion,
        env,
      });
      if (awsAuth && awsAuth.auth.roleArn) {
        const lambdaClient = new AwsLambdaSnapStartClient(awsAuth.auth);
        const fnName = project.awsLambdaFunctionName ?? `ombud-${project.slug}`;
        const ecrImage = awsAuth.ecrRegistry
          ? `${awsAuth.ecrRegistry}/${project.slug}:${dep.shortId}`
          : containerImageRef;
        const result = await lambdaClient.deploySnapStartVersion({
          functionName: fnName,
          imageUri: ecrImage,
          roleArn: awsAuth.auth.roleArn,
          memoryMb: Math.min(
            effectiveLimits.awsMemoryMb,
            config.lambda.memoryMb ?? effectiveLimits.awsMemoryMb,
          ),
          timeoutSeconds: Math.min(
            effectiveLimits.awsTimeoutSeconds,
            config.lambda.timeoutSeconds ?? effectiveLimits.awsTimeoutSeconds,
          ),
          maxConcurrency: Math.min(
            effectiveLimits.awsMaxConcurrency,
            config.lambda.maxConcurrency ?? effectiveLimits.awsMaxConcurrency,
          ),
          snapStartEnabled: effectiveLimits.awsSnapStartEnabled && config.lambda.snapStart,
          aliasName: awsLambdaAlias,
          envVars,
        });
        awsLambdaVersion = result.version;
        awsLambdaUrl = result.functionUrl;
        await db
          .update(gitHostingProjects)
          .set({
            awsLambdaFunctionName: fnName,
            awsLambdaFunctionArn: result.functionArn,
            awsRegion: awsAuth.auth.region,
            updatedAt: new Date(),
          })
          .where(eq(gitHostingProjects.id, project.id));
        logs.push(
          `Published AWS Lambda SnapStart version ${result.version} (alias ${awsLambdaAlias}, ${
            awsAuth.managed ? "managed" : "ejected"
          }).`,
        );
      } else {
        logs.push(
          `AWS Lambda SnapStart configured (${awsLambdaAlias}, image ${containerImageRef}); awaiting AWS runtime credentials for live publish.`,
        );
      }
    }

    // 6. Finalize deployment, activate pointer, and stamp skew retention expiry
    const finishedAt = new Date();
    const skewMaxAge = project.skewMaxAgeSeconds || DEFAULT_SKEW_PROTECTION.maxAgeSeconds;
    const skewExpiresAt = project.skewProtectionEnabled
      ? new Date(finishedAt.getTime() + skewMaxAge * 1000)
      : null;

    await db
      .update(gitHostingDeployments)
      .set({
        status: "ready",
        cfWorkerScript: workerScript,
        cfVersionId,
        awsLambdaVersion,
        awsLambdaAlias,
        awsLambdaUrl,
        containerImageRef,
        skewExpiresAt,
        buildLog: logs.join("\n"),
        finishedAt,
      })
      .where(eq(gitHostingDeployments.id, dep.id));

    if (dep.isProduction) {
      await db
        .update(gitHostingProjects)
        .set({
          activeProductionDeploymentId: dep.id,
          lastDeployedAt: finishedAt,
          runtime: config.runtime,
          framework: config.framework ?? project.framework,
          updatedAt: finishedAt,
        })
        .where(eq(gitHostingProjects.id, project.id));
    } else {
      await db
        .update(gitHostingBranches)
        .set({
          activeDeploymentId: dep.id,
          lastDeployedAt: finishedAt,
          updatedAt: finishedAt,
        })
        .where(
          and(
            eq(gitHostingBranches.projectId, project.id),
            eq(gitHostingBranches.branchName, dep.branchName),
          ),
        );
    }

    // 7. Prune expired skew versions beyond `retainedVersions`
    const history = await db
      .select()
      .from(gitHostingDeployments)
      .where(
        and(
          eq(gitHostingDeployments.projectId, project.id),
          eq(gitHostingDeployments.branchName, dep.branchName),
          eq(gitHostingDeployments.status, "ready"),
        ),
      )
      .orderBy(desc(gitHostingDeployments.createdAt));

    const { keep, prune } = partitionSkewVersions(
      history.map((h) => ({
        ...h,
        createdAtMs: h.createdAt.getTime(),
        skewExpiresAtMs: h.skewExpiresAt ? h.skewExpiresAt.getTime() : null,
      })),
      dep.id,
      project.retainedVersions,
      finishedAt.getTime(),
    );
    // Never delete a Worker script name that is still shared by the active or any kept
    // deployment (critical for stateful Durable Object scripts updated in place!).
    const protectedScripts = new Set<string>([workerScript]);
    for (const kept of keep) {
      if (kept.cfWorkerScript) protectedScripts.add(kept.cfWorkerScript);
    }
    const deletedScripts = new Set<string>();
    for (const old of prune) {
      if (
        cfClient &&
        old.cfWorkerScript &&
        !protectedScripts.has(old.cfWorkerScript) &&
        !deletedScripts.has(old.cfWorkerScript)
      ) {
        deletedScripts.add(old.cfWorkerScript);
        await cfClient
          .deleteWorkerScript(old.cfWorkerScript, cfAuth?.dispatchNamespace)
          .catch(() => undefined);
      }
      await db
        .update(gitHostingDeployments)
        .set({ status: "pruned" })
        .where(eq(gitHostingDeployments.id, old.id));
    }

    await publishStatus("success", `Live at ${dep.previewUrl}`, dep.previewUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logs.push(`ERROR: ${message}`);
    await db
      .update(gitHostingDeployments)
      .set({
        status: "failed",
        errorMessage: message,
        buildLog: logs.join("\n"),
        finishedAt: new Date(),
      })
      .where(eq(gitHostingDeployments.id, dep.id));
    await publishStatus("failure", `Deploy failed: ${message.slice(0, 120)}`);
  }

  return {};
}

export async function runHostingCleanupJob(
  env: Env,
  projectId: string,
  branchName: string,
): Promise<JobOutcome> {
  const [project] = await db
    .select()
    .from(gitHostingProjects)
    .where(eq(gitHostingProjects.id, projectId))
    .limit(1);
  if (!project) return {};

  const [branch] = await db
    .select()
    .from(gitHostingBranches)
    .where(
      and(
        eq(gitHostingBranches.projectId, projectId),
        eq(gitHostingBranches.branchName, branchName),
      ),
    )
    .limit(1);
  if (!branch || branch.deletedAt) return {};

  const cfAuth = await resolveCloudflareHostingAuth({
    organizationId: project.organizationId,
    cloudflareAccountId: project.cloudflareAccountId,
    env,
  });
  const neonAuth = await resolveNeonHostingAuth({
    organizationId: project.organizationId,
    neonAccountId: project.neonAccountId,
    env,
  });

  if (branch.hyperdriveConfigId && cfAuth) {
    await new CloudflareHostingClient(cfAuth.auth)
      .deleteHyperdriveConfig(branch.hyperdriveConfigId)
      .catch(() => undefined);
  }
  if (branch.neonBranchId && project.neonProjectId && neonAuth) {
    await new NeonHostingClient(neonAuth.auth)
      .deleteBranch(project.neonProjectId, branch.neonBranchId)
      .catch(() => undefined);
  }

  // Prune Worker scripts and Lambda SnapStart aliases for this preview branch
  const deps = await db
    .select()
    .from(gitHostingDeployments)
    .where(
      and(
        eq(gitHostingDeployments.projectId, projectId),
        eq(gitHostingDeployments.branchName, branchName),
      ),
    );
  const cfClient = cfAuth ? new CloudflareHostingClient(cfAuth.auth) : null;
  const awsAuth = await resolveAwsHostingAuth({
    organizationId: project.organizationId,
    awsAccountId: project.awsAccountId,
    preferredRegion: project.awsRegion ?? undefined,
    env,
  });
  const awsClient = awsAuth ? new AwsLambdaSnapStartClient(awsAuth.auth) : null;

  const productionScriptName = workerScriptForStatefulEnvironment({
    projectSlug: project.slug,
    branchName: "",
    isProduction: true,
  });
  const deletedScripts = new Set<string>();
  for (const d of deps) {
    if (
      cfClient &&
      d.cfWorkerScript &&
      d.cfWorkerScript !== productionScriptName &&
      !deletedScripts.has(d.cfWorkerScript)
    ) {
      deletedScripts.add(d.cfWorkerScript);
      await cfClient
        .deleteWorkerScript(d.cfWorkerScript, cfAuth?.dispatchNamespace)
        .catch(() => undefined);
    }
    if (awsClient && project.awsLambdaFunctionName && d.awsLambdaAlias) {
      await awsClient
        .pruneSnapStartVersion({
          functionName: project.awsLambdaFunctionName,
          aliasName: d.awsLambdaAlias,
          version: d.awsLambdaVersion,
        })
        .catch(() => undefined);
    }
  }

  await db
    .update(gitHostingBranches)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(gitHostingBranches.id, branch.id));

  return {};
}
