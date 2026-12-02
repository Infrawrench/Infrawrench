/**
 * Hosting's deploy target in a connected Fly.io organization: Fly Machines
 * (`manifest.deployTarget`, plugin-base `deploy-target.ts`).
 *
 * **One Fly app per release.** Each release gets an app of its own, named
 * from the deploy name, a hash of the organization and deploy name (app names
 * are unique across all of Fly), and a hash of the release id, so a repeated
 * deploy finds what the first made. The app gets its own `<app>.fly.dev`
 * hostname, a shared IPv4 and an IPv6 address, the release's image in
 * `registry.fly.io/<app>`, the service's variables as Fly secrets, and one
 * Machine that Fly Proxy starts on a request and stops when idle.
 *
 * Why not one app per service with a Machine per release: Fly Proxy balances
 * an app's traffic across all its Machines, and the only way to reach one
 * Machine is the `fly-force-instance-id` header, which pins every request to
 * that single Machine; whether such a request starts a stopped Machine is not
 * documented (https://docs.fly.io/networking/dynamic-request-routing). With
 * an app per release, every release keeps its own address with the proxy's
 * balancing and autostart, so two releases serve at once and a client that
 * loaded the old one keeps reaching it until the old release is pruned.
 * Promoting marks the release's Machine with {@link LIVE_METADATA} (metadata
 * changes do not restart a Machine); pruning refuses the marked release and
 * deletes any other release's app, which takes its Machine, addresses and
 * image with it.
 *
 * **Wire shapes verified against the Machines API document
 * (https://docs.machines.dev/openapi.json, read 2026-12-02):**
 * - `POST /v1/apps` `{app_name, org_slug}` (201; 422 `name_taken`),
 *   `GET`/`DELETE /v1/apps/{app}`, `GET /v1/apps?org_slug=&cursor=`.
 * - `GET`/`POST /v1/apps/{app}/ip_assignments` `{type: shared_v4 | v6}`.
 * - `POST /v1/apps/{app}/secrets` `{values}` answering `{version}`, passed as
 *   `min_secrets_version` when the Machine is made. Names are letters, digits
 *   and underscores.
 * - `POST /v1/apps/{app}/machines` `{name, region, config,
 *   min_secrets_version}`; `GET /v1/apps/{app}/machines[/{id}]`, whose
 *   `checks[].status` is `passing`, `warning` or `critical`.
 * - `POST`/`DELETE /v1/apps/{app}/machines/{id}/metadata/{key}` (204).
 * - The registry takes the API token as a Docker password with any user name
 *   (`x`), without its `FlyV1 ` prefix (flyctl `internal/command/auth/docker.go`).
 */
import { staticRegionOptions } from "./regions.js";
import {
  DEPLOY_RELEASE_TAG,
  DEPLOY_TAG,
  ciHttpStatus,
  deploySha256Hex,
  pathEncode,
  readOciImageLayout,
  verifiedArtifact,
  type CiMissingPermission,
  type DeployInvokeDetails,
  type DeployPreflightResult,
  type DeploySpec,
  type DeployTaggedVersion,
  type DeployTargetDeclaration,
  type DeployedVersion,
  type OciLayoutImage,
  type RegistryPushTarget,
} from "@infrawrench/plugin-base";

import { platformRegions, type FlyApi, type FlyMachine, type FlyMachineConfig } from "./api.js";

// ---------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------

export const MACHINES_TARGET = "machines";

/**
 * Memory sizes offered in a service's settings. A Machine gets shared vCPUs
 * enough for its memory: Fly gives a shared vCPU 256 MB to 2 GB in 256 MB
 * steps, on 1, 2, 4 or 8 of them.
 * https://docs.fly.io/machines/guides-examples/machine-sizing
 */
const FLY_MEMORY_OPTIONS_MB = [256, 512, 1024, 2048, 4096, 8192, 16384];

/**
 * Limits from Fly's docs (https://fly.io/learn/websockets-workers-cron/, read
 * 2026-12-02): a request runs as long as the app answers, with no duration
 * cap and no idle timeout at the proxy; WebSockets stay open and responses
 * stream; the request body is limited by the app's own server.
 */
