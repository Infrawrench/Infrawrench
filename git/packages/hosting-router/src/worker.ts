/**
 * Cloudflare Worker entrypoint for `*.ombudpreviews.com` and Cloudflare for
 * SaaS custom domains (`fallback.ombudpreviews.com`).
 */
import type { ExecutionContext, Fetcher, Hyperdrive } from "@cloudflare/workers-types/index";
import { and, desc, eq, isNull } from "drizzle-orm";
import { DEFAULT_HOSTING_PREVIEW_DOMAIN } from "@infrawrench/client-core";
import {
  DEFAULT_SKEW_PROTECTION,
  type ParsedHostingHost,
  type SkewDeploymentVersion,
} from "@infrawrench/git-hosting";
import { db } from "@infrawrench/server-core/db/client";
import {
  gitHostingBranches,
  gitHostingCustomDomains,
  gitHostingDeployments,
  gitHostingProjects,
  gitNamespaces,
  gitRepositories,
} from "@infrawrench/server-core/db/schema";
import { recordHostingUsage } from "@infrawrench/server-core/hosting/usage-record";
import { resolveAwsHostingAuth } from "@infrawrench/server-core/hosting/credentials";
import { signAwsRequest } from "@infrawrench/server-core/hosting/provider-clients";
import { withEdgeInvocation } from "@infrawrench/server-core/runtime/edge-invocation";
import { handleHostingRouterRequest, type ResolvedHostingTarget } from "./router";

export interface DispatchNamespaceBinding {
  get(scriptName: string): Fetcher;
}

export interface HostingRouterEnv {
  readonly HYPERDRIVE: Hyperdrive;
  readonly DISPATCHER?: DispatchNamespaceBinding;
  readonly HOSTING_PREVIEW_DOMAIN?: string;
  readonly OMBUD_ORIGIN?: string;
  readonly HOSTING_PREVIEW_SIGNING_KEY?: string;
  readonly GIT_JOB_TOKEN_KEY?: string;
  readonly ENCRYPTION_MASTER_KEY?: string;
  readonly HOSTING_AWS_ACCESS_KEY_ID?: string;
  readonly HOSTING_AWS_SECRET_ACCESS_KEY?: string;
  readonly HOSTING_AWS_REGION?: string;
}

function toSkewVersion(row: typeof gitHostingDeployments.$inferSelect): SkewDeploymentVersion {
  return {
    id: row.id,
    shortId: row.shortId,
    cfWorkerScript: row.cfWorkerScript,
    awsLambdaVersion: row.awsLambdaVersion,
    awsLambdaAlias: row.awsLambdaAlias,
    awsLambdaUrl: row.awsLambdaUrl,
    nativeRoutes: row.nativeRoutes ?? [],
    createdAtMs: row.createdAt.getTime(),
    skewExpiresAtMs: row.skewExpiresAt ? row.skewExpiresAt.getTime() : null,
  };
}

async function lookupTargetFromDb(
  parsed: ParsedHostingHost,
): Promise<ResolvedHostingTarget | null> {
  let projectId: string | null = null;
  let branchSlug: string | null = null;
  let customBranchName: string | null = null;
  let pinnedShortId: string | null = null;

  if (parsed.kind === "custom") {
    const [domain] = await db
      .select({
        projectId: gitHostingCustomDomains.projectId,
        branchName: gitHostingCustomDomains.branchName,
      })
      .from(gitHostingCustomDomains)
      .where(eq(gitHostingCustomDomains.hostnameLower, parsed.hostname.toLowerCase()))
      .limit(1);
    if (!domain) return null;
    projectId = domain.projectId;
    customBranchName = domain.branchName;
  } else {
    const [proj] = await db
      .select({ id: gitHostingProjects.id })
      .from(gitHostingProjects)
      .where(eq(gitHostingProjects.slugLower, parsed.projectSlug.toLowerCase()))
      .limit(1);
    if (!proj) return null;
    projectId = proj.id;
    if (parsed.kind === "branch") branchSlug = parsed.branchSlug;
    if (parsed.kind === "deployment") pinnedShortId = parsed.shortId;
  }

  const [projectRow] = await db
    .select({
      project: gitHostingProjects,
      repoName: gitRepositories.name,
      visibility: gitRepositories.visibility,
      defaultBranch: gitRepositories.defaultBranch,
      ownerSlug: gitNamespaces.slug,
    })
    .from(gitHostingProjects)
    .innerJoin(gitRepositories, eq(gitRepositories.id, gitHostingProjects.repositoryId))
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
    .where(and(eq(gitHostingProjects.id, projectId), eq(gitHostingProjects.enabled, true)))
    .limit(1);

  if (!projectRow) return null;
  const project = projectRow.project;

  // Determine which branch or exact deployment to resolve
  let targetBranch = customBranchName ?? projectRow.defaultBranch;
  if (branchSlug) {
    const [branchRow] = await db
      .select({ branchName: gitHostingBranches.branchName })
      .from(gitHostingBranches)
      .where(
        and(
          eq(gitHostingBranches.projectId, project.id),
          eq(gitHostingBranches.previewSlug, branchSlug),
          isNull(gitHostingBranches.deletedAt),
        ),
      )
      .limit(1);
    if (!branchRow) return null;
    targetBranch = branchRow.branchName;
  }

  const deployments = await db
    .select()
    .from(gitHostingDeployments)
    .where(
      pinnedShortId
        ? and(
            eq(gitHostingDeployments.projectId, project.id),
            eq(gitHostingDeployments.shortId, pinnedShortId),
          )
        : and(
            eq(gitHostingDeployments.projectId, project.id),
            eq(gitHostingDeployments.branchName, targetBranch),
            eq(gitHostingDeployments.status, "ready"),
          ),
    )
    .orderBy(desc(gitHostingDeployments.createdAt))
    .limit(Math.max(1, project.retainedVersions + 1));

  const versions = deployments.map(toSkewVersion);
  const active =
    (!branchSlug && !customBranchName && !pinnedShortId && project.activeProductionDeploymentId
      ? versions.find((v) => v.id === project.activeProductionDeploymentId)
      : undefined) ?? versions[0];

  if (!active) return null;

  return {
    projectId: project.id,
    projectSlug: project.slug,
    organizationId: project.organizationId,
    repoOwner: projectRow.ownerSlug,
    repoName: projectRow.repoName,
    repoVisibility: projectRow.visibility,
    previewProtection: project.previewProtection,
    previewPasswordHash: project.previewPasswordHash,
    skewConfig: {
      ...DEFAULT_SKEW_PROTECTION,
      enabled: project.skewProtectionEnabled,
      maxAgeSeconds: project.skewMaxAgeSeconds,
      retainedVersions: project.retainedVersions,
    },
    active,
    retained: versions,
  };
}

