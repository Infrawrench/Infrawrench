/**
 * The upload step: every service on every placement of the release, beside
 * the release that is live, which keeps serving until the flip.
 *
 * - Ours, Workers: one user Worker script per release in the dispatch
 *   namespace, its assets in the router's asset store.
 * - Ours, static: the files in the asset store (`p/<project>/r/<release>/`,
 *   content-hashed ones also under the project's shared prefix).
 * - Ours, VM: the fleet boots the image and snapshots it; the step waits
 *   until the fleet says `ready`.
 * - A connected account: the plugin's `deployVersion`, then
 *   `deployInvokeDetails`, and for a target the router signs requests to,
 *   `deployRouterCredentials` pushed to the router under a key recorded in
 *   `hosting_router_credentials`.
 *
 * **Every upload is a `hosting_deployments` row before the call that makes
 * it** (its id is a digest of release, service and placement, so a retry
 * finds the row), which is what lets the prune pass and the reaper remove
 * whatever an interrupted upload left behind. A `ready` row is never
 * uploaded again.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  hostingBackendKey,
  hostingDeployName,
  hostingWorkerScriptName,
  hostingWorkersPlacementHint,
  type HostingBackend,
  type HostingReleaseTarget,
} from "@infrawrench/client-core";
import {
  DEPLOY_ENVIRONMENT_TAG,
  DEPLOY_PROJECT_TAG,
  DEPLOY_RELEASE_TAG,
  DEPLOY_TAG,
  type DeployInvokeDetails,
  type DeployedVersion,
} from "@infrawrench/plugin-base";
import { db } from "../db/client.js";
import {
  hostingDeployments,
  hostingRouterCredentials,
  type HostingReleaseArtifact,
} from "../db/hosting-schema.js";
import { accountClient, requireMethod } from "./accounts.js";
import { fetchArtifact, signedArtifactUrl } from "./build.js";
import {
  uploadUserWorker,
  workerTags,
  type WorkerBinding,
  type WorkerModule,
} from "./cloudflare.js";
import { tailWorkerName } from "./config.js";
import { fleet, type FleetSite } from "./fleet.js";
import { describeError } from "./http.js";
import {
  contentHashed,
  releaseAssetPrefix,
  routerAdmin,
  sharedAssetPrefix,
  type RouterAdmin,
} from "./router-admin.js";
import { releaseScope, updateRelease, type ReleaseScope } from "./scope.js";
import { deployTarget, targetHasRegions } from "./targets.js";
import { engineStateOf, type EngineState } from "./state.js";
import { releasePairs, type ReleasePair } from "./step-plan.js";
import type { StepContext, StepOutcome } from "./steps.js";
import type { HostingReleaseRow } from "./store-shared.js";
import { contentTypeOf, readTarGz, type TarFile } from "./tar.js";
import { serviceVariables, type ResolvedVariable } from "./variables.js";

export type DeploymentRow = typeof hostingDeployments.$inferSelect;

export const UPLOAD_POLL_MS = 10_000;

/** A deployment's id: the same for the same release, service and placement. */
export function hostingDeploymentId(
  releaseId: string,
  serviceId: string,
  placementKey: string,
): string {
  return createHash("sha256")
    .update(`${releaseId}\u0000${serviceId}\u0000${placementKey}`)
    .digest("hex")
    .slice(0, 32);
}

/** The key the router finds an invoke backend's credentials under. */
export const credentialKeyOf = (deploymentId: string): string => `d_${deploymentId}`;

