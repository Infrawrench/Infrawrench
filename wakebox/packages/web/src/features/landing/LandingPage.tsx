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
import { INSTANCE_TIERS, WAKEBOX_PLANS } from "@infrawrench/wakebox-core";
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
    path: "/v1/agents",
    label: "Create container",
    summary:
      "Provision an addressable agent microVM. Starts asleep at $0/hr with R2 /workspace persistence and atomic budget caps.",
    responseStatus: "201 Created · 42ms",
    responseHeaders: ["content-type: application/json", "cache-control: private, no-store"],
    responseBody: `{
  "id": "wb_billing_ops",
  "status": "sleeping",
  "model": "anthropic/claude-sonnet-5-5",
  "instanceTier": "basic",
  "egressPolicy": "public_internet",
  "budget": { "max24hMicroUsd": 10000000 },
  "sleepPolicy": { "idleTimeoutSeconds": 120 },
  "activeWakeEpoch": 0
}`,
    snippets: {
      curl: `curl -X POST https://api.wakebox.io/v1/agents \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "billing-ops",
    "model": "anthropic/claude-sonnet-5-5",
    "systemPrompt": "Handle refunds via webhook tools.",
    "budget": { "max24hMicroUsd": 10000000 },
    "billing": { "stripeCustomerId": "cus_acme_01" }
  }'`,
      ts: `const agent = await wakebox.agents.create({
  name: "billing-ops",
  model: "anthropic/claude-sonnet-5-5",
  systemPrompt: "Handle refunds via webhook tools.",
  budget: { max24hMicroUsd: 10_000_000 },
  billing: { stripeCustomerId: "cus_acme_01" },
});`,
      py: `agent = wakebox.agents.create(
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
    path: "/v1/agents/:id/messages",
    label: "Wake & stream SSE",
    summary:
      "Wakes the sleeping microVM from R2 in <500ms, mints a wake-epoch wbt_ token, and streams LLM output buffered by sentence.",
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
data: {"inputTokens":1840,"outputTokens":214,"costMicroUsd":8730}`,
    snippets: {
      curl: `curl -N https://api.wakebox.io/v1/agents/wb_billing_ops/messages \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Accept: text/event-stream" \\
  -H "Content-Type: application/json" \\
  -d '{
    "prompt": "Refund duplicate charge on inv_9482.",
    "stream": true
  }'`,
      ts: `const stream = await wakebox.agents.messages.stream("wb_billing_ops", {
  prompt: "Check inv_9482 for a duplicate charge and issue a refund.",
});

for await (const event of stream) {
  if (event.type === "sentence") console.log(event.sentence);
}`,
      py: `with wakebox.agents.messages.stream(
    "wb_billing_ops",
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
    path: "/v1/agents/:id",
    label: "Hot-swap model",
    summary:
      "Switch providers mid-session (Claude -> GPT-5.2 -> Gemini) with zero container restart and zero config file edits.",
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
      curl: `curl -X PATCH https://api.wakebox.io/v1/agents/wb_billing_ops \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "model": "openai/gpt-6.3-astra" }'`,
      ts: `await wakebox.agents.update("wb_billing_ops", {
  model: "openai/gpt-6.3-astra",
});`,
      py: `wakebox.agents.update(
    "wb_billing_ops",
    model="openai/gpt-6.3-astra",
)`,
    },
  },
  {
    id: "memories",
    method: "POST",
    path: "/v1/agents/:id/memories",
    label: "Curate memories",
    summary:
      "Read, search, append, or pin centralized Postgres memories without waking a sleeping container. Pinned items inject automatically.",
    responseStatus: "200 OK · 14ms (container stayed asleep)",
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
      curl: `curl -X POST https://api.wakebox.io/v1/agents/wb_billing_ops/memories \\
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
  "id": "wbcs_demo_acme",
  "url": "https://connect.acme.dev/s/wbcs_demo_acme",
  "permissions": "write_branch",
  "allowedPushRefPrefix": "refs/heads/agent/",
  "expiresAt": "2026-12-12T15:40:00Z"
}`,
    snippets: {
      curl: `curl -X POST https://api.wakebox.io/v1/connect-sessions \\
  -H "Authorization: Bearer $WAKEBOX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "agentId": "wb_billing_ops",
    "endUserId": "usr_acme_42",
    "providers": ["github", "ombud"],
    "permissions": "write_branch",
    "allowedPushRefPrefix": "refs/heads/agent/"
  }'`,
      ts: `const session = await wakebox.connectSessions.create({
  agentId: "wb_billing_ops",
  endUserId: "usr_acme_42",
  providers: ["github", "ombud"],
  permissions: "write_branch",
  allowedPushRefPrefix: "refs/heads/agent/",
});`,
      py: `session = wakebox.connect_sessions.create(
    agent_id="wb_billing_ops",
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
  "agentStatus": "paused_budget",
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
    wireContent: `POST /agent-tools/refund HTTP/1.1
Host: api.customer.com
Authorization: Bearer <decrypted-from-sec_vault>
X-Wakebox-Agent-Id: wb_billing_ops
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

const CORE_ROUTES: ReadonlyArray<{
  readonly method: string;
  readonly path: string;
  readonly purpose: string;
}> = [
  {
    method: "POST",
    path: "/v1/agents",
    purpose: "Create an addressable agent container (managed or BYO runner)",
  },
  {
    method: "PATCH",
    path: "/v1/agents/:id",
    purpose: "Hot-swap model, prompt, tools, budget, or egress with zero restart",
  },
  {
    method: "POST",
    path: "/v1/agents/:id/messages",
    purpose: "Wake container and run a sentence-buffered streaming turn",
  },
  {
    method: "PUT",
    path: "/v1/agents/:id/secrets/:name",
    purpose: "Hydrate or live-rotate RAM-only /run/secrets tmpfs or http_header proxy",
  },
  {
    method: "POST",
    path: "/v1/agents/:id/memories",
    purpose: "Upsert, search, append, or pin centralized Postgres memories while asleep",
  },
  {
    method: "POST",
    path: "/v1/agents/:id/schedules",
    purpose: "Register timezone-aware cron or one-shot Durable Object Alarm",
  },
  {
    method: "POST",
    path: "/v1/connect-sessions",
    purpose: "Launch White-Label Git Connect popup (GitHub App + Ombud OAuth 2.1)",
  },
  {
    method: "PUT",
    path: "/v1/billing-integrations/stripe",
    purpose: "Connect restricted Stripe key for live B2B2C Billing Meter sync",
  },
  {
    method: "POST",
    path: "/v1/runners/tokens",
    purpose: "Enroll a self-hosted wakebox-runner in your VPC or Kubernetes ($0 compute)",
  },
];

function methodColor(method: string): string {
  switch (method) {
    case "POST":
      return "text-emerald-600 dark:text-emerald-400";
    case "PATCH":
    case "PUT":
      return "text-amber-600 dark:text-amber-300";
    default:
      return "text-on-surface-secondary";
  }
}

export function LandingPage() {
  const [selectedExampleId, setSelectedExampleId] = useState(API_EXAMPLES[0]!.id);
  const [lang, setLang] = useState<LangTab>("curl");
  const [copied, setCopied] = useState(false);
  const [activeProxyId, setActiveProxyId] = useState<ProxyPrimitiveId>("budget");

  const example = API_EXAMPLES.find((e) => e.id === selectedExampleId) ?? API_EXAMPLES[0]!;
  const proxy = PROXY_PRIMITIVES.find((p) => p.id === activeProxyId) ?? PROXY_PRIMITIVES[0]!;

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
              to="/agents"
              className="hidden text-on-surface-muted hover:text-on-surface sm:inline"
            >
              Dashboard
            </Link>
            <Link
              to="/agents/new"
              className="inline-flex h-8 items-center rounded-md bg-on-surface px-3 text-xs font-medium text-surface-raised hover:opacity-90"
            >
              Create agent
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1080px] flex-1 px-5 md:px-6">
        {/* Asymmetric Hero (no green dot pill) */}
        <section className="pt-14 pb-14 md:pt-20 md:pb-16">
          <div className="grid items-end gap-8 lg:grid-cols-[1.08fr_0.92fr] lg:gap-10">
            <h1 className="text-balance text-4xl leading-[1.06] font-semibold tracking-[-0.04em] text-on-surface sm:text-[42px] md:text-[46px]">
              An API for agent containers that sleep at&nbsp;$0
            </h1>
            <div>
              <p className="text-[15px] leading-relaxed text-on-surface-muted">
                Give every customer in your app their own isolated agent container behind{" "}
                <code className="font-mono text-[13px] text-on-surface">api.wakebox.io/v1</code>.
                Enforce per-user spend caps, let end users connect repos under your own brand,
                stream sentence-buffered replies, and pass usage straight into your Stripe Billing
                Meters with zero idle compute when they are away.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                <Link
                  to="/agents/new"
                  className="inline-flex h-9 items-center rounded-lg bg-emerald-600 px-4 text-[13px] font-medium text-white hover:bg-emerald-700"
                >
                  Create an agent
                </Link>
                <Link
                  to="/agents"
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
                <Link
                  to="/s/$sessionId"
                  params={{ sessionId: "wbcs_demo_acme" }}
                  className="font-medium text-on-surface hover:underline"
                >
                  Preview White-Label Connect →
                </Link>
              </div>
            </div>
          </div>
        </section>

        {/* Core REST API Surface Table */}
        <section id="endpoints" className="border-t border-border py-14 md:py-16">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold tracking-tight text-on-surface">
                REST API surface
              </h2>
              <p className="mt-1 text-xs text-on-surface-muted">
                Defined as an Effect HttpApi contract with typed OpenAPI, TypeScript, and Python
                SDKs.
              </p>
            </div>
            <span className="font-mono text-xs text-on-surface-muted">
              Base URL: https://api.wakebox.io/v1
            </span>
          </div>

          <div className="mt-5 overflow-x-auto rounded-lg border border-border">
            <table className="w-full border-collapse text-left text-xs">
              <tbody className="divide-y divide-border">
                {CORE_ROUTES.map((r) => (
                  <tr key={`${r.method}-${r.path}`} className="hover:bg-surface-sunken/30">
                    <td
                      className={`w-20 px-4 py-2.5 font-mono font-semibold ${methodColor(r.method)}`}
                    >
                      {r.method}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-on-surface">{r.path}</td>
                    <td className="px-4 py-2.5 text-on-surface-secondary">{r.purpose}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Pricing */}
        <section id="pricing" className="border-t border-border py-14 md:py-16">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-on-surface">
              Usage-based pricing. Unlimited team seats.
            </h2>
            <p className="mt-1 text-xs text-on-surface-muted">
              0% markup on BYOK LLM tokens. $2.00 / agent / month after free included agents.
              Managed compute powered by Cloudflare Containers, billed only while awake ($0 while
              sleeping), or $0 compute when self-hosting via wakebox-runner.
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
                    <li>{plan.includedAgents} agents included ($2/agent/mo thereafter)</li>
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
                    to="/agents/new"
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
                  <th className="px-4 py-2.5 font-medium">Awake / hr</th>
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
                    <td className="px-4 py-2.5 font-mono text-on-surface-muted">$0.0000</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      <footer className="border-t border-border bg-surface">
        <div className="mx-auto flex max-w-[1080px] flex-wrap items-center justify-between gap-4 px-5 py-6 text-xs text-on-surface-muted md:px-6">
          <span>Wakebox by Infrawrench · © 2026 Infrawrench Services, Inc.</span>
          <div className="flex items-center gap-4">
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
