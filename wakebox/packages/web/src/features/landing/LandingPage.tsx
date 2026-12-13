/**
 * Wakebox (`wakebox.io`) API-first landing page.
 *
 * Mirrors Ombud's calm, hairline-first engineering layout (`max-w-[1080px]`,
 * tight `-0.04em` headline, asymmetric hero, `#000` code surfaces in dark
 * mode) and puts `https://api.wakebox.io/v1` front and center: real HTTP
 * requests (`cURL` / `TypeScript` / `Python`), live sentence-buffered SSE
 * responses, and interactive proxy wire contracts.
 */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { openConsentPrompt } from "@infrawrench/analytics";
import {
  COMPUTE_DOWNRAMP_THRESHOLD_HOURS,
  INSTANCE_TIERS,
  WAKEBOX_PLANS,
} from "@infrawrench/wakebox-core";
import { WakeboxLogo } from "../../components/WakeboxLogo";

type LangTab = "curl" | "ts" | "py";

interface ApiExample {
  readonly id: string;
  readonly method: "POST" | "PATCH" | "PUT" | "GET";
  readonly path: string;
  readonly label: string;
  readonly summary: string;
  readonly responseStatus: string;
  readonly responseHeaders: readonly string[];
  readonly responseBody: string;
  readonly snippets: Record<LangTab, string>;
}

const API_EXAMPLES: ReadonlyArray<ApiExample> = [
  {
    id: "create",
    method: "POST",
    path: "/v1/machines",
    label: "Create machine",
    summary:
      "Provision an addressable machine microVM. Starts asleep at $0/hr with R2 /workspace persistence and atomic budget caps.",
    responseStatus: "201 Created · 42ms",
    responseHeaders: ["content-type: application/json", "cache-control: private, no-store"],
    responseBody: `{
  "id": "wb_billing_ops",
  "status": "sleeping",
  "model": "anthropic/claude-sonnet-5-5",
  "instanceTier": "basic",
  "egressPolicy": "public_internet",
  "budget": { "max24hMicroUsd": 10000000 },
  "sleepPolicy": { "idleTimeoutSeconds": 120, "neverSleep": false },
  "activeWakeEpoch": 0
}`,
    snippets: {
      curl: `curl -X POST https://api.wakebox.io/v1/machines \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "billing-ops",
    "model": "anthropic/claude-sonnet-5-5",
    "systemPrompt": "Handle refunds via webhook tools.",
    "budget": { "max24hMicroUsd": 10000000 },
    "billing": { "stripeCustomerId": "cus_acme_01" }
  }'`,
      ts: `const machine = await wakebox.machines.create({
  name: "billing-ops",
  model: "anthropic/claude-sonnet-5-5",
  systemPrompt: "Handle refunds via webhook tools.",
  budget: { max24hMicroUsd: 10_000_000 },
  billing: { stripeCustomerId: "cus_acme_01" },
});`,
      py: `machine = wakebox.machines.create(
    name="billing-ops",
    model="anthropic/claude-sonnet-5-5",
    system_prompt="Handle refunds via webhook tools.",
    budget={"max24hMicroUsd": 10_000_000},
    billing={"stripeCustomerId": "cus_acme_01"},
)`,
    },
  },
  {
    id: "stream",
    method: "POST",
    path: "/v1/machines/:id/threads/:threadId/messages",
    label: "Run thread turn",
    summary:
      "Wakes the sleeping microVM from R2 in <500ms, replays full thread history, and streams output buffered by sentence.",
    responseStatus: "200 OK · text/event-stream",
    responseHeaders: [
      "content-type: text/event-stream; charset=utf-8",
      "x-wakebox-stream-mode: sentence-buffered",
      "x-wakebox-model: anthropic/claude-sonnet-5-5",
    ],
    responseBody: `event: sentence
data: {"index":0,"sentence":"Confirmed duplicate $29.00 seat charge on inv_9482. ","final":false}

event: sentence
data: {"index":1,"sentence":"Issued $29.00 refund via signed refund_invoice tool. ","final":false}

event: sentence
data: {"index":2,"sentence":"Saved note to memory and synced 14 credits to Stripe.","final":true}

event: usage
data: {"threadId":"wbt_inv_9482","inputTokens":1840,"outputTokens":214,"costMicroUsd":8730}`,
    snippets: {
      curl: `curl -N https://api.wakebox.io/v1/machines/wb_billing_ops/threads/wbt_inv_9482/messages \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Accept: text/event-stream" \\
  -H "Content-Type: application/json" \\
  -d '{
    "prompt": "Refund duplicate charge on inv_9482.",
    "stream": true
  }'`,
      ts: `const stream = await wakebox.machines.threads.messages.stream(
  "wb_billing_ops",
  "wbt_inv_9482",
  { prompt: "Check inv_9482 for a duplicate charge and issue a refund." },
);

for await (const event of stream) {
  if (event.type === "sentence") console.log(event.sentence);
}`,
      py: `with wakebox.machines.threads.messages.stream(
    "wb_billing_ops",
    "wbt_inv_9482",
    prompt="Check inv_9482 for a duplicate charge and issue a refund.",
) as stream:
    for event in stream:
        if event.type == "sentence":
            print(event.sentence)`,
    },
  },
  {
    id: "hotswap",
    method: "PATCH",
    path: "/v1/machines/:id",
    label: "Hot-swap model",
    summary:
      "Switch providers mid-session (Claude -> GPT-6.3 Astra -> Gemini 4) with zero container restart and zero config edits.",
    responseStatus: "200 OK · 19ms",
    responseHeaders: ["content-type: application/json"],
    responseBody: `{
  "id": "wb_billing_ops",
  "status": "running",
  "model": "openai/gpt-6.3-astra",
  "activeWakeEpoch": 20,
  "activeSessionId": "wbs_91c04f"
}`,
    snippets: {
      curl: `curl -X PATCH https://api.wakebox.io/v1/machines/wb_billing_ops \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "model": "openai/gpt-6.3-astra" }'`,
      ts: `await wakebox.machines.update("wb_billing_ops", {
  model: "openai/gpt-6.3-astra",
});`,
      py: `wakebox.machines.update(
    "wb_billing_ops",
    model="openai/gpt-6.3-astra",
)`,
    },
  },
  {
    id: "memories",
    method: "POST",
    path: "/v1/machines/:id/memories",
    label: "Curate memories",
    summary:
      "Read, search, append, or pin centralized Postgres memories without waking a sleeping machine. Pinned items inject automatically.",
    responseStatus: "200 OK · 14ms (machine stayed asleep)",
    responseHeaders: ["content-type: application/json"],
    responseBody: `{
  "id": "wbmem_01",
  "scope": "org",
  "namespace": "runbooks",
  "key": "refund-policy",
  "pinned": true,
  "locked": true,
  "content": "Auto-approve partial refunds under $100; require approval above $100."
}`,
    snippets: {
      curl: `curl -X POST https://api.wakebox.io/v1/machines/wb_billing_ops/memories \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "scope": "org",
    "namespace": "runbooks",
    "key": "refund-policy",
    "pinned": true,
    "locked": true,
    "content": "Auto-approve partial refunds under $100; require approval above $100."
  }'`,
      ts: `await wakebox.memories.upsert("wb_billing_ops", {
  scope: "org",
  namespace: "runbooks",
  key: "refund-policy",
  pinned: true,
  locked: true,
  content: "Auto-approve partial refunds under $100; require approval above $100.",
});`,
      py: `wakebox.memories.upsert(
    "wb_billing_ops",
    scope="org",
    namespace="runbooks",
    key="refund-policy",
    pinned=True,
    locked=True,
    content="Auto-approve partial refunds under $100; require approval above $100.",
)`,
    },
  },
  {
    id: "connect",
    method: "POST",
    path: "/v1/connect-sessions",
    label: "Git Connect",
    summary:
      "Mint a white-labeled GitHub or Ombud popup session on your custom domain. Git tokens never enter containers.",
    responseStatus: "200 OK · 28ms",
    responseHeaders: ["content-type: application/json"],
    responseBody: `{
  "id": "wbcs_019b4ca2",
  "url": "https://connect.acme.dev/s/wbcs_019b4ca2",
  "permissions": "write_branch",
  "allowedPushRefPrefix": "refs/heads/agent/",
  "expiresAt": "2026-12-12T15:40:00Z"
}`,
    snippets: {
      curl: `curl -X POST https://api.wakebox.io/v1/connect-sessions \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "machineId": "wb_billing_ops",
    "endUserId": "usr_acme_42",
    "providers": ["github", "ombud"],
    "permissions": "write_branch",
    "allowedPushRefPrefix": "refs/heads/agent/"
  }'`,
      ts: `const session = await wakebox.connectSessions.create({
  machineId: "wb_billing_ops",
  endUserId: "usr_acme_42",
  providers: ["github", "ombud"],
  permissions: "write_branch",
  allowedPushRefPrefix: "refs/heads/agent/",
});`,
      py: `session = wakebox.connect_sessions.create(
    machine_id="wb_billing_ops",
    end_user_id="usr_acme_42",
    providers=["github", "ombud"],
    permissions="write_branch",
    allowed_push_ref_prefix="refs/heads/agent/",
)`,
    },
  },
];