/** The backend the router reaches a ready deployment by, or null. */
export function backendOf(
  row: Pick<DeploymentRow, "runtime" | "handle" | "status">,
): HostingBackend | null {
  if (row.status !== "ready") return null;
  const h = row.handle;
  switch (row.runtime) {
    case "workers": {
      if (typeof h["script"] !== "string") return null;
      // Its assets, uploaded to the release's prefix (`uploadAssets`): the
      // router answers a request for one before running the Worker.
      const prefix = h["assetsPrefix"];
      return typeof prefix === "string"
        ? { kind: "worker", script: h["script"], assets: { prefix, spa: h["assetsSpa"] === true } }
        : { kind: "worker", script: h["script"] };
    }
    case "static":
      return typeof h["prefix"] === "string"
        ? { kind: "static", prefix: h["prefix"], spa: h["spa"] === true }
        : null;
    case "vm":
      return typeof h["origin"] === "string" &&
        typeof h["service"] === "string" &&
        typeof h["release"] === "string"
        ? { kind: "vm", origin: h["origin"], service: h["service"], release: h["release"] }
        : null;
    case "target": {
      const invoke = h["invoke"] as DeployInvokeDetails | undefined;
      if (!invoke) return null;
      if (invoke.protocol === "http") {
        return { kind: "http", origin: invoke.origin, hostHeader: invoke.hostHeader };
      }
      if (invoke.protocol === "bearer-http") {
        // An HTTPS origin with a token: nothing to sign, so no region or resource.
        return typeof h["credentialKey"] === "string"
          ? {
              kind: "invoke",
              protocol: invoke.protocol,
              endpoint: invoke.endpoint,
              region: "",
              resource: "",
              qualifier: null,
              credentialKey: h["credentialKey"],
              ...(invoke.headers ? { headers: invoke.headers } : {}),
              ...(invoke.tokenHeader ? { tokenHeader: invoke.tokenHeader } : {}),
            }
          : null;
      }
      return typeof h["credentialKey"] === "string"
        ? {
            kind: "invoke",
            protocol: invoke.protocol,
            endpoint: invoke.endpoint,
            region: invoke.region,
            resource: invoke.resource,
            qualifier: invoke.qualifier,
            credentialKey: h["credentialKey"],
          }
        : null;
    }
  }
}

/** The release's targets as the model shows them, from its deployments. */
export function releaseTargets(
  pairs: readonly ReleasePair[],
  rows: readonly DeploymentRow[],
  artifacts: readonly HostingReleaseArtifact[],
  regions: Readonly<Record<string, string | null>>,
): HostingReleaseTarget[] {
  return pairs.map((pair) => {
    const row = rows.find(
      (r) => r.serviceId === pair.service.id && r.placementKey === pair.placementKey,
    );
    const status: HostingReleaseTarget["status"] = !row
      ? "pending"
      : row.status === "ready"
        ? "healthy"
        : row.status === "failed"
          ? "unhealthy"
          : row.status === "uploading"
            ? "uploading"
            : "pruned";
    const h = row?.handle ?? {};
    const version =
      typeof h["script"] === "string"
        ? h["script"]
        : typeof h["snapshotId"] === "string"
          ? h["snapshotId"]
          : typeof (h["version"] as DeployedVersion | undefined)?.version === "string"
            ? (h["version"] as DeployedVersion).version
            : typeof h["prefix"] === "string"
              ? h["prefix"]
              : null;
    return {
      serviceId: pair.service.id,
      serviceName: pair.service.name,
      placementKey: pair.placementKey,
      placement: pair.placement,
      runtime: pair.runtime,
      region: row?.region ?? regions[hostingBackendKey(pair.service.id, pair.placementKey)] ?? null,
      version,
      digest: artifacts.find((a) => a.serviceId === pair.service.id)?.sha256 ?? null,
      status,
      message: row?.statusMessage ?? null,
    };
  });
}

/** What one upload needs, beyond the pair. */
export interface UploadInput {
  release: HostingReleaseRow;
  scope: ReleaseScope;
  engine: EngineState;
  pair: ReleasePair;
  artifact: HostingReleaseArtifact;
  row: DeploymentRow;
  region: string | null;
}

/** What an uploader says: done (with the handle to keep), still going, or failed. */
export type UploadResult =
  | { kind: "ready"; handle: Record<string, unknown>; region?: string | null }
  | { kind: "pending"; handle?: Record<string, unknown>; message: string }
  | { kind: "failed"; message: string };