export const FLY_DEPLOY_TARGET = {
  targets: [
    {
      id: MACHINES_TARGET,
      label: "Fly Machines",
      accepts: ["container-image"],
      invoke: "http",
      limits: {
        websockets: true,
        streaming: true,
        maxRequestBodyBytes: null,
        maxDurationSeconds: null,
      },
      typicalDeploySeconds: 60,
      memoryOptionsMb: FLY_MEMORY_OPTIONS_MB,
      regions: staticRegionOptions(),
    },
  ],
  helpLink: {
    label: "Make an organization token with fly tokens create org",
    url: "https://docs.fly.io/security/tokens",
  },
} as const satisfies DeployTargetDeclaration;

// ---------------------------------------------------------------------------
// What a deploy calls Fly through
// ---------------------------------------------------------------------------

export interface FlyDeployCalls {
  /** The typed Machines API. */
  api: FlyApi;
  orgSlug: string;
  /**
   * An untyped JSON call to the Machines API, for the routes `plugingen.json`
   * does not type yet (bulk secrets, Machine metadata). A non-2xx throws an
   * error carrying `status`.
   */
  send<T>(method: "POST" | "DELETE", path: string, body?: unknown): Promise<T>;
  /** The token as the registry takes it. */
  registryPassword: string;
  /** GET a URL that carries its own authority (the build artifact). */
  download(url: string): Promise<Uint8Array>;
  /** Push an image (plugin-base `pushOciImage` over the host transport). */
  pushImage(target: RegistryPushTarget, image: OciLayoutImage): Promise<{ digest: string }>;
  /** Waits between polls; a test passes one that does not. */
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

const pause = (calls: FlyDeployCalls, ms: number) =>
  calls.sleep ? calls.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms));
const nowOf = (calls: FlyDeployCalls) => (calls.now ? calls.now() : Date.now());
const isGone = (err: unknown) => ciHttpStatus(err) === 404;

/** On the promoted release's Machine. */
export const LIVE_METADATA = "infrawrench-hosting-live";
export const REGISTRY = "registry.fly.io";
/** The one image tag in a release's own repository. */
const IMAGE_TAG = "release";
const MACHINE_NAME = "web";

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const sha = async (text: string) => deploySha256Hex(new TextEncoder().encode(text));

/**
 * What every release app of a service starts with: the deploy name (lowercase
 * letters, digits and hyphens, at most 40) and a hash of the organization and
 * the name, since app names are unique across all of Fly.
 */
export async function flyAppPrefix(orgSlug: string, name: string): Promise<string> {
  const clean =
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+/, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "iw";
  return `${clean}-${(await sha(`${orgSlug}/${name}`)).slice(0, 6)}`;
}

/** A release's app: the prefix and a hash of the release id, at most 56 characters. */
export async function flyAppName(
  orgSlug: string,
  name: string,
  releaseId: string,
): Promise<string> {
  return `${await flyAppPrefix(orgSlug, name)}-${(await sha(releaseId)).slice(0, 8)}`;
}

/** The prefix of a release app's name: everything before the release hash. */
const prefixOf = (app: string) => app.replace(/-[0-9a-f]{8}$/, "");

/** Shared vCPUs enough for `memoryMb`: at most 2 GB each, on 1, 2, 4 or 8. */
export function guestFor(memoryMb: number): {
  cpu_kind: "shared";
  cpus: number;
  memory_mb: number;
} {
  if (!Number.isInteger(memoryMb) || memoryMb < 256 || memoryMb > 16384 || memoryMb % 256 !== 0) {
    throw new Error("A Fly Machine has 256 MB to 16 GB of memory, in steps of 256 MB");
  }
  const cpus = [1, 2, 4, 8].find((n) => n * 2048 >= memoryMb)!;
  return { cpu_kind: "shared", cpus, memory_mb: memoryMb };
}

/** Fly secret names: letters, digits and underscores. */
export function secretValues(env: Readonly<Record<string, string>>): Record<string, string> {
  const bad = Object.keys(env).filter((k) => !/^[A-Za-z0-9_]+$/.test(k));
  if (bad.length > 0) {
    throw new Error(
      `Fly secret names are letters, digits and underscores; rename ${bad.join(", ")}`,
    );
  }
  return { ...env };
}

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

