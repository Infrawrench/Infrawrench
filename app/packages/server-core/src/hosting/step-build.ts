/**
 * The build step: resolve the commit, read the release's desired
 * configuration (rows overlaid by the commit's `app.yml`), then build every
 * service in one CI run and record its artifacts. A promote reuses the build
 * of the release it promotes. See `./build` for the generated pipeline.
 */
import { and, eq } from "drizzle-orm";
import { hostingPlacementKey } from "@infrawrench/client-core";
import { HOSTING_APP_CONFIG_PATH } from "@infrawrench/client-core/hosting-app-config";
import { db } from "../db/client.js";
import { hostingReleases } from "../db/hosting-schema.js";
import {
  buildProgress,
  hostingBuildPipeline,
  hostingBuildRun,
  startBuildRun,
  type BuildJobInput,
} from "./build.js";
import { desiredConfig, type DesiredConfig, type DesiredService } from "./desired.js";
import { releaseScope, environmentRoutes, projectServices, updateRelease } from "./scope.js";
import { branchHead, hostingSource, readSourceFile, type HostingSource } from "./source.js";
import { engineStateOf, withEngineState, type EngineState } from "./state.js";
import type { StepContext, StepOutcome } from "./steps.js";
import { placementAccepts, placementResolver } from "./targets.js";

/** How often a running build is looked at. */
export const BUILD_POLL_MS = 15_000;

/** Every placement a service is deployed to by this release: its routes' targets and fallbacks, or its own. */
export function servicePlacements(desired: DesiredConfig, service: DesiredService) {
  const out = new Map<string, DesiredService["placement"]>();
  for (const route of desired.routes) {
    for (const target of route.targets) {
      if (target.serviceId === service.id)
        out.set(hostingPlacementKey(target.placement), target.placement);
    }
    if (route.fallback && route.targets.length > 0) {
      const heaviest = route.targets.reduce((a, b) => (b.weight > a.weight ? b : a));
      if (heaviest.serviceId === service.id) {
        out.set(hostingPlacementKey(route.fallback), route.fallback);
      }
    }
  }
  if (out.size === 0) out.set(hostingPlacementKey(service.placement), service.placement);
  return [...out.values()];
}

/** Zip when every placement is in a connected account that takes zips and none takes images. */
async function prefersZip(desired: DesiredConfig, service: DesiredService): Promise<boolean> {
  const placements = servicePlacements(desired, service);
  if (placements.some((p) => p.kind === "infrawrench")) return false;
  for (const placement of placements) {
    const accepts = await placementAccepts(placement);
    if (!accepts.includes("zip") || accepts.includes("container-image")) return false;
  }
  return placements.length > 0;
}

async function readDesired(
  organizationId: string,
  environmentId: string,
  environmentLocation: Parameters<typeof desiredConfig>[0]["environmentLocation"],
  projectId: string,
  source: HostingSource,
  sha: string,
): Promise<DesiredConfig> {
  const [services, routes, appYml] = await Promise.all([
    projectServices(projectId),
    environmentRoutes(environmentId),
    readSourceFile(source, HOSTING_APP_CONFIG_PATH, sha),
  ]);
  return desiredConfig({
    environmentId,
    environmentLocation,
    services,
    routes,
    appYml,
    resolvePlacement: placementResolver(organizationId),
  });
}

export async function buildStep({ release }: StepContext): Promise<StepOutcome> {
  const scope = await releaseScope(release);
  if (!scope) return { kind: "fail", message: "The project or environment is gone." };
  const { project, environment } = scope;
  if (project.deletingAt || environment.deletingAt) {
    return { kind: "fail", message: "The environment is being deleted." };
  }
  const source = await hostingSource(project.repository);
  if (!source) {
    return {
      kind: "fail",
      message: project.repository
        ? `${project.repository} is not a repository on git.infrawrench.com.`
        : "The project has no repository to build from.",
    };
  }

  let sha = release.commitSha;
  if (!sha) {
    const branch = release.branch ?? environment.branch ?? project.productionBranch;
    sha = await branchHead(source, branch);
    if (!sha) return { kind: "fail", message: `The branch ${branch} does not exist.` };
    await updateRelease(release.id, { commitSha: sha, branch });
    release.commitSha = sha;
    release.branch = branch;
  }

  let engine = engineStateOf(release.planInput);
  if (!engine) {
    const desired = await readDesired(
      release.organizationId,
      environment.id,
      environment.location,
      project.id,
      source,
      sha,
    );
    engine = {
      version: 1,
      desired,
      resolution: null,
      regions: {},
      limits: {},
      migrations: [],
      expandRunId: null,
    } satisfies EngineState;
    const planInput = withEngineState(release.planInput, engine);
    await updateRelease(release.id, { planInput });
    release.planInput = planInput;
  }
  const services = engine.desired.services;
  if (services.length === 0)
    return { kind: "fail", message: "The project has no services to deploy." };

  if (release.artifacts.length > 0) return { kind: "done", message: "Built" };

  // A promote deploys exactly what the preview ran: its build, when it is of the same commit.
  if (release.sourceReleaseId && release.trigger === "promote") {
    const [sourceRelease] = await db
      .select()
      .from(hostingReleases)
      .where(
        and(
          eq(hostingReleases.id, release.sourceReleaseId),
          eq(hostingReleases.projectId, project.id),
        ),
      )
      .limit(1);
    if (sourceRelease && sourceRelease.commitSha === sha && sourceRelease.artifacts.length > 0) {
      const ids = new Set(services.map((s) => s.id));
      const artifacts = sourceRelease.artifacts.filter((a) => ids.has(a.serviceId));
      if (artifacts.length === services.length) {
        await updateRelease(release.id, { artifacts, buildRunId: sourceRelease.buildRunId });
        return { kind: "done", message: `Reused the build of release ${sourceRelease.number}` };
      }
    }
  }

  if (!release.buildRunId) {
    const jobs: BuildJobInput[] = [];
    for (const service of services) {
      jobs.push({ service, preferZip: await prefersZip(engine.desired, service) });
    }
    const pipeline = hostingBuildPipeline({
      releaseId: release.id,
      releaseNumber: release.number,
      jobs,
    });
    if (pipeline.problems.length > 0)
      return { kind: "fail", message: pipeline.problems.join("; ") };
    const runId = await startBuildRun(
      hostingBuildRun({
        organizationId: release.organizationId,
        releaseId: release.id,
        source,
        branch: release.branch ?? environment.branch ?? project.productionBranch,
        sha,
        pipelineText: pipeline.yaml,
        startedByUserId: release.createdByUserId,
      }),
    );
    await updateRelease(release.id, { buildRunId: runId });
    return { kind: "wait", afterMs: BUILD_POLL_MS, message: "Building" };
  }

  const progress = await buildProgress(release.buildRunId, services);
  if (progress.kind === "running") {
    return { kind: "wait", afterMs: BUILD_POLL_MS, message: `Building (${progress.status})` };
  }
  if (progress.kind === "failed") return { kind: "fail", message: progress.message };
  if (progress.missing.length > 0) {
    return {
      kind: "fail",
      message: `The build left no artifact for ${progress.missing.join(", ")}.`,
    };
  }
  await updateRelease(release.id, { artifacts: progress.artifacts });
  return { kind: "done", message: "Built" };
}