type ProxyPrimitiveId = "budget" | "mcp" | "git" | "stripe";

interface ProxyPrimitive {
  readonly id: ProxyPrimitiveId;
  readonly title: string;
  readonly route: string;
  readonly description: string;
  readonly wireHeading: string;
  readonly wireContent: string;
}

const PROXY_PRIMITIVES: ReadonlyArray<ProxyPrimitive> = [
  {
    id: "budget",
    title: "Atomic Budget & Loop Breaker",
    route: "AgentContainerDO SQLite · inline pre-flight",
    description:
      "Reserves worst-case turn cost before forwarding upstream, settles exact token usage on stream end, and hard-stops runaway loops with HTTP 402.",
    wireHeading: "HTTP/1.1 402 Payment Required",
    wireContent: `{
  "error": "Budget cap exceeded for 24h window (10042000 > 10000000 micro-USD)",
  "code": "budget_exceeded",
  "machineStatus": "paused_budget",
  "wakeEpochRevoked": 20
}`,
  },
  {
    id: "mcp",
    title: "Signed Webhook MCP Tools",
    route: "POST proxy.wakebox.io/mcp -> customer webhook",
    description:
      "Validates tool arguments against JSON Schema, blocks private/metadata IPs with SSRF guards, signs requests with HMAC-SHA256, and masks secrets from output.",
    wireHeading: "Outbound signed webhook POST",
    wireContent: `POST /machine-tools/refund HTTP/1.1
Host: api.customer.com
Authorization: Bearer <decrypted-from-sec_vault>
X-Wakebox-Machine-Id: wb_billing_ops
X-Wakebox-Timestamp: 1797086400
X-Wakebox-Signature: t=1797086400,v1=9f4a8e2c7d...

{"tool":"refund_invoice","arguments":{"invoiceId":"inv_9482","amountCents":2900}}`,
  },
  {
    id: "git",
    title: "Git Smart HTTP Credential Proxy",
    route: "proxy.wakebox.io/git/:bindingId.git",
    description:
      "Enforces a single-repo allowlist and parses git-receive-pack pkt-lines to block pushes to main, tags, or deletes in write_branch mode.",
    wireHeading: "HTTP/1.1 403 Forbidden (protected ref)",
    wireContent: `POST /git/wbrepo_01.git/git-receive-pack
Authorization: Basic x-wakebox-token:wbt_wb_pr_triage.42...

<- 403 Forbidden
{
  "error": "Ref \\"refs/heads/main\\" is outside allowed prefix \\"refs/heads/agent/\\"",
  "code": "git_ref_forbidden"
}`,
  },
  {
    id: "stripe",
    title: "Live Customer Stripe Metering",
    route: "wakebox-stripe-meters -> api.stripe.com",
    description:
      "Carries exact BigInt sub-credit remainders in DO SQLite across tiny LLM calls and flushes idempotent sm_<outboxId> events into your own Stripe Billing Meters.",
    wireHeading: "POST /v1/billing/meter_events",
    wireContent: `Authorization: Bearer rk_live_...
Idempotency-Key: sm_out_019b4c9e

event_name=ai_credits
identifier=sm_out_019b4c9e
payload[stripe_customer_id]=cus_acme_01
payload[value]=14
payload[model]=openai/gpt-6.3-astra`,
  },
];

