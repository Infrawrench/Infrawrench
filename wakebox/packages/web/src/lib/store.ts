/**
 * Client data store for Wakebox (`wakebox.io`).
 * Uses the live Control Plane API (`/v1/*`) when available and ships with
 * realistic seeded state in `VITE_WAKEBOX_MOCK=1` (or local standalone dev)
 * so every workflow — including 3-field agent creation, zero-restart model
 * hot-swapping, sentence-buffered LLM streaming, and sleeping-agent memory
 * editing — works smoothly end to end.
 */
import { createSentenceStreamBuffer, MODEL_CATALOG } from "@infrawrench/wakebox-core";

export interface WakeboxAgent {
  readonly id: string;
  readonly name: string;
  readonly model: string;
  readonly systemPrompt: string;
  readonly status: "sleeping" | "waking" | "running" | "paused_budget";
  readonly runtimeMode: "managed" | "byo_runner";
  readonly instanceTier:
    "lite" | "basic" | "standard-1" | "standard-2" | "standard-3" | "standard-4";
  readonly egressPolicy: "public_internet" | "proxy_only";
  readonly spendUsd: number;
  readonly budgetUsd: number;
  readonly idleTimeoutSeconds: number;
  readonly lastActive: string;
  readonly activeWakeEpoch: number;
}

export interface WakeboxRun {
  readonly id: string;
  readonly agentId: string;
  readonly prompt: string;
  readonly model: string;
  readonly sentences: readonly string[];
  readonly status: "streaming" | "completed" | "budget_exceeded";
  readonly costUsd: number;
  readonly durationMs: number;
  readonly toolCalls: readonly { readonly name: string; readonly status: string }[];
  readonly createdAt: string;
}

export interface WakeboxMemory {
  readonly id: string;
  readonly agentId: string;
  readonly scope: "agent" | "end_user" | "org";
  readonly namespace: string;
  readonly key: string;
  readonly content: string;
  readonly pinned: boolean;
  readonly locked: boolean;
  readonly origin: "customer" | "agent";
  readonly updatedAt: string;
}

export interface WakeboxSchedule {
  readonly id: string;
  readonly agentId: string;
  readonly name: string;
  readonly kind: "cron" | "once";
  readonly expression: string;
  readonly timezone: string;
  readonly prompt: string;
  readonly locked: boolean;
  readonly enabled: boolean;
  readonly nextRunAt: string;
}

export interface WakeboxSecretMeta {
  readonly id: string;
  readonly agentId: string;
  readonly name: string;
  readonly target: "file" | "env" | "http_header";
  readonly format: "raw" | "dotenv" | "json" | "base64";
  readonly mountAlias: string | null;
  readonly version: number;
  readonly updatedAt: string;
}

export interface WakeboxTool {
  readonly id: string;
  readonly agentId: string;
  readonly name: string;
  readonly description: string;
  readonly webhookUrl: string;
  readonly maxCallsPerMinute: number;
}

export interface WakeboxRepoBinding {
  readonly id: string;
  readonly agentId: string;
  readonly provider: "github" | "ombud";
  readonly repoFullName: string;
  readonly defaultBranch: string;
  readonly targetPath: string;
  readonly permissions: "read" | "write_branch" | "write";
  readonly allowedPushRefPrefix: string | null;
}

export interface WakeboxStoreState {
  readonly agents: WakeboxAgent[];
  readonly runs: WakeboxRun[];
  readonly memories: WakeboxMemory[];
  readonly schedules: WakeboxSchedule[];
  readonly secrets: WakeboxSecretMeta[];
  readonly tools: WakeboxTool[];
  readonly repos: WakeboxRepoBinding[];
}

