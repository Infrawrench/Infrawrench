/**
 * Waitbox (`waitbox.io`) signed-out landing page, following Ombud's calm,
 * hairline-first LandingPage aesthetic:
 *  - Opens with a live interactive container lifecycle simulator (watch a
 *    $0.00/hr sleeping container wake -> stream OpenCode output buffered by
 *    sentence -> call a signed webhook tool -> hot-swap Claude to GPT-5.2
 *    mid-session -> settle exact cost -> sleep back to $0.00/hr)
 *  - Calm focused showcases for Cred Proxy, White-Label Git Connect,
 *    Centralized Memories, Live Customer Stripe Metering, and DO Alarm Crons
 *  - Transparent pricing (unlimited seats, $2/agent/mo, 75% of CF compute)
 */
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { openConsentPrompt } from "@infrawrench/analytics";
import { INSTANCE_TIERS, WAITBOX_PLANS } from "@infrawrench/waitbox-core";
import { WaitboxLogo } from "../../components/WaitboxLogo";

interface DemoStep {
  readonly id: string;
  readonly label: string;
  readonly status: "Sleeping" | "Waking" | "Awake" | "Checkpointing";
  readonly rateLabel: string;
  readonly model: string;
  readonly spendLabel: string;
  readonly sentence: string;
  readonly log: string;
}

const DEMO_STEPS: ReadonlyArray<DemoStep> = [
  {
    id: "sleep-0",
    label: "1. Sleeping ($0/hr)",
    status: "Sleeping",
    rateLabel: "$0.00 / hr compute",
    model: "anthropic/claude-sonnet-4-5",
    spendLabel: "$1.41 / $10.00",
    sentence:
      "Container wb_billing_ops is scaled to zero; memories & schedules remain inspectable via API.",
    log: "state=sleeping  compute_rate=$0.00/hr  r2_checkpoint=cp_88a2  wbt_token=revoked",
  },
  {
    id: "wake",
    label: "2. Wake & Hydrate",
    status: "Waking",
    rateLabel: "$0.011 / awake hr",
    model: "anthropic/claude-sonnet-4-5",
    spendLabel: "$1.41 / $10.00",
    sentence:
      "Firecracker microVM booted in 390ms, hydrated /workspace + opencode.db from R2, and mounted RAM-only /run/secrets.",
    log: "POST /v1/agents/wb_billing_ops/messages  ->  wake_epoch=20  wbt_wb_billing_ops.20... minted",
  },
  {
    id: "webhook",
    label: "3. Signed Webhook Tool",
    status: "Awake",
    rateLabel: "$0.011 / awake hr",
    model: "anthropic/claude-sonnet-4-5",
    spendLabel: "$1.416 / $10.00",
    sentence:
      "Verified invoice inv_9482 and called refund_invoice ($29.00) with HMAC-SHA256 signature and SSRF guard.",
    log: "MCP tools/call refund_invoice  ->  200 OK (184ms)  X-Waitbox-Signature=t=1797086,v1=9f4a...",
  },
  {
    id: "hotswap",
    label: "4. Live Model Hot-Swap",
    status: "Awake",
    rateLabel: "$0.011 / awake hr",
    model: "openai/gpt-5.2",
    spendLabel: "$1.421 / $10.00",
    sentence:
      "Hot-swapped mid-session to openai/gpt-5.2 with zero container restart and streamed sentence-buffered summary to the caller.",
    log: "PATCH /v1/agents/wb_billing_ops {model:'openai/gpt-5.2'}  ->  proxy rewrites upstream model, preserves session",
  },
  {
    id: "settle-sleep",
    label: "5. Settle, Meter & Sleep",
    status: "Sleeping",
    rateLabel: "$0.00 / hr compute",
    model: "openai/gpt-5.2",
    spendLabel: "$1.421 / $10.00",
    sentence:
      "Settled $0.0114 in DO SQLite, pushed 14 credits to customer Stripe Billing Meter (sm_out_9a2), checkpointed /workspace, and slept.",
    log: "stripe.meter_events(cus_acme, value=14, idempotency=sm_out_9a2)  ->  200 OK  state=sleeping",
  },
];