export const DEPLOY_PERMISSIONS = {
  org: {
    permission: "Organization token",
    label: "Create, deploy and delete the service's apps (an app deploy token cannot)",
  },
} as const satisfies Record<string, CiMissingPermission>;

/**
 * Whether this connection can deploy to Fly Machines in `region`, without
 * side effects. A Fly token cannot say what it may do, so this lists the
 * organization's apps, which an app-scoped deploy token is refused.
 */
export async function flyDeployPreflight(
  calls: FlyDeployCalls,
  target: string,
  region?: string,
): Promise<DeployPreflightResult> {
  if (target !== MACHINES_TARGET) {
    return {
      ok: false,
      missing: [],
      problems: [`Fly.io has no deploy target "${target}"`],
      enabledRegions: [],
    };
  }
  const missing: CiMissingPermission[] = [];
  const problems: string[] = [];
  try {
    await calls.api.get("/v1/apps", { query: { org_slug: calls.orgSlug, limit: 1 } });
  } catch (err) {
    const status = ciHttpStatus(err);
    if (status === 401 || status === 403) missing.push(DEPLOY_PERMISSIONS.org);
    else if (status === 404) {
      problems.push(
        `Fly.io has no organization \`${calls.orgSlug}\` for this token. Check the connection's organization slug.`,
      );
    } else {
      problems.push(`Fly.io refused a read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  let enabledRegions: string[] = [];
  try {
    enabledRegions = (platformRegions(await calls.api.get("/v1/platform/regions")) ?? []).flatMap(
      (r) => (r.code ? [r.code] : []),
    );
  } catch {
    // Not being able to look is no reason to refuse: the deploy says so.
  }
  if (region && enabledRegions.length > 0 && !enabledRegions.includes(region)) {
    problems.push(`Fly.io has no region \`${region}\`; choose another region`);
  }
  return {
    ok: missing.length === 0 && problems.length === 0,
    missing,
    problems,
    enabledRegions,
  };
}

// ---------------------------------------------------------------------------
// Apps and Machines
// ---------------------------------------------------------------------------

/** The app, or null; refuses one in another organization. */
async function getApp(calls: FlyDeployCalls, app: string): Promise<{ name: string } | null> {
  try {
    const found = await calls.api.get(`/v1/apps/${pathEncode(app)}`);
    const owner = found.organization?.slug;
    if (owner && owner !== calls.orgSlug) {
      throw new Error(`A Fly app named ${app} already exists in another organization`);
    }
    return found;
  } catch (err) {
    if (isGone(err)) return null;
    throw err;
  }
}

async function ensureApp(calls: FlyDeployCalls, app: string): Promise<void> {
  if (await getApp(calls, app)) return;
  try {
    // In the organization's default network, so the app reaches its other apps.
    await calls.api.post("/v1/apps", { body: { app_name: app, org_slug: calls.orgSlug } });
  } catch (err) {
    // Made by a deploy running at the same time, or taken by someone else.
    if (ciHttpStatus(err) !== 422 || !(await getApp(calls, app))) throw err;
  }
}

/** A shared IPv4 and an IPv6 address, so `<app>.fly.dev` answers. Both are free. */
async function ensureAddresses(calls: FlyDeployCalls, app: string): Promise<void> {
  const answer = await calls.api.get(`/v1/apps/${pathEncode(app)}/ip_assignments`);
  const have = new Set(
    (answer.ips ?? []).map((ip) =>
      ip.shared
        ? "shared_v4"
        : ip.egress || ip.network
          ? "other"
          : ip.ip?.includes(":")
            ? "v6"
            : "v4",
    ),
  );
  for (const type of ["shared_v4", "v6"] as const) {
    if (have.has(type)) continue;
    await calls.api.post(`/v1/apps/${pathEncode(app)}/ip_assignments`, { body: { type } });
  }
}

async function machinesOf(calls: FlyDeployCalls, app: string): Promise<FlyMachine[]> {
  const machines = await calls.api.get(`/v1/apps/${pathEncode(app)}/machines`);
  return Array.isArray(machines) ? machines : [];
}

const GONE_STATES = new Set(["destroying", "destroyed", "replaced", "migrated"]);
const FAILED_STATES = new Set(["failed", "launch_failed"]);

/** The release's live Machine in its app, if a first deploy made one. */
function releaseMachine(machines: FlyMachine[], releaseId: string): FlyMachine | undefined {
  return machines.find(
    (m) =>
      m.config?.metadata?.[DEPLOY_RELEASE_TAG] === releaseId &&
      m.config?.metadata?.[DEPLOY_TAG] !== undefined &&
      !GONE_STATES.has(m.state ?? ""),
  );
}

/** Whether the Machine's checks pass (no checks: nothing to wait for). */
const healthy = (m: FlyMachine) => (m.checks ?? []).every((c) => c.status === "passing");

/** Five minutes for the image pull, the boot and the health check. */
const READY_DEADLINE_MS = 5 * 60_000;

/**
 * Wait until the Machine has started and its checks pass. A Machine Fly
 * Proxy already stopped for being idle has passed them before it stopped.
 */
async function waitReady(calls: FlyDeployCalls, app: string, id: string): Promise<FlyMachine> {
  const started = nowOf(calls);
  for (;;) {
    const m = await calls.api.get(`/v1/apps/${pathEncode(app)}/machines/${pathEncode(id)}`);
    const state = m.state ?? "";
    if (FAILED_STATES.has(state) || GONE_STATES.has(state)) {
      const failing = (m.checks ?? []).find((c) => c.status !== "passing");
      throw new Error(
        `The release's Machine in ${app} ${state === "failed" || state === "launch_failed" ? "failed to start" : "is gone"}${failing?.output ? `: ${failing.output}` : ""}`,
      );
    }
    if ((state === "started" && healthy(m)) || state === "stopped" || state === "suspended") {
      return m;
    }
    if (nowOf(calls) - started > READY_DEADLINE_MS) {
      const failing = (m.checks ?? []).find((c) => c.status !== "passing");
      throw new Error(
        `The release's Machine in ${app} did not become healthy within five minutes${failing?.output ? `: ${failing.output}` : ""}`,
      );
    }
    await pause(calls, 2000);
  }
}

function imageStarts(image: OciLayoutImage): boolean {
  const config = image.config["config"] as { Entrypoint?: unknown; Cmd?: unknown } | undefined;
  const set = (v: unknown) => Array.isArray(v) && v.length > 0;
  return set(config?.Entrypoint) || set(config?.Cmd);
}

/** The release's Machine: an HTTP service on 443 (and 80, redirected) that idles to stopped. */
export function machineConfigFor(
  spec: DeploySpec,
  image: string,
  start: string | null,
): FlyMachineConfig {
  const port = spec.port ?? 8080;
  return {
    image,
    guest: guestFor(spec.memoryMb),
    ...(start ? { init: { entrypoint: ["/bin/sh", "-c"], cmd: [start] } } : {}),
    services: [
      {
        protocol: "tcp",
        internal_port: port,
        autostart: true,
        autostop: "stop",
        min_machines_running: 0,
        ports: [
          { port: 443, handlers: ["tls", "http"] },
          { port: 80, handlers: ["http"], force_https: true },
        ],
      },
    ],
    ...(spec.healthCheckPath
      ? {
          checks: {
            health: {
              type: "http",
              port,
              path: spec.healthCheckPath,
              interval: "10s",
              timeout: "5s",
              grace_period: "10s",
              kind: "readiness",
            },
          },
        }
      : {}),
    restart: { policy: "on-failure", max_retries: 10 },
    metadata: { ...spec.tags, [DEPLOY_RELEASE_TAG]: spec.releaseId },
  } as FlyMachineConfig;
}

function handleOf(
  app: string,
  machine: Pick<FlyMachine, "id" | "region" | "config">,
  releaseId: string,
  region: string,
): DeployedVersion {
  const image = machine.config?.image;
  return {
    id: app,
    version: machine.id,
    region: machine.region ?? region,
    label: `fly ${app}`,
    data: {
      app,
      machine: machine.id,
      releaseId,
      hostname: `${app}.fly.dev`,
      ...(image ? { image } : {}),
    },
  };
}

/**
 * Put one release into Fly as an app of its own with one Machine, ready and
 * healthy, and nothing routed to it yet.
 */
export async function flyDeployVersion(
  calls: FlyDeployCalls,
  spec: DeploySpec,
): Promise<DeployedVersion> {
  if (spec.target !== MACHINES_TARGET) {
    throw new Error(`Fly.io has no deploy target "${spec.target}"`);
  }
  if (spec.artifact.kind !== "container-image") {
    throw new Error("Fly Machines run container images; this build made something else");
  }
  guestFor(spec.memoryMb);
  const secrets = secretValues(spec.env);
  const app = await flyAppName(calls.orgSlug, spec.name, spec.releaseId);

  const existing = await getApp(calls, app);
  if (existing) {
    const found = releaseMachine(await machinesOf(calls, app), spec.releaseId);
    if (found) {
      return handleOf(app, await waitReady(calls, app, found.id), spec.releaseId, spec.region);
    }
  }

  const bytes = await verifiedArtifact(await calls.download(spec.artifact.url), spec.artifact);
  const image = await readOciImageLayout(bytes, ["linux/amd64"], "Fly Machines");
  await ensureApp(calls, app);
  await ensureAddresses(calls, app);
  const { digest } = await calls.pushImage(
    {
      registry: REGISTRY,
      repository: app,
      tag: IMAGE_TAG,
      username: "x",
      password: calls.registryPassword,
    },
    image,
  );
  let secretsVersion: number | undefined;
  if (Object.keys(secrets).length > 0) {
    const answer = await calls.send<{ version?: number; Version?: number }>(
      "POST",
      `/v1/apps/${pathEncode(app)}/secrets`,
      { values: secrets },
    );
    secretsVersion = answer.version ?? answer.Version;
  }

  // A Machine made by an earlier attempt that stopped short of answering.
  const raced = releaseMachine(await machinesOf(calls, app), spec.releaseId);
  const machine =
    raced ??
    (await calls.api.post(`/v1/apps/${pathEncode(app)}/machines`, {
      body: {
        name: MACHINE_NAME,
        region: spec.region,
        config: machineConfigFor(
          spec,
          `${REGISTRY}/${app}@${digest}`,
          spec.start && !imageStarts(image) ? spec.start : null,
        ),
        ...(secretsVersion !== undefined ? { min_secrets_version: secretsVersion } : {}),
      },
    }));
  return handleOf(app, await waitReady(calls, app, machine.id), spec.releaseId, spec.region);
}

const appOf = (version: DeployedVersion) => version.data?.["app"] ?? version.id;

export function flyInvokeDetails(version: DeployedVersion): DeployInvokeDetails {
  return { protocol: "http", origin: `https://${appOf(version)}.fly.dev`, hostHeader: null };
}

/** Every release app of the service the app belongs to, in the organization. */
async function releaseApps(calls: FlyDeployCalls, prefix: string): Promise<string[]> {
  const apps: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const data = await calls.api.get("/v1/apps", {
      query: { org_slug: calls.orgSlug, ...(cursor ? { cursor } : {}) },
    });
    for (const a of data.apps ?? []) {
      if (prefix === "" ? a.name.startsWith("iw-") : prefixOf(a.name) === prefix) {
        apps.push(a.name);
      }
    }
    cursor = data.next_cursor || undefined;
    if (!cursor) break;
  }
  return apps;
}