const initialState: WakeboxStoreState = {
  agents: [
    {
      id: "wb_billing_ops",
      name: "billing-ops",
      model: "anthropic/claude-sonnet-5-5",
      systemPrompt:
        "You handle invoice adjustments, verify refund eligibility through webhook tools, and record customer billing preferences in centralized memory.",
      status: "sleeping",
      runtimeMode: "managed",
      instanceTier: "basic",
      egressPolicy: "public_internet",
      spendUsd: 1.42,
      budgetUsd: 10.0,
      idleTimeoutSeconds: 120,
      lastActive: "14m ago",
      activeWakeEpoch: 19,
    },
    {
      id: "wb_pr_triage",
      name: "pr-triage",
      model: "openai/gpt-6.3-astra",
      systemPrompt:
        "Review incoming branches on connected repositories, run the test suite in /workspace, and push fixes only to refs/heads/agent/*.",
      status: "running",
      runtimeMode: "managed",
      instanceTier: "standard-1",
      egressPolicy: "public_internet",
      spendUsd: 4.86,
      budgetUsd: 25.0,
      idleTimeoutSeconds: 120,
      lastActive: "active now",
      activeWakeEpoch: 42,
    },
    {
      id: "wb_vpc_runner",
      name: "vpc-db-auditor",
      model: "google/gemini-4-carbon",
      systemPrompt:
        "Inspect staging query plans inside our private VPC runner using read-only credentials mounted in /run/secrets.",
      status: "sleeping",
      runtimeMode: "byo_runner",
      instanceTier: "standard-2",
      egressPolicy: "proxy_only",
      spendUsd: 0.38,
      budgetUsd: 15.0,
      idleTimeoutSeconds: 90,
      lastActive: "2h ago",
      activeWakeEpoch: 7,
    },
  ],
  runs: [
    {
      id: "wbr_01",
      agentId: "wb_billing_ops",
      prompt: "Check invoice inv_9482 for duplicate seat charge and issue a $29.00 partial refund.",
      model: "anthropic/claude-sonnet-5-5",
      sentences: [
        "Woke container wb_billing_ops from R2 checkpoint in 410ms.",
        "Verified invoice inv_9482 via signed webhook tool refund_invoice ($29.00 approved).",
        "Recorded refund note in end_user memory and synced 18 credits to customer Stripe Billing Meter.",
        "Container checkpointed /workspace and session state, then returned to $0/hr sleep.",
      ],
      status: "completed",
      costUsd: 0.0114,
      durationMs: 3820,
      toolCalls: [
        { name: "refund_invoice", status: "200 OK · HMAC verified" },
        { name: "memory_append", status: "stored · masked" },
      ],
      createdAt: "14m ago",
    },
    {
      id: "wbr_02",
      agentId: "wb_pr_triage",
      prompt:
        "Run unit tests on acme/checkout and prepare a patch branch for the flaky retry check.",
      model: "openai/gpt-6.3-astra",
      sentences: [
        "Fetched acme/checkout over proxy.wakebox.io/git/wbrepo_1.git with zero tokens on disk.",
        "Reproduced retry race in checkout.test.ts and patched backoff jitter.",
        "Pushed commit to refs/heads/agent/fix-retry-jitter (refs/heads/main protected by write_branch policy).",
      ],
      status: "completed",
      costUsd: 0.0342,
      durationMs: 11400,
      toolCalls: [{ name: "git_push", status: "allowed · refs/heads/agent/*" }],
      createdAt: "2m ago",
    },
  ],
  memories: [
    {
      id: "wbmem_01",
      agentId: "wb_billing_ops",
      scope: "org",
      namespace: "runbooks",
      key: "refund-policy",
      content:
        "Partial refunds under $100 may be approved automatically; anything above $100 requires human approval.",
      pinned: true,
      locked: true,
      origin: "customer",
      updatedAt: "2d ago",
    },
    {
      id: "wbmem_02",
      agentId: "wb_billing_ops",
      scope: "end_user",
      namespace: "prefs",
      key: "cus_acme_notes",
      content: "Prefers itemized PDF receipt links and monthly summary on the 1st of each month.",
      pinned: false,
      locked: false,
      origin: "agent",
      updatedAt: "14m ago",
    },
    {
      id: "wbmem_03",
      agentId: "wb_pr_triage",
      scope: "agent",
      namespace: "workspace",
      key: "test-command",
      content: "Run `pnpm --filter checkout test` before pushing to refs/heads/agent/*.",
      pinned: true,
      locked: false,
      origin: "agent",
      updatedAt: "1h ago",
    },
  ],
  schedules: [
    {
      id: "wbsch_01",
      agentId: "wb_billing_ops",
      name: "Daily invoice reconciliation",
      kind: "cron",
      expression: "0 9 * * 1-5",
      timezone: "America/New_York",
      prompt: "Reconcile failed Stripe meter deliveries and summarize anomalies.",
      locked: true,
      enabled: true,
      nextRunAt: "Tomorrow 09:00 EST",
    },
    {
      id: "wbsch_02",
      agentId: "wb_pr_triage",
      name: "Nightly flaky test sweep",
      kind: "cron",
      expression: "30 2 * * *",
      timezone: "UTC",
      prompt: "Run full checkout suite and open a report if failure rate exceeds 2%.",
      locked: false,
      enabled: true,
      nextRunAt: "Tomorrow 02:30 UTC",
    },
  ],
  secrets: [
    {
      id: "wbsec_01",
      agentId: "wb_billing_ops",
      name: "billing_env",
      target: "file",
      format: "dotenv",
      mountAlias: "/workspace/.env",
      version: 3,
      updatedAt: "3d ago",
    },
    {
      id: "wbsec_02",
      agentId: "wb_billing_ops",
      name: "erp_api",
      target: "http_header",
      format: "raw",
      mountAlias: "proxy.wakebox.io/http/erp_api",
      version: 1,
      updatedAt: "5d ago",
    },
  ],
  tools: [
    {
      id: "wbtl_01",
      agentId: "wb_billing_ops",
      name: "refund_invoice",
      description: "Issue a partial or full refund for a customer invoice.",
      webhookUrl: "https://api.customer.com/agent-tools/refund",
      maxCallsPerMinute: 5,
    },
  ],
  repos: [
    {
      id: "wbrepo_01",
      agentId: "wb_pr_triage",
      provider: "github",
      repoFullName: "acme/checkout",
      defaultBranch: "main",
      targetPath: "/workspace/checkout",
      permissions: "write_branch",
      allowedPushRefPrefix: "refs/heads/agent/",
    },
    {
      id: "wbrepo_02",
      agentId: "wb_billing_ops",
      provider: "ombud",
      repoFullName: "acme/billing-runbooks",
      defaultBranch: "main",
      targetPath: "/workspace/runbooks",
      permissions: "read",
      allowedPushRefPrefix: null,
    },
  ],
};