interface CoreRouteSpec {
  readonly id: string;
  readonly method: "POST" | "PATCH" | "PUT" | "GET" | "DELETE";
  readonly path: string;
  readonly specPath: string;
  readonly purpose: string;
  readonly details: string;
  readonly auth: string;
  readonly params?: ReadonlyArray<{ readonly name: string; readonly description: string }>;
  readonly requestBody: string;
  readonly responseStatus: string;
  readonly responseBody: string;
  readonly curl: string;
}

const CORE_ROUTES: ReadonlyArray<CoreRouteSpec> = [
  {
    id: "create-machine",
    method: "POST",
    path: "/v1/machines",
    specPath: "/v1/machines",
    purpose: "Create an addressable machine container (managed or BYO runner)",
    details:
      "Provisions a durable machine identity backed by a Cloudflare Container (or enrolled wakebox-runner). Starts sleeping at $0/hr with R2 workspace snapshots, optional neverSleep always-on mode, and atomic micro-USD spend caps.",
    auth: "Bearer wbk_... or session cookie",
    requestBody: `{
  "name": "billing-ops",
  "model": "anthropic/claude-sonnet-5-5",
  "systemPrompt": "Handle refunds via signed webhook tools.",
  "instanceTier": "basic",
  "egressPolicy": "public_internet",
  "sleepPolicy": {
    "idleTimeoutSeconds": 120,
    "checkpointIntervalSeconds": 300,
    "neverSleep": false
  },
  "budget": { "max24hMicroUsd": 10000000 },
  "billing": { "stripeCustomerId": "cus_acme_01" }
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "id": "wb_billing_ops",
  "name": "billing-ops",
  "runtimeMode": "managed",
  "instanceTier": "basic",
  "model": "anthropic/claude-sonnet-5-5",
  "status": "sleeping",
  "activeWakeEpoch": 0,
  "sleepPolicy": {
    "idleTimeoutSeconds": 120,
    "checkpointIntervalSeconds": 300,
    "neverSleep": false
  },
  "budget": { "max24hMicroUsd": 10000000 }
}`,
    curl: `curl -X POST https://api.wakebox.io/v1/machines \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"billing-ops","model":"anthropic/claude-sonnet-5-5","budget":{"max24hMicroUsd":10000000}}'`,
  },
  {
    id: "create-thread",
    method: "POST",
    path: "/v1/machines/:id/threads",
    specPath: "/v1/machines/{id}/threads",
    purpose: "Create an isolated conversation thread inside a machine",
    details:
      "Creates a persistent multi-turn thread sharing the machine's /workspace filesystem and tools while keeping its own conversation history and optional per-thread model or system prompt override.",
    auth: "Bearer wbk_... or session cookie",
    params: [{ name: "id", description: "Machine identifier (e.g. wb_billing_ops)" }],
    requestBody: `{
  "title": "Invoice #9482 refund triage",
  "modelOverride": "anthropic/claude-sonnet-5-5",
  "metadata": { "ticketId": "sup_9482" }
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "id": "wbt_019b4c9d",
  "machineId": "wb_billing_ops",
  "title": "Invoice #9482 refund triage",
  "status": "active",
  "modelOverride": "anthropic/claude-sonnet-5-5",
  "messageCount": 0
}`,
    curl: `curl -X POST https://api.wakebox.io/v1/machines/wb_billing_ops/threads \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"Invoice #9482 refund triage"}'`,
  },
  {
    id: "send-thread-message",
    method: "POST",
    path: "/v1/machines/:id/threads/:threadId/messages",
    specPath: "/v1/machines/{id}/threads/{threadId}/messages",
    purpose: "Wake machine and run a multi-turn message inside a thread",
    details:
      "Automatically wakes a sleeping machine, replays full prior turns in the thread, executes tools inside the container with atomic budget reservation, and returns the completed MachineRun record (or SSE stream).",
    auth: "Bearer wbk_... or session cookie",
    params: [
      { name: "id", description: "Machine identifier (e.g. wb_billing_ops)" },
      { name: "threadId", description: "Thread identifier (e.g. wbt_019b4c9d)" },
    ],
    requestBody: `{
  "prompt": "Summarize failed invoices from the last 24h and draft refund items.",
  "model": "anthropic/claude-sonnet-5-5",
  "maxCostMicroUsd": 250000,
  "stream": false
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "id": "wbr_019b4c9e2a",
  "machineId": "wb_billing_ops",
  "threadId": "wbt_019b4c9d",
  "trigger": "api",
  "model": "anthropic/claude-sonnet-5-5",
  "status": "completed",
  "outputText": "Found 2 failed invoices totaling $58.00...",
  "inputTokens": 1840,
  "outputTokens": 412,
  "costMicroUsd": 9860,
  "computeActiveMs": 1420
}`,
    curl: `curl -X POST https://api.wakebox.io/v1/machines/wb_billing_ops/threads/wbt_019b4c9d/messages \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"prompt":"Summarize failed invoices from the last 24h."}'`,
  },
  {
    id: "update-machine",
    method: "PATCH",
    path: "/v1/machines/:id",
    specPath: "/v1/machines/{id}",
    purpose: "Hot-swap model, prompt, tools, tier, budget, or egress with zero restart",
    details:
      "Updates machine configuration immediately in Postgres and pushes new policy limits into the AgentContainerDO without killing an active container or interrupting its /workspace.",
    auth: "Bearer wbk_... or session cookie",
    params: [{ name: "id", description: "Machine identifier (e.g. wb_billing_ops)" }],
    requestBody: `{
  "model": "openai/gpt-6.3-astra",
  "egressPolicy": "proxy_only",
  "sleepPolicy": {
    "idleTimeoutSeconds": 300,
    "checkpointIntervalSeconds": 300,
    "neverSleep": true
  },
  "budget": { "max24hMicroUsd": 25000000 }
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "id": "wb_billing_ops",
  "model": "openai/gpt-6.3-astra",
  "egressPolicy": "proxy_only",
  "status": "sleeping",
  "sleepPolicy": {
    "idleTimeoutSeconds": 300,
    "checkpointIntervalSeconds": 300,
    "neverSleep": true
  },
  "budget": { "max24hMicroUsd": 25000000 }
}`,
    curl: `curl -X PATCH https://api.wakebox.io/v1/machines/wb_billing_ops \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"openai/gpt-6.3-astra","sleepPolicy":{"idleTimeoutSeconds":300,"checkpointIntervalSeconds":300,"neverSleep":true}}'`,
  },
  {
    id: "put-secret",
    method: "PUT",
    path: "/v1/machines/:id/secrets/:name",
    specPath: "/v1/machines/{id}/secrets/{name}",
    purpose: "Hydrate or live-rotate RAM-only /run/secrets tmpfs or http_header proxy",
    details:
      "Encrypts write-only secret material with AES-256-GCM. Mount as a RAM-only /run/secrets file, container env var, or host-bound http_header injected exclusively by proxy.wakebox.io so raw credentials never enter container memory.",
    auth: "Bearer wbk_... or session cookie",
    params: [
      { name: "id", description: "Machine identifier" },
      { name: "name", description: "Secret name (e.g. stripe_key or internal_api)" },
    ],
    requestBody: `{
  "target": "http_header",
  "format": "raw",
  "value": "Bearer sk_internal_98a7bc...",
  "httpHostAllowlist": "api.customer.com",
  "httpHeaderName": "Authorization",
  "ttlSeconds": 86400
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "id": "wbs_019b4c9f",
  "machineId": "wb_billing_ops",
  "name": "internal_api",
  "target": "http_header",
  "format": "raw",
  "httpHostAllowlist": "api.customer.com",
  "httpHeaderName": "Authorization",
  "version": 1,
  "expiresAt": "2026-12-13T17:00:00.000Z"
}`,
    curl: `curl -X PUT https://api.wakebox.io/v1/machines/wb_billing_ops/secrets/internal_api \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"target":"http_header","value":"Bearer sk_internal_...","httpHostAllowlist":"api.customer.com","httpHeaderName":"Authorization"}'`,
  },
  {
    id: "upsert-memory",
    method: "POST",
    path: "/v1/machines/:id/memories",
    specPath: "/v1/machines/{id}/memories",
    purpose: "Upsert, search, append, or pin centralized Postgres memories while asleep",
    details:
      "Writes org, end_user, or machine-scoped memories directly to centralized Postgres without waking the container. Pinned memories are injected into the next turn; keyed writes perform idempotent upserts.",
    auth: "Bearer wbk_... or session cookie",
    params: [{ name: "id", description: "Machine identifier" }],
    requestBody: `{
  "key": "refund-policy",
  "scope": "machine",
  "namespace": "policies",
  "content": "Auto-approve duplicate charge refunds under $50; escalate all others.",
  "tags": ["billing", "policy"],
  "pinned": true,
  "locked": true
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "id": "wbm_019b4ca0",
  "scope": "machine",
  "machineId": "wb_billing_ops",
  "namespace": "policies",
  "key": "refund-policy",
  "content": "Auto-approve duplicate charge refunds under $50; escalate all others.",
  "tags": ["billing", "policy"],
  "pinned": true,
  "locked": true,
  "origin": "customer"
}`,
    curl: `curl -X POST https://api.wakebox.io/v1/machines/wb_billing_ops/memories \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"key":"refund-policy","content":"Auto-approve duplicate charge refunds under $50.","pinned":true}'`,
  },
  {
    id: "create-schedule",
    method: "POST",
    path: "/v1/machines/:id/schedules",
    specPath: "/v1/machines/{id}/schedules",
    purpose: "Register timezone-aware cron or one-shot Durable Object Alarm",
    details:
      "Schedules recurring cron jobs or one-shot delayed runs directly on the machine's Durable Object Alarm. Wakes the container only when due, respects overlapPolicy, and enforces per-run cost limits.",
    auth: "Bearer wbk_... or session cookie",
    params: [{ name: "id", description: "Machine identifier" }],
    requestBody: `{
  "name": "daily-reconcile",
  "kind": "cron",
  "cronExpression": "0 8 * * 1-5",
  "timezone": "America/New_York",
  "prompt": "Reconcile Stripe payouts against open support tickets.",
  "maxCostMicroUsd": 500000,
  "sessionMode": "reuse_schedule_session",
  "overlapPolicy": "skip"
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "id": "wbsch_019b4ca1",
  "machineId": "wb_billing_ops",
  "name": "daily-reconcile",
  "kind": "cron",
  "cronExpression": "0 8 * * 1-5",
  "timezone": "America/New_York",
  "enabled": true,
  "origin": "customer",
  "nextRunAt": "2026-12-14T13:00:00.000Z"
}`,
    curl: `curl -X POST https://api.wakebox.io/v1/machines/wb_billing_ops/schedules \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"daily-reconcile","kind":"cron","cronExpression":"0 8 * * 1-5","timezone":"America/New_York","prompt":"Reconcile Stripe payouts."}'`,
  },
  {
    id: "create-connect-session",
    method: "POST",
    path: "/v1/connect-sessions",
    specPath: "/v1/connect-sessions",
    purpose: "Launch White-Label Git Connect popup (GitHub App + Ombud OAuth 2.1)",
    details:
      "Returns a short-lived hosted or custom-domain URL where your end user selects a single repository and grants scoped read or branch-prefixed push permissions without ever exposing their OAuth token to the container.",
    auth: "Bearer wbk_... or session cookie",
    requestBody: `{
  "machineId": "wb_billing_ops",
  "endUserId": "usr_acme_42",
  "providers": ["github", "ombud"],
  "permissions": "write_branch",
  "allowedPushRefPrefix": "refs/heads/agent/",
  "returnUrl": "https://app.acme.com/settings/git"
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "id": "wbcs_019b4ca2",
  "machineId": "wb_billing_ops",
  "endUserId": "usr_acme_42",
  "providers": ["github", "ombud"],
  "permissions": "write_branch",
  "allowedPushRefPrefix": "refs/heads/agent/",
  "status": "pending",
  "url": "https://connect.wakebox.io/s/wbcs_019b4ca2",
  "expiresAt": "2026-12-12T18:00:00.000Z"
}`,
    curl: `curl -X POST https://api.wakebox.io/v1/connect-sessions \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"machineId":"wb_billing_ops","endUserId":"usr_acme_42","providers":["github"],"permissions":"write_branch","allowedPushRefPrefix":"refs/heads/agent/"}'`,
  },
  {
    id: "put-stripe-integration",
    method: "PUT",
    path: "/v1/billing-integrations/stripe",
    specPath: "/v1/billing-integrations/stripe",
    purpose: "Connect restricted Stripe key for live B2B2C Billing Meter sync",
    details:
      "Stores an encrypted Restricted Stripe API key (rk_live_... or rk_test_...) with billing_meter_events write access so Wakebox can flush idempotent usage events into your own Stripe Billing Meters.",
    auth: "Bearer wbk_... or session cookie",
    requestBody: `{
  "apiKey": "rk_live_51N...",
  "deliveryMode": "v1_events",
  "enabled": true
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "configured": true,
  "keyHint": "rk_live_...9a4f",
  "mode": "live",
  "deliveryMode": "v1_events",
  "enabled": true,
  "lastVerifiedAt": "2026-12-12T17:30:00.000Z",
  "lastError": null
}`,
    curl: `curl -X PUT https://api.wakebox.io/v1/billing-integrations/stripe \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"apiKey":"rk_live_...","deliveryMode":"v1_events","enabled":true}'`,
  },
  {
    id: "create-runner-token",
    method: "POST",
    path: "/v1/runners/tokens",
    specPath: "/v1/runners/tokens",
    purpose: "Enroll a self-hosted wakebox-runner in your VPC or Kubernetes ($0 compute)",
    details:
      "Mints a one-time enrollment token (wbr_...) for running wakebox-runner on your own Firecracker or OCI nodes. Machines pinned to runtimeMode: byo_runner keep all control-plane features with $0 managed compute.",
    auth: "Bearer wbk_... or session cookie",
    requestBody: `{
  "name": "us-east-k8s-pool-1"
}`,
    responseStatus: "200 OK",
    responseBody: `{
  "runner": {
    "id": "wbrn_019b4ca3",
    "name": "us-east-k8s-pool-1",
    "tokenPrefix": "wbr_7f9a21c4",
    "status": "pending",
    "lastSeenAt": null,
    "capacity": null
  },
  "enrollmentToken": "wbr_7f9a21c4e08b..."
}`,
    curl: `curl -X POST https://api.wakebox.io/v1/runners/tokens \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"us-east-k8s-pool-1"}'`,
  },
];