export interface Uploaders {
  workers(input: UploadInput): Promise<UploadResult>;
  static(input: UploadInput): Promise<UploadResult>;
  vm(input: UploadInput): Promise<UploadResult>;
  target(input: UploadInput): Promise<UploadResult>;
}

/** Deployment rows, injected so the step's bookkeeping is tested without a database. */
export interface DeploymentStore {
  list(releaseId: string): Promise<DeploymentRow[]>;
  /** Insert the row unless one with its id exists. */
  record(row: typeof hostingDeployments.$inferInsert): Promise<void>;
  update(id: string, patch: Partial<typeof hostingDeployments.$inferInsert>): Promise<void>;
}

export const dbDeploymentStore: DeploymentStore = {
  list: (releaseId) =>
    db.select().from(hostingDeployments).where(eq(hostingDeployments.releaseId, releaseId)),
  async record(row) {
    await db.insert(hostingDeployments).values(row).onConflictDoNothing();
  },
  async update(id, patch) {
    await db.update(hostingDeployments).set(patch).where(eq(hostingDeployments.id, id));
  },
};

/**
 * Upload every pair that is not ready yet. Each pair's row is recorded
 * before its uploader runs; a ready row is skipped; one pair's failure fails
 * the step (and the release) with that pair's message.
 */
export async function uploadPairs(input: {
  release: HostingReleaseRow;
  scope: ReleaseScope;
  engine: EngineState;
  pairs: readonly ReleasePair[];
  store: DeploymentStore;
  uploaders: Uploaders;
}): Promise<StepOutcome & { rows?: DeploymentRow[] }> {
  const { release, engine, store, uploaders } = input;
  let rows = await store.list(release.id);
  const waiting: string[] = [];
  for (const pair of input.pairs) {
    const artifact = release.artifacts.find((a) => a.serviceId === pair.service.id);
    if (!artifact) return { kind: "fail", message: `${pair.service.name} has no build artifact.` };
    const id = hostingDeploymentId(release.id, pair.service.id, pair.placementKey);
    const region = engine.regions[hostingBackendKey(pair.service.id, pair.placementKey)] ?? null;
    let row = rows.find((r) => r.id === id);
    if (row?.status === "ready") continue;
    if (row?.status === "failed") {
      return {
        kind: "fail",
        message: `${pair.service.name} on ${pair.placementKey}: ${row.statusMessage ?? "failed"}`,
      };
    }
    if (!row) {
      await store.record({
        id,
        releaseId: release.id,
        environmentId: release.environmentId,
        organizationId: release.organizationId,
        serviceId: pair.service.id,
        placementKey: pair.placementKey,
        runtime: pair.placement.kind === "account" ? "target" : pair.runtime,
        pluginId: pair.placement.kind === "account" ? pair.placement.pluginId : null,
        accountId: pair.placement.kind === "account" ? pair.placement.accountId : null,
        region,
        handle: {},
        status: "uploading",
      });
      rows = await store.list(release.id);
      row = rows.find((r) => r.id === id);
      if (!row) throw new Error("hosting: a deployment row was not recorded");
    }
    const uploader =
      pair.placement.kind === "account"
        ? uploaders.target
        : pair.runtime === "workers"
          ? uploaders.workers
          : pair.runtime === "static"
            ? uploaders.static
            : uploaders.vm;
    let result: UploadResult;
    try {
      result = await uploader({ ...input, pair, artifact, row, region });
    } catch (err) {
      // A retryable failure keeps the row `uploading` for the machine's retry;
      // the error goes up so the attempt counts.
      await store.update(id, { statusMessage: describeError(err) });
      throw err;
    }
    if (result.kind === "failed") {
      await store.update(id, { status: "failed", statusMessage: result.message });
      return {
        kind: "fail",
        message: `${pair.service.name} on ${pair.placementKey}: ${result.message}`,
      };
    }
    if (result.kind === "pending") {
      await store.update(id, {
        ...(result.handle ? { handle: result.handle } : {}),
        statusMessage: result.message,
      });
      waiting.push(`${pair.service.name} (${result.message})`);
      continue;
    }
    await store.update(id, {
      status: "ready",
      handle: result.handle,
      statusMessage: null,
      ...(result.region !== undefined ? { region: result.region } : {}),
    });
  }
  rows = await store.list(release.id);
  if (waiting.length > 0) {
    return {
      kind: "wait",
      afterMs: UPLOAD_POLL_MS,
      message: `Waiting for ${waiting.join(", ")}`,
      rows,
    };
  }
  return { kind: "done", message: null, rows };
}