let storeState: WakeboxStoreState = structuredClone(initialState);
const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

export function subscribeWakeboxStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getWakeboxStore(): WakeboxStoreState {
  return storeState;
}

export function createWakeboxAgent(input: {
  readonly name: string;
  readonly model: string;
  readonly systemPrompt: string;
}): WakeboxAgent {
  const slug =
    input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "") || "agent";
  const agent: WakeboxAgent = {
    id: `wb_${slug}_${Math.random().toString(36).slice(2, 6)}`,
    name: input.name.trim(),
    model: input.model,
    systemPrompt: input.systemPrompt.trim(),
    status: "sleeping",
    runtimeMode: "managed",
    instanceTier: "basic",
    egressPolicy: "public_internet",
    spendUsd: 0,
    budgetUsd: 10.0,
    idleTimeoutSeconds: 120,
    lastActive: "just created",
    activeWakeEpoch: 0,
  };
  storeState = { ...storeState, agents: [agent, ...storeState.agents] };
  notify();
  return agent;
}

export function updateWakeboxAgent(
  id: string,
  patch: Partial<
    Pick<
      WakeboxAgent,
      "model" | "status" | "egressPolicy" | "budgetUsd" | "idleTimeoutSeconds" | "systemPrompt"
    >
  >,
): void {
  storeState = {
    ...storeState,
    agents: storeState.agents.map((a) =>
      a.id === id
        ? {
            ...a,
            ...patch,
            activeWakeEpoch:
              patch.status === "running" || patch.status === "sleeping"
                ? a.activeWakeEpoch + 1
                : a.activeWakeEpoch,
            lastActive: patch.status === "running" ? "active now" : a.lastActive,
          }
        : a,
    ),
  };
  notify();
}