export function LandingPage() {
  const [stepIndex, setStepIndex] = useState(0);
  const [autoPlaying, setAutoPlaying] = useState(false);

  useEffect(() => {
    if (!autoPlaying) return;
    const timer = window.setInterval(() => {
      setStepIndex((prev) => {
        if (prev >= DEMO_STEPS.length - 1) {
          setAutoPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 1700);
    return () => window.clearInterval(timer);
  }, [autoPlaying]);

  const step = DEMO_STEPS[stepIndex]!;
  const statusPillColor =
    step.status === "Sleeping"
      ? "border-border bg-surface-sunken text-on-surface-secondary"
      : step.status === "Waking"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300"
        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";

  return (
    <div className="min-h-screen bg-surface-raised text-on-surface">
      {/* Top nav */}
      <header className="border-b border-border">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link
            to="/"
            className="flex items-center gap-2.5 font-semibold text-on-surface no-underline"
          >
            <WaitboxLogo size={24} />
            <span className="text-sm tracking-tight">Waitbox</span>
          </Link>
          <div className="flex items-center gap-4 text-xs">
            <a href="#capabilities" className="text-on-surface-secondary hover:text-on-surface">
              Capabilities
            </a>
            <a href="#pricing" className="text-on-surface-secondary hover:text-on-surface">
              Pricing
            </a>
            <Link to="/agents" className="text-on-surface-secondary hover:text-on-surface">
              Dashboard
            </Link>
            <Link
              to="/agents/new"
              className="rounded-md bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700"
            >
              Launch agent
            </Link>
          </div>
        </div>
      </header>

      {/* Hero + Interactive Container Preview */}
      <section className="mx-auto max-w-6xl px-4 pb-16 pt-12 sm:px-6 sm:pt-16">
        <div className="max-w-2xl">
          <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-border px-3 py-1 text-xs text-on-surface-secondary">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            Addressable OpenCode microVMs · 75% of Cloudflare Containers compute
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-on-surface sm:text-4xl">
            Long-lived OpenCode agent containers that sleep at $0.
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-on-surface-secondary sm:text-base">
            Bring your own Anthropic, OpenAI, or Google keys. Get isolated Firecracker microVMs with
            zero secrets inside containers, live model hot-swapping, hard atomic spend caps,
            sentence-buffered output streaming, white-label Git Connect, centralized memories, and
            live customer Stripe Billing Meter sync.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Link
              to="/agents/new"
              className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700"
            >
              Create an agent in 3 fields
            </Link>
            <Link
              to="/agents"
              className="rounded-md border border-border bg-surface-raised px-4 py-2 text-xs font-medium text-on-surface hover:bg-surface-sunken"
            >
              Open live dashboard
            </Link>
            <Link
              to="/s/$sessionId"
              params={{ sessionId: "wbcs_demo_acme" }}
              className="rounded-md border border-border bg-surface-raised px-4 py-2 text-xs font-medium text-on-surface-secondary hover:text-on-surface"
            >
              Preview White-Label Git Connect
            </Link>
          </div>
        </div>

        {/* Interactive Container Lifecycle Preview */}
        <div className="mt-10 overflow-hidden rounded-xl border border-border bg-surface-raised">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-mono text-xs font-medium text-on-surface">wb_billing_ops</span>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusPillColor}`}
              >
                {step.status}
              </span>
              <span className="rounded border border-border px-2 py-0.5 font-mono text-[11px] text-on-surface-secondary">
                {step.model}
              </span>
              <span className="text-xs text-on-surface-muted">{step.rateLabel}</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs text-on-surface-secondary">{step.spendLabel}</span>
              <button
                type="button"
                onClick={() => {
                  setStepIndex(0);
                  setAutoPlaying(true);
                }}
                className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-on-surface hover:bg-surface-sunken"
              >
                {autoPlaying ? "Playing..." : "Replay lifecycle"}
              </button>
            </div>
          </div>

          {/* Step rail */}
          <div className="grid grid-cols-2 border-b border-border sm:grid-cols-5">
            {DEMO_STEPS.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setAutoPlaying(false);
                  setStepIndex(idx);
                }}
                className={`border-r border-border px-3 py-2 text-left text-xs transition-colors last:border-r-0 ${
                  idx === stepIndex
                    ? "bg-surface-sunken font-medium text-on-surface"
                    : "text-on-surface-muted hover:bg-surface-sunken/50 hover:text-on-surface"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Streamed sentence output + telemetry wire */}
          <div className="space-y-3 p-4">
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-on-surface-muted">
                Sentence-buffered output stream
              </div>
              {DEMO_STEPS.slice(0, stepIndex + 1).map((s) => (
                <p key={s.id} className="text-xs leading-relaxed text-on-surface">
                  {s.sentence}
                </p>
              ))}
            </div>
            <pre className="code-surface overflow-x-auto rounded-lg border border-border bg-surface-inset px-3 py-2.5 font-mono text-[11px] text-on-surface-secondary">
              <code>{step.log}</code>
            </pre>
          </div>
        </div>
      </section>

      {/* Focused Capabilities */}
      <section id="capabilities" className="border-t border-border py-14">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <h2 className="text-lg font-semibold tracking-tight text-on-surface">
            Built for production SaaS agents, without cockpit bloat
          </h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[
              {
                title: "Zero Secrets Inside Containers",
                body: "BYOK LLM keys, webhook auth headers, Git tokens, and customer Stripe keys stay in the Credential Proxy. Containers only hold a wake-epoch wbt_ token.",
              },
              {
                title: "Zero-Restart Model Hot-Swap",
                body: "Switch an active session between Claude Sonnet 4.5, GPT-5.2, and Gemini 2.5 Pro with one PATCH call. Native SDK fidelity with zero container restart.",
              },
              {
                title: "White-Label Git Connect",
                body: "Drop-in GitHub & Ombud popup picker on your own domain via Cloudflare for SaaS, BYO GitHub App Manifest, and read / write_branch / write Smart HTTP enforcement.",
              },
              {
                title: "Centralized Memories",
                body: "Durable Postgres memories scoped by agent, end_user, or org. Pinned facts inject into OpenCode automatically and stay editable without waking sleeping containers.",
              },
              {
                title: "Live Customer Stripe Metering",
                body: "Stream AI tokens, USD credits with markup, compute seconds, and tool calls into your own Stripe Billing Meters with exact DO SQLite remainder carry-forward.",
              },
              {
                title: "Bare-Metal Firecracker or BYO Runner",
                body: "Run on Waitbox's managed bare-metal KVM fleet at 75% of Cloudflare Containers rates, or deploy waitbox-runner inside your own VPC or Kubernetes with zero inbound ports.",
              },
            ].map((item) => (
              <div key={item.title} className="rounded-lg border border-border p-4">
                <h3 className="text-xs font-semibold text-on-surface">{item.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-on-surface-secondary">
                  {item.body}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Transparent Pricing */}
      <section id="pricing" className="border-t border-border py-14">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold tracking-tight text-on-surface">
                Simple, usage-based pricing. Unlimited team seats.
              </h2>
              <p className="mt-1 text-xs text-on-surface-secondary">
                0% markup on BYOK LLM tokens. $2.00 / agent / month after free included agents. $0
                compute while sleeping.
              </p>
            </div>
          </div>

          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {WAITBOX_PLANS.map((plan) => (
              <div
                key={plan.id}
                className="flex flex-col justify-between rounded-lg border border-border p-5"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-on-surface">{plan.name}</h3>
                    <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-on-surface-muted">
                      Unlimited seats
                    </span>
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
                        : "Waitbox-branded Git Connect"}
                    </li>
                    <li>
                      {plan.stripeMeterSync
                        ? "Live Customer Stripe Billing Meter sync"
                        : "Real-time atomic budget caps & alerts"}
                    </li>
                    <li>
                      {plan.byoRunner
                        ? "BYO waitbox-runner fleet ($0 compute)"
                        : "Managed bare-metal Firecracker fleet"}
                    </li>
                  </ul>
                </div>
                <Link
                  to="/agents/new"
                  className="mt-5 block rounded-md border border-border px-3 py-2 text-center text-xs font-medium text-on-surface hover:bg-surface-sunken"
                >
                  {plan.id === "enterprise" ? "Contact sales" : "Get started"}
                </Link>
              </div>
            ))}
          </div>

          {/* 75% of CF Compute Rates Table */}
          <div className="mt-8 overflow-x-auto rounded-lg border border-border">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-surface-inset text-on-surface-muted">
                  <th className="px-4 py-2.5 font-medium">Instance Tier</th>
                  <th className="px-4 py-2.5 font-medium">Specs</th>
                  <th className="px-4 py-2.5 font-medium">Cloudflare List / awake hr</th>
                  <th className="px-4 py-2.5 font-medium">Waitbox / awake hr (25% cheaper)</th>
                  <th className="px-4 py-2.5 font-medium">While sleeping</th>
                </tr>
              </thead>
              <tbody>
                {INSTANCE_TIERS.map((tier) => (
                  <tr key={tier.id} className="border-b border-border last:border-b-0">
                    <td className="px-4 py-2.5 font-mono font-medium text-on-surface">
                      {tier.id}
                      {tier.id === "basic" ? (
                        <span className="ml-2 rounded border border-border px-1.5 py-0.5 font-sans text-[10px] text-on-surface-muted">
                          default
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5 text-on-surface-secondary">
                      {tier.vcpus} vCPU · {tier.ramGib} GiB RAM · {tier.diskGb} GB disk
                    </td>
                    <td className="px-4 py-2.5 font-mono text-on-surface-muted">
                      ${tier.cfListHourlyUsd.toFixed(4)}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-medium text-emerald-600 dark:text-emerald-400">
                      ${tier.waitboxHourlyUsd.toFixed(4)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-on-surface-muted">$0.0000</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <footer className="border-t border-border py-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 text-xs text-on-surface-muted sm:px-6">
          <span>Waitbox by Infrawrench · waitbox.io</span>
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