// ---------------------------------------------------------------------------
// The uploaders
// ---------------------------------------------------------------------------

function moduleType(path: string): WorkerModule["type"] {
  if (/\.m?js$/.test(path)) return "esm";
  if (path.endsWith(".cjs")) return "cjs";
  if (path.endsWith(".wasm")) return "wasm";
  if (path.endsWith(".map")) return "sourcemap";
  if (/\.(txt|html|sql|md)$/.test(path)) return "text";
  return "data";
}

/** Upload a release's files to the asset store; content-hashed ones to the shared prefix too. */
export async function uploadAssets(
  router: RouterAdmin,
  projectId: string,
  releaseId: string,
  files: readonly TarFile[],
): Promise<void> {
  const byKey = new Map<string, TarFile>();
  for (const file of files) {
    byKey.set(`${releaseAssetPrefix(projectId, releaseId)}${file.path}`, file);
    if (contentHashed(file.path)) byKey.set(`${sharedAssetPrefix(projectId)}${file.path}`, file);
  }
  const missing = await router.missingAssets([...byKey.keys()]);
  for (const key of missing) {
    const file = byKey.get(key);
    if (file) await router.putAsset(key, file.data, contentTypeOf(file.path));
  }
}

/** Worker bindings for a service's variables: secrets as `secret_text`. */
export function variableBindings(
  variables: Readonly<Record<string, ResolvedVariable>>,
): WorkerBinding[] {
  return Object.entries(variables).map(([name, v]) =>
    v.secret
      ? { type: "secret_text", name, text: v.value }
      : { type: "plain_text", name, text: v.value },
  );
}

const vars = (env: Readonly<Record<string, ResolvedVariable>>) =>
  Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.value]));