const isLive = (m: FlyMachine) => m.config?.metadata?.[LIVE_METADATA] !== undefined;

/**
 * Mark `version` as the release the service serves and unmark the others.
 * Routing is the router's; the mark is what keeps prune from deleting it.
 */
export async function flyPromote(calls: FlyDeployCalls, version: DeployedVersion): Promise<void> {
  const app = appOf(version);
  const machines = await machinesOf(calls, app);
  const mine = machines.filter((m) => !GONE_STATES.has(m.state ?? ""));
  if (mine.length === 0) throw new Error(`${app} has no Machine; deploy the release again`);
  for (const m of mine) {
    if (isLive(m)) continue;
    await calls.send(
      "POST",
      `/v1/apps/${pathEncode(app)}/machines/${pathEncode(m.id)}/metadata/${LIVE_METADATA}`,
      { value: "true" },
    );
  }
  for (const other of await releaseApps(calls, prefixOf(app))) {
    if (other === app) continue;
    let theirs: FlyMachine[];
    try {
      theirs = await machinesOf(calls, other);
    } catch (err) {
      if (isGone(err)) continue;
      throw err;
    }
    for (const m of theirs.filter(isLive)) {
      try {
        await calls.send(
          "DELETE",
          `/v1/apps/${pathEncode(other)}/machines/${pathEncode(m.id)}/metadata/${LIVE_METADATA}`,
        );
      } catch (err) {
        if (!isGone(err)) throw err;
      }
    }
  }
}

