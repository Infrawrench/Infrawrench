/**
 * Cloudflare Containers runtime controller for `AgentContainerDO`.
 *
 * Uses Cloudflare Containers' `durable_object` scheduling policy (matching
 * `git/packages/worker/src/chat/sandbox-do.ts`): each `AgentContainerDO` owns
 * one Cloudflare Container instance sized dynamically by `instanceTier`
 * (`lite`, `basic`, `standard-1`..`standard-4`), sleeps automatically on idle
 * via `setInactivityTimeout`, enforces `egressPolicy` via `enableInternet`, and
 * reaches `agent-supervisor` inside the container over `getTcpPort(8080)`.
 *
 * Agents with `runtimeMode: "byo_runner"` skip `ctx.container` and instead
 * receive the wake-epoch `PROXY_TOKEN` for their self-hosted `wakebox-runner`
 * daemon (Docker/OCI or Firecracker) using the exact same container image and
 * proxy protocol.
 */
import type { Container } from "@cloudflare/workers-types/index";
import type { InstanceTier } from "@infrawrench/wakebox-core";

export const DEFAULT_AGENT_CONTAINER_IMAGE = "cloudflare/debian-trixie";
export const SUPERVISOR_PORT = 8080;

/**
 * `start()` options under Cloudflare Containers' `durable_object` scheduling
 * policy (`image` and `instance` are set dynamically per agent).
 */
export interface CloudflareContainerStartOptions {
  readonly image: string;
  readonly instance: InstanceTier;
  readonly enableInternet: boolean;
  readonly entrypoint?: readonly string[];
  readonly env: Record<string, string>;
}

export interface ContainerWakeRequest {
  readonly agentId: string;
  readonly runtimeMode: "managed" | "byo_runner";
  readonly instanceTier: InstanceTier;
  readonly egressPolicy: "public_internet" | "proxy_only";
  readonly idleTimeoutSeconds: number;
  readonly neverSleep?: boolean | undefined;
  readonly proxyOrigin: string;
  readonly proxyToken: string;
  readonly wakeEpoch: number;
  readonly image?: string;
  readonly extraEnv?: Readonly<Record<string, string>>;
}

export interface ContainerWakeResult {
  readonly runtime: "cloudflare_containers" | "byo_runner";
  readonly wakeEpoch: number;
  readonly proxyToken: string;
  readonly containerRunning: boolean;
  readonly instanceTier: InstanceTier;
  readonly idleTimeoutMs: number | null;
  readonly neverSleep: boolean;
}

export function buildCloudflareStartOptions(
  req: ContainerWakeRequest,
): CloudflareContainerStartOptions {
  const neverSleep = Boolean(req.neverSleep || req.idleTimeoutSeconds <= 0);
  const image = req.image || DEFAULT_AGENT_CONTAINER_IMAGE;
  return {
    image,
    instance: req.instanceTier,
    enableInternet: req.egressPolicy === "public_internet",
    ...(image === DEFAULT_AGENT_CONTAINER_IMAGE ? { entrypoint: ["sleep", "infinity"] } : {}),
    env: {
      ...(req.extraEnv ?? {}),
      AGENT_ID: req.agentId,
      PROXY_BASE_URL: req.proxyOrigin.replace(/\/+$/, ""),
      PROXY_TOKEN: req.proxyToken,
      SUPERVISOR_PORT: String(SUPERVISOR_PORT),
      WAKE_EPOCH: String(req.wakeEpoch),
      ...(neverSleep ? { WAKEBOX_NEVER_SLEEP: "1" } : {}),
    },
  };
}

export async function startManagedOrByoContainer(
  container: Container | undefined,
  req: ContainerWakeRequest,
  saveIdleMs?: (idleMs: number | null) => Promise<void>,
): Promise<ContainerWakeResult> {
  const neverSleep = Boolean(req.neverSleep || req.idleTimeoutSeconds <= 0);
  const idleTimeoutMs = neverSleep ? null : Math.max(10, req.idleTimeoutSeconds) * 1000;

  if (req.runtimeMode === "byo_runner") {
    return {
      runtime: "byo_runner",
      wakeEpoch: req.wakeEpoch,
      proxyToken: req.proxyToken,
      containerRunning: false,
      instanceTier: req.instanceTier,
      idleTimeoutMs,
      neverSleep,
    };
  }

  if (!container) {
    throw new Error("Cloudflare Containers binding is not configured on AgentContainerDO");
  }

  if (!container.running) {
    const startOpts = buildCloudflareStartOptions(req);
    container.start(startOpts as unknown as Parameters<Container["start"]>[0]);
  }
  if (idleTimeoutMs !== null) {
    await container.setInactivityTimeout(idleTimeoutMs);
  }
  if (saveIdleMs) await saveIdleMs(idleTimeoutMs);

  return {
    runtime: "cloudflare_containers",
    wakeEpoch: req.wakeEpoch,
    proxyToken: req.proxyToken,
    containerRunning: container.running,
    instanceTier: req.instanceTier,
    idleTimeoutMs,
    neverSleep,
  };
}

/**
 * Gracefully checkpoints `/workspace` + session state to R2 via
 * `agent-supervisor` (best-effort) and destroys the Cloudflare Container so
 * compute billing drops immediately to $0.
 */
export async function sleepCloudflareContainer(
  container: Container | undefined,
  options: { readonly gracefulCheckpoint?: boolean } = {},
): Promise<{ readonly stopped: boolean }> {
  if (!container?.running) return { stopped: false };
  if (options.gracefulCheckpoint !== false) {
    try {
      const port = container.getTcpPort(SUPERVISOR_PORT);
      await port.fetch("http://127.0.0.1/checkpoint", {
        method: "POST",
        signal: AbortSignal.timeout(10_000) as never,
      });
    } catch {
      // Best-effort checkpoint; always destroy so idle billing stops.
    }
  }
  await container.destroy();
  return { stopped: true };
}