/** The uploaders for real: Cloudflare, the router, the fleet and plugins. */
export function liveUploaders(deps: { router?: RouterAdmin } = {}): Uploaders {
  const router = deps.router ?? routerAdmin();
  let sites: Promise<FleetSite[]> | null = null;
  return {
    async workers({ release, scope, pair, artifact }) {
      const files = readTarGz(await fetchArtifact(artifact));
      const metaFile = files.find((f) => f.path === "iw-worker.json");
      if (!metaFile) return { kind: "failed", message: "The Workers build has no iw-worker.json." };
      const meta = JSON.parse(new TextDecoder().decode(metaFile.data)) as {
        main_module?: unknown;
        compatibility_date?: unknown;
        compatibility_flags?: unknown;
        assets_spa?: unknown;
      };
      const modules: WorkerModule[] = files
        .filter((f) => f.path.startsWith("worker/"))
        .map((f) => ({
          name: f.path.slice("worker/".length),
          type: moduleType(f.path),
          content: f.data,
        }));
      const assets = files
        .filter((f) => f.path.startsWith("assets/"))
        .map((f) => ({ path: f.path.slice("assets/".length), data: f.data }));
      if (assets.length > 0) await uploadAssets(router, scope.project.id, release.id, assets);
      const env = await serviceVariables(release, scope.environment, pair.service.id);
      const usesDatabase = release.variables.some(
        (v) =>
          (v.serviceId === pair.service.id || v.serviceId === null) &&
          v.ref.startsWith("database:"),
      );
      const script = hostingWorkerScriptName({
        projectSlug: scope.project.slug,
        releaseId: release.id,
        serviceName: pair.service.name,
      });
      const tail = tailWorkerName();
      await uploadUserWorker(script, {
        mainModule: typeof meta.main_module === "string" ? meta.main_module : "index.js",
        modules,
        compatibilityDate:
          typeof meta.compatibility_date === "string" ? meta.compatibility_date : "2026-11-01",
        compatibilityFlags: Array.isArray(meta.compatibility_flags)
          ? meta.compatibility_flags.filter((f): f is string => typeof f === "string")
          : [],
        bindings: variableBindings(env),
        tags: workerTags({
          organizationId: release.organizationId,
          projectId: scope.project.id,
          environmentId: scope.environment.id,
          releaseId: release.id,
          serviceName: pair.service.name,
        }),
        tailConsumers: tail ? [tail] : [],
        // A Worker that talks to a database runs near it; smart placement measures where that is.
        placement: hostingWorkersPlacementHint(
          usesDatabase ? [{ workersPlacement: null, weight: 1 }] : [],
        ),
      });
      return {
        kind: "ready",
        handle: {
          script,
          assets: assets.length > 0,
          ...(assets.length > 0
            ? {
                assetsPrefix: releaseAssetPrefix(scope.project.id, release.id),
                assetsSpa: meta.assets_spa === true,
              }
            : {}),
        },
      };
    },

    async static({ release, scope, artifact }) {
      const files = readTarGz(await fetchArtifact(artifact));
      if (files.length === 0) return { kind: "failed", message: "The static build is empty." };
      await uploadAssets(router, scope.project.id, release.id, files);
      const paths = new Set(files.map((f) => f.path));
      return {
        kind: "ready",
        handle: {
          prefix: releaseAssetPrefix(scope.project.id, release.id),
          // A site with its own 404 page is a set of pages; one without is an app that routes itself.
          spa: paths.has("index.html") && !paths.has("404.html"),
        },
      };
    },

    async vm({ release, scope, pair, artifact, row, region }) {
      const f = fleet();
      sites ??= f.sites();
      const site = (await sites).find((s) => s.id === region) ?? null;
      if (!site)
        return { kind: "failed", message: `The fleet has no site ${region ?? "(none resolved)"}.` };
      const service = hostingDeployName({
        projectSlug: scope.project.slug,
        environmentName: scope.environment.name,
        serviceName: pair.service.name,
      });
      const handle = { service, release: release.id, site: site.id, origin: site.origin };
      const status = await f.release(service, release.id);
      if (status === null) {
        const env = await serviceVariables(release, scope.environment, pair.service.id);
        await f.putRelease(service, release.id, {
          site: site.id,
          image: {
            url: signedArtifactUrl(artifact).url,
            sha256: artifact.sha256,
            sizeBytes: artifact.sizeBytes,
          },
          port: pair.service.port ?? 8080,
          start: pair.service.build.start ?? null,
          healthCheckPath: pair.service.healthCheck?.path ?? null,
          healthTimeoutSeconds: pair.service.healthCheck?.timeoutSeconds ?? 60,
          env: vars(env),
          scaling: pair.service.scaling,
          environmentId: scope.environment.id,
          organizationId: release.organizationId,
          serviceId: pair.service.id,
          serviceName: pair.service.name,
          // A cron service boots nothing here; the `hosting-cron` pass runs it.
          ...(pair.service.shape === "cron" ? { job: true } : {}),
        });
        return { kind: "pending", handle, message: "booting" };
      }
      if (status.state === "ready")
        return { kind: "ready", handle: { ...handle, snapshotId: status.snapshotId } };
      if (status.state === "failed" || status.state === "gone") {
        return { kind: "failed", message: status.message ?? `The fleet reports ${status.state}.` };
      }
      void row;
      return { kind: "pending", handle, message: status.state };
    },

    async target({ release, scope, pair, artifact, row, region }) {
      if (pair.placement.kind !== "account")
        return { kind: "failed", message: "Not an account placement." };
      // A target that declares no regions runs where its connection decides.
      if (
        !region &&
        targetHasRegions(await deployTarget(pair.placement.pluginId, pair.placement.target))
      ) {
        return { kind: "failed", message: "No region resolved for this placement." };
      }
      const account = await accountClient(release.organizationId, pair.placement.accountId);
      const env = await serviceVariables(release, scope.environment, pair.service.id);
      const version = await requireMethod(
        account,
        "deployVersion",
      )({
        target: pair.placement.target,
        region: region ?? "",
        name: hostingDeployName({
          projectSlug: scope.project.slug,
          environmentName: scope.environment.name,
          serviceName: pair.service.name,
        }),
        releaseId: release.id,
        artifact: {
          kind: artifact.kind,
          url: signedArtifactUrl(artifact).url,
          sha256: artifact.sha256,
          sizeBytes: artifact.sizeBytes,
        },
        port: pair.service.port,
        start: pair.service.build.start ?? null,
        healthCheckPath: pair.service.healthCheck?.path ?? null,
        memoryMb: pair.service.scaling.memoryMb,
        timeoutSeconds: 60,
        env: vars(env),
        tags: {
          [DEPLOY_TAG]: release.organizationId,
          [DEPLOY_PROJECT_TAG]: scope.project.id,
          [DEPLOY_ENVIRONMENT_TAG]: scope.environment.id,
          [DEPLOY_RELEASE_TAG]: release.id,
        },
      });
      // Kept at once: from here the version can be pruned even if what follows fails.
      await dbDeploymentStore.update(row.id, { handle: { version }, region: version.region });
      const invoke = await requireMethod(account, "deployInvokeDetails")(version);
      const handle: Record<string, unknown> = { version, invoke };
      if (invoke.protocol !== "http") {
        const credentials = await requireMethod(account, "deployRouterCredentials")(version);
        const key = credentialKeyOf(row.id);
        await db
          .insert(hostingRouterCredentials)
          .values({
            credentialKey: key,
            organizationId: release.organizationId,
            accountId: pair.placement.accountId,
            deploymentId: row.id,
            expiresAt: new Date(credentials.expiresAt),
          })
          .onConflictDoUpdate({
            target: hostingRouterCredentials.credentialKey,
            set: { expiresAt: new Date(credentials.expiresAt), refreshedAt: new Date() },
          });
        await router.putCredentials(key, credentials);
        handle["credentialKey"] = key;
      }
      return { kind: "ready", handle, region: version.region };
    },
  };
}