export default {
  async fetch(request: Request, env: HostingRouterEnv, ctx: ExecutionContext): Promise<Response> {
    return withEdgeInvocation(
      env,
      ctx,
      () =>
        handleHostingRouterRequest(request, {
          previewDomain: env.HOSTING_PREVIEW_DOMAIN ?? DEFAULT_HOSTING_PREVIEW_DOMAIN,
          ombudOrigin: env.OMBUD_ORIGIN ?? "https://ombud.io",
          previewSigningSecret:
            env.HOSTING_PREVIEW_SIGNING_KEY ?? env.GIT_JOB_TOKEN_KEY ?? "dev-preview-secret",
          lookupTarget: lookupTargetFromDb,
          async dispatchWorker(scriptName, req) {
            if (!env.DISPATCHER) {
              return new Response(`Worker dispatch namespace is not bound for ${scriptName}`, {
                status: 503,
              });
            }
            const worker = env.DISPATCHER.get(scriptName);
            return (await worker.fetch(
              req as unknown as Parameters<Fetcher["fetch"]>[0],
            )) as unknown as Response;
          },
          async invokeLambda(deployment, req, projectId) {
            const base = deployment.awsLambdaUrl;
            if (!base) return new Response("Lambda SnapStart target unavailable", { status: 503 });
            const reqUrl = new URL(req.url);
            const targetUrl = new URL(`${reqUrl.pathname}${reqUrl.search}`, base);
            const bodyBuf =
              req.method === "GET" || req.method === "HEAD"
                ? undefined
                : new Uint8Array(await req.arrayBuffer());

            const [proj] = await db
              .select({
                organizationId: gitHostingProjects.organizationId,
                awsAccountId: gitHostingProjects.awsAccountId,
                awsRegion: gitHostingProjects.awsRegion,
              })
              .from(gitHostingProjects)
              .where(eq(gitHostingProjects.id, projectId))
              .limit(1);

            const aws = proj
              ? await resolveAwsHostingAuth({
                  organizationId: proj.organizationId,
                  awsAccountId: proj.awsAccountId,
                  preferredRegion: proj.awsRegion ?? undefined,
                  env,
                })
              : null;

            const headersObj: Record<string, string> = {};
            req.headers.forEach((v, k) => {
              if (k !== "host" && k !== "content-length") headersObj[k] = v;
            });
            const headers = aws
              ? await signAwsRequest({
                  method: req.method,
                  url: targetUrl.toString(),
                  service: "lambda",
                  auth: aws.auth,
                  ...(bodyBuf ? { body: bodyBuf } : {}),
                  headers: headersObj,
                })
              : new Headers(headersObj);

            return fetch(targetUrl.toString(), {
              method: req.method,
              headers,
              ...(bodyBuf ? { body: bodyBuf } : {}),
              redirect: "manual",
            });
          },
          onUsage(event) {
            if (!event.organizationId) return;
            const orgId = event.organizationId;
            ctx.waitUntil(
              recordHostingUsage({
                organizationId: orgId,
                projectId: event.projectId,
                component: event.runtime === "lambda" ? "lambda_requests" : "workers_requests",
                quantity: 1,
              }).catch(() => undefined),
            );
          },
        }),
      { maxConnections: 2 },
    );
  },
};