/**
 * Delete one release's app, with its Machine, addresses and image. Refuses
 * the promoted release; succeeds when it is already gone.
 */
export async function flyPrune(calls: FlyDeployCalls, version: DeployedVersion): Promise<void> {
  const app = appOf(version);
  let machines: FlyMachine[];
  try {
    machines = await machinesOf(calls, app);
  } catch (err) {
    if (isGone(err)) return;
    throw err;
  }
  if (machines.some(isLive)) {
    throw new Error(`${app} is the release the service serves; promote another release first`);
  }
  if (
    machines.some(
      (m) => m.config?.metadata?.[DEPLOY_TAG] === undefined && !GONE_STATES.has(m.state ?? ""),
    )
  ) {
    throw new Error(`${app} runs Machines Infrawrench Hosting did not make; it is left as it is`);
  }
  try {
    await calls.api.delete(`/v1/apps/${pathEncode(app)}`);
  } catch (err) {
    if (!isGone(err)) throw err;
  }
}

/** The hosting tags from a Machine's metadata. */
function tagsOf(metadata: Readonly<Record<string, string>> | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(metadata ?? {}).filter(
      ([key]) => key.startsWith(DEPLOY_TAG) && key !== LIVE_METADATA,
    ),
  );
}

/**
 * Every release app of the organization whose Machine carries `tagKey`, for
 * the reaper. Apps are organization-wide, so `regions` does not narrow it.
 */