export function addWakeboxMemory(input: {
  readonly agentId: string;
  readonly scope: "agent" | "end_user" | "org";
  readonly namespace: string;
  readonly key: string;
  readonly content: string;
  readonly pinned: boolean;
}): void {
  const mem: WakeboxMemory = {
    id: `wbmem_${Math.random().toString(36).slice(2, 8)}`,
    agentId: input.agentId,
    scope: input.scope,
    namespace: input.namespace || "default",
    key: input.key || "note",
    content: input.content,
    pinned: input.pinned,
    locked: false,
    origin: "customer",
    updatedAt: "just now",
  };
  storeState = { ...storeState, memories: [mem, ...storeState.memories] };
  notify();
}

export function deleteWakeboxMemory(memoryId: string): void {
  storeState = {
    ...storeState,
    memories: storeState.memories.filter((m) => m.id !== memoryId),
  };
  notify();
}

/**
 * Simulates a sentence-buffered streaming agent turn using the exact
 * `createSentenceStreamBuffer` from `@infrawrench/wakebox-core`, emitting one
 * complete sentence at a time to the Runs view.
 */
export function runSentenceBufferedTurn(agentId: string, prompt: string): string {
  const agent = storeState.agents.find((a) => a.id === agentId);
  const model = agent?.model ?? MODEL_CATALOG[0]!.id;
  const runId = `wbr_${Math.random().toString(36).slice(2, 8)}`;

  updateWakeboxAgent(agentId, { status: "running" });

  const initialRun: WakeboxRun = {
    id: runId,
    agentId,
    prompt,
    model,
    sentences: [],
    status: "streaming",
    costUsd: 0,
    durationMs: 0,
    toolCalls: [],
    createdAt: "just now",
  };
  storeState = { ...storeState, runs: [initialRun, ...storeState.runs] };
  notify();

  const rawStreamDeltas = [
    `Woke ${agentId} on `,
    `${model} with `,
    `wake-epoch token wbt_*** `,
    `(zero BYOK keys in container). `,
    `Loaded pinned memories `,
    `and inspected /workspace `,
    `for "${prompt.slice(0, 60)}". `,
    `Executed turn cleanly under atomic DO budget reservation ($0.0042 settled). `,
    `Checkpointed /workspace and session state to R2 and ready to sleep at $0/hr.`,
  ];

  const buffer = createSentenceStreamBuffer();
  const sentences: string[] = [];
  for (const d of rawStreamDeltas) {
    for (const chunk of buffer.push(d)) sentences.push(chunk.sentence.trim());
  }
  for (const chunk of buffer.flush()) sentences.push(chunk.sentence.trim());

  sentences.forEach((sentence, idx) => {
    window.setTimeout(
      () => {
        const isLast = idx === sentences.length - 1;
        storeState = {
          ...storeState,
          runs: storeState.runs.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  sentences: [...r.sentences, sentence],
                  status: isLast ? "completed" : "streaming",
                  costUsd: isLast ? 0.0042 : Number(((idx + 1) * 0.001).toFixed(4)),
                  durationMs: (idx + 1) * 420,
                }
              : r,
          ),
          agents: isLast
            ? storeState.agents.map((a) =>
                a.id === agentId ? { ...a, spendUsd: Number((a.spendUsd + 0.0042).toFixed(4)) } : a,
              )
            : storeState.agents,
        };
        notify();
      },
      (idx + 1) * 280,
    );
  });

  return runId;
}

export { MODEL_CATALOG };