function methodColor(method: string): string {
  switch (method) {
    case "POST":
      return "text-emerald-600 dark:text-emerald-400";
    case "PATCH":
    case "PUT":
      return "text-amber-600 dark:text-amber-300";
    case "DELETE":
      return "text-rose-600 dark:text-rose-400";
    default:
      return "text-on-surface-secondary";
  }
}

export function LandingPage() {
  const [selectedExampleId, setSelectedExampleId] = useState(API_EXAMPLES[0]!.id);
  const [lang, setLang] = useState<LangTab>("curl");
  const [copied, setCopied] = useState(false);
  const [activeProxyId, setActiveProxyId] = useState<ProxyPrimitiveId>("budget");
  const [expandedRouteIds, setExpandedRouteIds] = useState<ReadonlySet<string>>(() => new Set());
  const [copiedRouteId, setCopiedRouteId] = useState<string | null>(null);

  const example = API_EXAMPLES.find((e) => e.id === selectedExampleId) ?? API_EXAMPLES[0]!;
  const proxy = PROXY_PRIMITIVES.find((p) => p.id === activeProxyId) ?? PROXY_PRIMITIVES[0]!;

  const allRoutesExpanded = expandedRouteIds.size === CORE_ROUTES.length;

  const toggleRoute = (id: string) => {
    setExpandedRouteIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllRoutes = () => {
    if (allRoutesExpanded) {
      setExpandedRouteIds(new Set());
    } else {
      setExpandedRouteIds(new Set(CORE_ROUTES.map((r) => r.id)));
    }
  };

  const handleCopyRouteCurl = (route: CoreRouteSpec) => {
    void navigator.clipboard?.writeText(route.curl).then(() => {
      setCopiedRouteId(route.id);
      window.setTimeout(() => {
        setCopiedRouteId((curr) => (curr === route.id ? null : curr));
      }, 1600);
    });
  };

  const handleCopy = () => {
    void navigator.clipboard?.writeText(example.snippets[lang]).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface-raised text-on-surface">
      {/* Header matching Ombud's calm sticky bar */}
      <header className="sticky top-0 z-30 border-b border-border bg-surface-raised/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1080px] items-center justify-between gap-4 px-5 md:px-6">
          <div className="flex items-center gap-2.5">
            <Link to="/" className="flex items-center gap-2.5 text-on-surface no-underline">
              <WakeboxLogo size={24} />
              <span className="text-[15px] font-semibold tracking-tight">Wakebox</span>
            </Link>
            <a
              href="https://infrawrench.com"
              target="_blank"
              rel="noopener noreferrer"
              className="hidden rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-on-surface-muted hover:text-on-surface sm:inline-flex"
            >
              by Infrawrench
            </a>
          </div>

          <nav aria-label="Primary" className="flex items-center gap-5 text-[13.5px]">
            <a href="#api" className="hidden text-on-surface-muted hover:text-on-surface sm:inline">
              API
            </a>
            <Link
              to="/docs"
              className="hidden text-on-surface-muted hover:text-on-surface sm:inline"
            >
              API Spec
            </Link>
            <a
              href="#proxy"
              className="hidden text-on-surface-muted hover:text-on-surface sm:inline"
            >
              Proxy
            </a>
            <a
              href="#pricing"
              className="hidden text-on-surface-muted hover:text-on-surface sm:inline"
            >
              Pricing
            </a>
            <Link
              to="/machines"
              className="hidden text-on-surface-muted hover:text-on-surface sm:inline"
            >
              Dashboard
            </Link>
            <Link
              to="/machines/new"
              className="inline-flex h-8 items-center rounded-md bg-on-surface px-3 text-xs font-medium text-surface-raised hover:opacity-90"
            >
              Create machine
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1080px] flex-1 px-5 md:px-6">
        {/* Asymmetric Hero (no green dot pill) */}
        <section className="pt-14 pb-14 md:pt-20 md:pb-16">
          <div className="grid items-end gap-8 lg:grid-cols-[1.08fr_0.92fr] lg:gap-10">
            <h1 className="text-balance text-4xl leading-[1.06] font-semibold tracking-[-0.04em] text-on-surface sm:text-[42px] md:text-[46px]">
              An API for agent machines that sleep at&nbsp;$0
            </h1>
            <div>
              <p className="text-[15px] leading-relaxed text-on-surface-muted">
                Give every customer in your app their own isolated machine with persistent threads
                behind{" "}
                <code className="font-mono text-[13px] text-on-surface">api.wakebox.io/v1</code>.
                Enforce per-user spend caps, let end users connect repos under your own brand,
                stream sentence-buffered replies, and pass usage straight into your Stripe Billing
                Meters with zero idle compute when they are away.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                <Link
                  to="/machines/new"
                  className="inline-flex h-9 items-center rounded-lg bg-emerald-600 px-4 text-[13px] font-medium text-white hover:bg-emerald-700"
                >
                  Create a machine
                </Link>
                <Link
                  to="/machines"
                  className="inline-flex h-9 items-center rounded-lg border border-border bg-surface-raised px-4 text-[13px] font-medium text-on-surface hover:bg-surface-sunken"
                >
                  Open dashboard
                </Link>
                <a
                  href="#endpoints"
                  className="inline-flex h-9 items-center rounded-lg px-3 text-[13px] font-medium text-on-surface-muted hover:text-on-surface"
                >
                  Endpoint reference →
                </a>
              </div>
            </div>
          </div>

          {/* Interactive API Workbench Stage */}
          <div
            id="api"
            className="mt-10 overflow-hidden rounded-xl border border-border bg-surface"
          >
            {/* Endpoint Rail */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-raised px-3 py-2">
              <div
                className="flex flex-wrap items-center gap-1"
                role="tablist"
                aria-label="API examples"
              >
                {API_EXAMPLES.map((item) => {
                  const active = item.id === example.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        setSelectedExampleId(item.id);
                        setCopied(false);
                      }}
                      className={`rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                        active
                          ? "bg-surface-sunken font-medium text-on-surface ring-1 ring-border"
                          : "text-on-surface-muted hover:text-on-surface"
                      }`}
                    >
                      <span
                        className={`mr-1.5 font-mono text-[10.5px] font-semibold ${methodColor(item.method)}`}
                      >
                        {item.method}
                      </span>
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1">
                {(
                  [
                    ["curl", "cURL"],
                    ["ts", "TypeScript"],
                    ["py", "Python"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setLang(id);
                      setCopied(false);
                    }}
                    className={`rounded px-2 py-1 text-[11px] font-medium ${
                      lang === id
                        ? "bg-surface-sunken text-on-surface ring-1 ring-border"
                        : "text-on-surface-muted hover:text-on-surface"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Endpoint description bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`font-mono text-[11px] font-semibold ${methodColor(example.method)}`}
                >
                  {example.method}
                </span>
                <code className="font-mono text-xs text-on-surface">
                  https://api.wakebox.io{example.path}
                </code>
              </div>
              <span className="text-on-surface-muted">{example.summary}</span>
            </div>

            {/* Split Request + Live Response */}
            <div className="grid divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
              <div className="flex flex-col">
                <div className="flex items-center justify-between border-b border-border px-4 py-2 text-[11px] text-on-surface-muted">
                  <span>Request</span>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="rounded border border-border px-2 py-0.5 text-[11px] text-on-surface-secondary hover:bg-surface-sunken hover:text-on-surface"
                  >
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="code-surface m-0 flex-1 overflow-x-auto p-4 font-mono text-[11.5px] leading-relaxed text-on-surface">
                  <code>{example.snippets[lang]}</code>
                </pre>
              </div>

              <div className="flex flex-col">
                <div className="flex items-center justify-between border-b border-border px-4 py-2 text-[11px] text-on-surface-muted">
                  <span>Response</span>
                  <span className="font-mono text-emerald-600 dark:text-emerald-400">
                    {example.responseStatus}
                  </span>
                </div>
                <div className="code-surface flex-1 overflow-x-auto p-4 font-mono text-[11.5px] leading-relaxed">
                  <div className="mb-3 space-y-0.5 border-b border-border/60 pb-2 text-[10.5px] text-on-surface-muted">
                    {example.responseHeaders.map((h) => (
                      <div key={h}>{h}</div>
                    ))}
                  </div>
                  <pre className="m-0 whitespace-pre-wrap break-words text-on-surface">
                    <code>{example.responseBody}</code>
                  </pre>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Built into proxy.wakebox.io: Split Wire Showcase */}
        <section id="proxy" className="border-t border-border py-14 md:py-16">
          <div className="grid gap-8 lg:grid-cols-[0.95fr_1.05fr] lg:items-start">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight text-on-surface sm:text-[26px]">
                Zero platform secrets inside the container
              </h2>
              <p className="mt-2.5 text-sm leading-relaxed text-on-surface-muted">
                LLM API keys, webhook auth headers, Git tokens, and customer Stripe keys stay in{" "}
                <code className="font-mono text-xs text-on-surface">proxy.wakebox.io</code>. Each
                waking microVM receives only a wake-epoch{" "}
                <code className="font-mono text-xs text-on-surface">wbt_...</code> token that is
                revoked the moment it sleeps.
              </p>

              <div className="mt-6 divide-y divide-border rounded-lg border border-border">
                {PROXY_PRIMITIVES.map((item) => {
                  const active = item.id === proxy.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveProxyId(item.id)}
                      className={`block w-full px-4 py-3 text-left transition-colors ${
                        active ? "bg-surface-sunken" : "hover:bg-surface-sunken/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-on-surface">{item.title}</span>
                        <span className="font-mono text-[10.5px] text-on-surface-muted">
                          {item.route}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-on-surface-secondary">
                        {item.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-border bg-surface">
              <div className="flex items-center justify-between border-b border-border px-4 py-2.5 text-xs">
                <span className="font-medium text-on-surface">{proxy.title}</span>
                <span className="font-mono text-[11px] text-on-surface-muted">
                  {proxy.wireHeading}
                </span>
              </div>
              <pre className="code-surface m-0 overflow-x-auto whitespace-pre-wrap break-words p-5 font-mono text-xs leading-relaxed text-on-surface">
                <code>{proxy.wireContent}</code>
              </pre>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-[11px] text-on-surface-muted">
                <span>
                  Runs on Cloudflare Containers by default, or self-hosted via wakebox-runner.
                </span>
                <Link to="/docs" className="font-medium text-on-surface hover:underline">
                  Explore full API spec →
                </Link>
              </div>
            </div>
          </div>
        </section>

        {/* Core REST API Surface (Expandable) */}
        <section id="endpoints" className="border-t border-border py-14 md:py-16">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="text-xl font-semibold tracking-tight text-on-surface">
                REST API surface
              </h2>
              <p className="mt-1 text-xs text-on-surface-muted">
                Defined as an Effect HttpApi contract with live OpenAPI 3.1, TypeScript, and Python
                SDKs. Click any endpoint to inspect request and response payloads.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-mono text-on-surface-muted">
                Base URL: https://api.wakebox.io/v1
              </span>
              <span className="text-border" aria-hidden="true">
                ·
              </span>
              <Link
                to="/docs"
                className="font-medium text-on-surface underline-offset-4 hover:underline"
              >
                Full API spec →
              </Link>
              <a
                href="https://api.wakebox.io/v1/openapi.json"
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-md border border-border bg-surface px-2.5 py-1 font-mono text-[11px] text-on-surface-secondary no-underline hover:bg-surface-sunken hover:text-on-surface"
              >
                OpenAPI 3.1 JSON ↗
              </a>
              <button
                type="button"
                onClick={toggleAllRoutes}
                className="cursor-pointer rounded-md border border-border bg-transparent px-2.5 py-1 text-[11px] font-medium text-on-surface-muted hover:bg-surface-sunken hover:text-on-surface"
              >
                {allRoutesExpanded ? "Collapse all" : "Expand all"}
              </button>
            </div>
          </div>

          <div className="mt-5 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {CORE_ROUTES.map((r) => {
              const isExpanded = expandedRouteIds.has(r.id);
              const routeHash = `${r.method.toLowerCase()}-${r.specPath.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "")}`;
              return (
                <div key={r.id}>
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={`route-panel-${r.id}`}
                    onClick={() => toggleRoute(r.id)}
                    className="grid w-full cursor-pointer grid-cols-[4.25rem_minmax(0,1fr)_auto] items-center gap-3 bg-transparent px-4 py-3 text-left text-xs transition-colors hover:bg-surface-sunken/40 md:grid-cols-[4.5rem_17rem_minmax(0,1fr)_auto]"
                  >
                    <span className={`font-mono font-semibold ${methodColor(r.method)}`}>
                      {r.method}
                    </span>
                    <span className="truncate font-mono text-on-surface">{r.path}</span>
                    <span className="col-span-2 text-on-surface-secondary md:col-span-1">
                      {r.purpose}
                    </span>
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                      className={`shrink-0 text-on-surface-muted transition-transform duration-150 ${
                        isExpanded ? "rotate-90 text-on-surface" : ""
                      }`}
                    >
                      <path
                        d="M6 3.5L10.5 8L6 12.5"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>

                  {isExpanded ? (
                    <div
                      id={`route-panel-${r.id}`}
                      className="border-t border-border bg-surface-inset/50 px-4 py-4 md:px-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <p className="max-w-2xl text-xs leading-relaxed text-on-surface-secondary">
                          {r.details}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-on-surface-muted">
                            Auth: {r.auth}
                          </span>
                          <Link
                            to="/docs"
                            hash={routeHash}
                            className="font-medium text-on-surface hover:underline"
                          >
                            View in full spec →
                          </Link>
                        </div>
                      </div>

                      {r.params && r.params.length > 0 ? (
                        <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
                          {r.params.map((p) => (
                            <span
                              key={p.name}
                              className="inline-flex items-center gap-1.5 rounded border border-border bg-surface px-2 py-0.5 text-on-surface-secondary"
                            >
                              <code className="font-mono text-on-surface">:{p.name}</code>
                              <span className="text-on-surface-muted">{p.description}</span>
                            </span>
                          ))}
                        </div>
                      ) : null}

                      <div className="mt-4 grid gap-3 lg:grid-cols-2">
                        <div className="overflow-hidden rounded-lg border border-border bg-surface">
                          <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] text-on-surface-muted">
                            <span className="font-medium text-on-surface-secondary">
                              Request payload
                            </span>
                            <span className="font-mono">application/json</span>
                          </div>
                          <pre className="code-surface m-0 overflow-x-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-on-surface">
                            <code>{r.requestBody}</code>
                          </pre>
                        </div>

                        <div className="overflow-hidden rounded-lg border border-border bg-surface">
                          <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] text-on-surface-muted">
                            <span className="font-medium text-on-surface-secondary">Response</span>
                            <span className="font-mono text-emerald-600 dark:text-emerald-400">
                              {r.responseStatus}
                            </span>
                          </div>
                          <pre className="code-surface m-0 overflow-x-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-on-surface">
                            <code>{r.responseBody}</code>
                          </pre>
                        </div>
                      </div>

                      <div className="mt-3 overflow-hidden rounded-lg border border-border bg-surface">
                        <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] text-on-surface-muted">
                          <span className="font-mono">cURL</span>
                          <button
                            type="button"
                            onClick={() => handleCopyRouteCurl(r)}
                            className="cursor-pointer rounded border border-border bg-transparent px-2 py-0.5 text-[11px] text-on-surface-muted hover:text-on-surface"
                          >
                            {copiedRouteId === r.id ? "Copied" : "Copy"}
                          </button>
                        </div>
                        <pre className="code-surface m-0 overflow-x-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-on-surface">
                          <code>{r.curl}</code>
                        </pre>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>

        {/* Pricing */}
        <section id="pricing" className="border-t border-border py-14 md:py-16">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-on-surface">
              Usage-based pricing. Unlimited team seats.
            </h2>
            <p className="mt-1 text-xs text-on-surface-muted">
              0% markup on BYOK LLM tokens. $2.00 / machine / month after free included machines.
              Managed compute powered by Cloudflare Containers, billed only while awake ($0 while
              sleeping) with an automatic volume down-ramp after {COMPUTE_DOWNRAMP_THRESHOLD_HOURS}{" "}
              hours/month, or $0 compute when self-hosting via wakebox-runner.
            </p>
          </div>

          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {WAKEBOX_PLANS.map((plan) => (
              <div
                key={plan.id}
                className="flex flex-col justify-between rounded-lg border border-border p-5"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-on-surface">{plan.name}</h3>
                    <span className="text-[11px] text-on-surface-muted">Unlimited seats</span>
                  </div>
                  <p className="mt-2 text-2xl font-semibold text-on-surface">
                    {plan.monthlyBaseUsd === null ? "Custom" : `$${plan.monthlyBaseUsd}`}
                    {plan.monthlyBaseUsd !== null ? (
                      <span className="text-xs font-normal text-on-surface-muted"> / mo</span>
                    ) : null}
                  </p>
                  <ul className="mt-4 space-y-1.5 text-xs text-on-surface-secondary">
                    <li>{plan.includedMachines} machines included ($2/machine/mo thereafter)</li>
                    {plan.includedUsageCreditUsd > 0 ? (
                      <li>Includes ${plan.includedUsageCreditUsd}/mo usage credit</li>
                    ) : null}
                    <li>
                      {plan.whiteLabelGitConnect
                        ? "White-Label Git Connect & custom domains"
                        : "Wakebox-branded Git Connect"}
                    </li>
                    <li>
                      {plan.stripeMeterSync
                        ? "Live Customer Stripe Billing Meter sync"
                        : "Atomic budget caps & CPU/AI alerts"}
                    </li>
                    <li>
                      {plan.byoRunner
                        ? "Self-hosted wakebox-runner support ($0 compute)"
                        : "Managed Cloudflare Containers"}
                    </li>
                  </ul>
                </div>
                {plan.id === "enterprise" ? (
                  <a
                    href="mailto:sales@infrawrench.com?subject=Wakebox%20Enterprise"
                    className="mt-5 block rounded-md border border-border px-3 py-2 text-center text-xs font-medium text-on-surface no-underline hover:bg-surface-sunken"
                  >
                    Contact sales
                  </a>
                ) : plan.id === "platform" ? (
                  <Link
                    to="/settings"
                    className="mt-5 block rounded-md bg-emerald-600 px-3 py-2 text-center text-xs font-medium text-white no-underline hover:bg-emerald-700"
                  >
                    Upgrade to Platform
                  </Link>
                ) : (
                  <Link
                    to="/machines/new"
                    className="mt-5 block rounded-md border border-border px-3 py-2 text-center text-xs font-medium text-on-surface no-underline hover:bg-surface-sunken"
                  >
                    Start building
                  </Link>
                )}
              </div>
            ))}
          </div>

          <div className="mt-8 overflow-x-auto rounded-lg border border-border">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-surface-inset text-on-surface-muted">
                  <th className="px-4 py-2.5 font-medium">Instance Tier</th>
                  <th className="px-4 py-2.5 font-medium">Specs</th>
                  <th className="px-4 py-2.5 font-medium">
                    First {COMPUTE_DOWNRAMP_THRESHOLD_HOURS}h / hr
                  </th>
                  <th className="px-4 py-2.5 font-medium">
                    After {COMPUTE_DOWNRAMP_THRESHOLD_HOURS}h / hr
                  </th>
                  <th className="px-4 py-2.5 font-medium">24/7 Month (730h)</th>
                  <th className="px-4 py-2.5 font-medium">Sleeping</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {INSTANCE_TIERS.map((tier) => (
                  <tr key={tier.id}>
                    <td className="px-4 py-2.5 font-mono font-medium text-on-surface">
                      {tier.id}
                      {tier.id === "basic" ? (
                        <span className="ml-2 text-[10.5px] font-sans font-normal text-on-surface-muted">
                          default
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5 text-on-surface-secondary">
                      {tier.vcpus} vCPU · {tier.ramGib} GiB RAM · {tier.diskGb} GB disk
                    </td>
                    <td className="px-4 py-2.5 font-mono font-medium text-on-surface">
                      ${tier.wakeboxHourlyUsd.toFixed(4)}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-medium text-emerald-600 dark:text-emerald-400">
                      ${tier.after30hHourlyUsd.toFixed(4)}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-medium text-on-surface">
                      ${tier.monthly24x7Usd.toFixed(2)}/mo
                    </td>
                    <td className="px-4 py-2.5 font-mono text-on-surface-muted">$0.0000</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2.5 text-[11.5px] text-on-surface-muted">
            Down-ramp applies automatically per machine each calendar month once it passes{" "}
            {COMPUTE_DOWNRAMP_THRESHOLD_HOURS} awake hours. Even the largest{" "}
            <code className="font-mono text-on-surface">standard-4</code> tier (4 vCPU, 12 GiB RAM)
            stays under $50/mo running 24/7.
          </p>
        </section>
      </main>

      <footer className="border-t border-border bg-surface">
        <div className="mx-auto flex max-w-[1080px] flex-wrap items-center justify-between gap-4 px-5 py-6 text-xs text-on-surface-muted md:px-6">
          <span>Wakebox by Infrawrench · © 2026 Infrawrench Services, Inc.</span>
          <div className="flex items-center gap-4">
            <Link to="/docs" className="hover:text-on-surface">
              API Spec
            </Link>
            <a
              href="https://api.wakebox.io/v1/openapi.json"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-on-surface"
            >
              OpenAPI JSON
            </a>
            <Link to="/privacy" className="hover:text-on-surface">
              Privacy
            </Link>
            <button
              type="button"
              onClick={openConsentPrompt}
              className="cursor-pointer bg-transparent p-0 text-xs text-on-surface-muted hover:text-on-surface"
            >
              Cookie settings
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