export async function uploadStep({ release }: StepContext): Promise<StepOutcome> {
  const engine = engineStateOf(release.planInput);
  if (!engine) return { kind: "fail", message: "The release has no build record." };
  const scope = await releaseScope(release);
  if (!scope) return { kind: "fail", message: "The project or environment is gone." };
  const pairs = releasePairs(engine.desired, release.artifacts);
  const outcome = await uploadPairs({
    release,
    scope,
    engine,
    pairs,
    store: dbDeploymentStore,
    uploaders: liveUploaders(),
  });
  const rows = outcome.rows ?? (await dbDeploymentStore.list(release.id));
  await updateRelease(release.id, {
    targets: releaseTargets(pairs, rows, release.artifacts, engine.regions),
  });
  const { rows: _rows, ...result } = outcome;
  return result;
}

/** Ready deployments of a release, as backends by `hostingBackendKey`. */
export async function releaseBackends(releaseId: string): Promise<Record<string, HostingBackend>> {
  const rows = await db
    .select()
    .from(hostingDeployments)
    .where(
      and(eq(hostingDeployments.releaseId, releaseId), eq(hostingDeployments.status, "ready")),
    );
  const out: Record<string, HostingBackend> = {};
  for (const row of rows) {
    const backend = backendOf(row);
    if (backend) out[hostingBackendKey(row.serviceId, row.placementKey)] = backend;
  }
  return out;
}
