import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";

type SettingsTab = "keys" | "stripe" | "branding" | "alerts" | "runners";

function SettingsPage() {
  const [tab, setTab] = useState<SettingsTab>("keys");
  const [selectedMeter, setSelectedMeter] = useState("ai_credits");
  const [markupPct, setMarkupPct] = useState("25");

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-base font-semibold tracking-tight text-on-surface">
          Workspace Settings
        </h1>
        <p className="mt-0.5 text-xs text-on-surface-secondary">
          Manage BYOK LLM provider keys, live customer Stripe Billing Meters, white-label Git
          Connect branding, alert channels, and BYO runners.
        </p>
      </div>

      <div className="flex flex-wrap gap-1 border-b border-border">
        {(
          [
            ["keys", "Provider Keys"],
            ["stripe", "Stripe Metering"],
            ["branding", "White-Label Connect"],
            ["alerts", "Alert Channels"],
            ["runners", "BYO Runners"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-3 py-2 text-xs font-medium ${
              tab === id
                ? "border-emerald-600 text-on-surface"
                : "border-transparent text-on-surface-muted hover:text-on-surface"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "keys" ? (
        <div className="divide-y divide-border rounded-lg border border-border">
          {[
            { provider: "Anthropic", hint: "sk-ant-...9a4f", status: "Active · 0% markup" },
            { provider: "OpenAI", hint: "sk-proj-...1b2c", status: "Active · 0% markup" },
            { provider: "Google Gemini", hint: "AIzaSy...8e0d", status: "Active · 0% markup" },
          ].map((k) => (
            <div key={k.provider} className="flex items-center justify-between px-4 py-3 text-xs">
              <div>
                <div className="font-medium text-on-surface">{k.provider}</div>
                <div className="font-mono text-[11px] text-on-surface-muted">{k.hint}</div>
              </div>
              <span className="text-on-surface-secondary">{k.status}</span>
            </div>
          ))}
        </div>
      ) : null}

      {tab === "stripe" ? (
        <div className="space-y-4 rounded-lg border border-border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-semibold text-on-surface">
                Customer Stripe Billing Meter Sync
              </h2>
              <p className="mt-0.5 text-xs text-on-surface-secondary">
                Connected via Restricted API Key (<code className="font-mono">rk_live_...4c91</code>
                ) with exact DO SQLite remainder carry-forward.
              </p>
            </div>
            <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              Verified
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-on-surface">
              Discovered Stripe Billing Meter
              <select
                value={selectedMeter}
                onChange={(e) => setSelectedMeter(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              >
                <option value="ai_credits">
                  AI Credits (ai_credits · value / stripe_customer_id)
                </option>
                <option value="ai_tokens_total">AI Tokens Total (ai_tokens_total)</option>
                <option value="compute_active_sec">
                  Awake Compute Seconds (compute_active_sec)
                </option>
              </select>
            </label>
            <label className="block text-xs text-on-surface">
              Customer Markup (%)
              <input
                type="number"
                value={markupPct}
                onChange={(e) => setMarkupPct(e.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
            </label>
          </div>
        </div>
      ) : null}

      {tab === "branding" ? (
        <div className="space-y-3 rounded-lg border border-border p-4 text-xs">
          <h2 className="font-semibold text-on-surface">White-Label Git Connect</h2>
          <p className="text-on-surface-secondary">
            Custom domain <code className="font-mono">connect.acme.dev</code> CNAMEs to{" "}
            <code className="font-mono">connect-edge.waitbox.io</code> via Cloudflare for SaaS. Zero
            Waitbox trackers load on customer Connect pages.
          </p>
        </div>
      ) : null}

      {tab === "alerts" ? (
        <div className="space-y-2 rounded-lg border border-border p-4 text-xs">
          <h2 className="font-semibold text-on-surface">
            CPU, Memory, Anti-Sleep & Burn-Rate Alerts
          </h2>
          <p className="text-on-surface-secondary">
            Slack, HMAC-signed Webhook, Email, and PagerDuty channels receive deduplicated firing
            and resolved events.
          </p>
        </div>
      ) : null}

      {tab === "runners" ? (
        <div className="space-y-3 rounded-lg border border-border p-4 text-xs">
          <h2 className="font-semibold text-on-surface">BYO waitbox-runner Fleet ($0 Compute)</h2>
          <p className="text-on-surface-secondary">
            Run <code className="font-mono">waitbox-runner</code> on your own Linux hosts, VPCs, or
            Kubernetes with zero inbound ports required.
          </p>
          <pre className="code-surface overflow-x-auto rounded-md border border-border bg-surface-inset p-3 font-mono text-[11px] text-on-surface-secondary">
            <code>WAITBOX_RUNNER_TOKEN=wbr_... docker compose up -d</code>
          </pre>
        </div>
      ) : null}
    </div>
  );
}

export const Route = createFileRoute("/settings")({
  component: SettingsPage,
});