export async function flyDeployListTagged(
  calls: FlyDeployCalls,
  tagKey: string,
): Promise<DeployTaggedVersion[]> {
  const out: DeployTaggedVersion[] = [];
  for (const app of await releaseApps(calls, "")) {
    let machines: FlyMachine[];
    try {
      machines = await machinesOf(calls, app);
    } catch (err) {
      if (isGone(err)) continue;
      throw err;
    }
    for (const m of machines) {
      const metadata = m.config?.metadata;
      if (metadata?.[tagKey] === undefined || GONE_STATES.has(m.state ?? "")) continue;
      out.push({
        handle: handleOf(app, m, metadata[DEPLOY_RELEASE_TAG] ?? "", m.region ?? ""),
        tags: tagsOf(metadata),
        ...(m.created_at ? { createdAt: m.created_at } : {}),
      });
    }
  }
  return out;
}

/**
 * Remove a service: every release app of it in the organization. Succeeds
 * when they are gone already; leaves an app with Machines it did not make.
 */
export async function flyDeployTeardown(
  calls: FlyDeployCalls,
  target: string,
  _region: string,
  deployName: string,
): Promise<void> {
  if (target !== MACHINES_TARGET) throw new Error(`Fly.io has no deploy target "${target}"`);
  const prefix = await flyAppPrefix(calls.orgSlug, deployName);
  for (const app of await releaseApps(calls, prefix)) {
    let machines: FlyMachine[];
    try {
      machines = await machinesOf(calls, app);
    } catch (err) {
      if (isGone(err)) continue;
      throw err;
    }
    const foreign = machines.some(
      (m) => m.config?.metadata?.[DEPLOY_TAG] === undefined && !GONE_STATES.has(m.state ?? ""),
    );
    if (foreign) {
      throw new Error(`${app} runs Machines Infrawrench Hosting did not make; it is left as it is`);
    }
    try {
      await calls.api.delete(`/v1/apps/${pathEncode(app)}`);
    } catch (err) {
      if (!isGone(err)) throw err;
    }
  }
}
