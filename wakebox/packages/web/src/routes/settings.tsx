import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { INSTANCE_TIERS, WAKEBOX_PLANS, type ProviderFamily } from "@infrawrench/wakebox-core";
import { PageSkeleton, SignInCard } from "../components/AppShell";
import {
  createAlertChannel,
  createApiKey,
  createBrandingProfile,
  createPlatformBillingPortal,
  createPlatformCheckout,
  createProviderKey,
  createRunnerToken,
  createStripeMeterRule,
  deleteAlertChannel,
  deleteApiKey,
  deleteBrandingProfile,
  deleteProviderKey,
  deleteStripeIntegration,
  deleteStripeMeterRule,
  getPlatformSubscription,
  getStripeIntegration,
  isAuthError,
  listAlertChannels,
  listApiKeys,
  listBrandingProfiles,
  listProviderKeys,
  listRunners,
  listStripeDeliveries,
  listStripeMeterRules,
  listStripeMeters,
  putStripeIntegration,
  replayStripeDeliveries,
  revokeRunnerToken,
  testStripeIntegration,
  type ApiAlertChannel,
  type ApiBrandingProfile,
  type ApiProgrammaticKey,
  type ApiProviderKey,
  type ApiRunner,
  type ApiStripeDelivery,
  type ApiStripeIntegration,
  type ApiStripeMeter,
  type ApiStripeMeterRule,
  type PlatformSubscription,
} from "../lib/api";

type SettingsTab = "billing" | "keys" | "api-keys" | "stripe" | "branding" | "alerts" | "runners";

const TABS: ReadonlyArray<readonly [SettingsTab, string]> = [
  ["billing", "Plan & Billing"],
  ["keys", "Provider Keys"],
  ["api-keys", "API Keys"],
  ["stripe", "Customer Metering"],
  ["branding", "White-Label Connect"],
  ["alerts", "Alert Channels"],
  ["runners", "BYO Runners"],
];

function initialTabFromUrl(): SettingsTab {
  if (typeof window === "undefined") return "billing";
  const param = new URLSearchParams(window.location.search).get("tab");
  if (TABS.some(([id]) => id === param)) return param as SettingsTab;
  return "billing";
}

function initialCheckoutNotice(): "success" | "canceled" | null {
  if (typeof window === "undefined") return null;
  const status = new URLSearchParams(window.location.search).get("checkout");
  if (status === "success" || status === "canceled") return status;
  return null;
}

function formatUsdFromMicros(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

function SettingsPage() {
  const [tab, setTab] = useState<SettingsTab>(initialTabFromUrl);
  const [checkoutNotice] = useState<"success" | "canceled" | null>(initialCheckoutNotice);
  const [authRequired, setAuthRequired] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Loaded data
  const [subscription, setSubscription] = useState<PlatformSubscription | null>(null);
  const [providerKeys, setProviderKeys] = useState<ApiProviderKey[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiProgrammaticKey[]>([]);
  const [newApiKeyToken, setNewApiKeyToken] = useState<string | null>(null);
  const [stripeInt, setStripeInt] = useState<ApiStripeIntegration | null>(null);
  const [discoveredMeters, setDiscoveredMeters] = useState<ApiStripeMeter[]>([]);
  const [meterRules, setMeterRules] = useState<ApiStripeMeterRule[]>([]);
  const [deliveries, setDeliveries] = useState<ApiStripeDelivery[]>([]);
  const [stripeVerifyMsg, setStripeVerifyMsg] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ApiBrandingProfile[]>([]);
  const [channels, setChannels] = useState<ApiAlertChannel[]>([]);
  const [runners, setRunners] = useState<ApiRunner[]>([]);
  const [newRunnerToken, setNewRunnerToken] = useState<string | null>(null);

  // Forms: Provider Keys
  const [pkProvider, setPkProvider] = useState<ProviderFamily>("anthropic");
  const [pkLabel, setPkLabel] = useState("");
  const [pkValue, setPkValue] = useState("");

  // Forms: API Keys
  const [apiKeyName, setApiKeyName] = useState("");

  // Forms: Customer Stripe Metering
  const [rkInput, setRkInput] = useState("");
  const [deliveryMode, setDeliveryMode] = useState<"v1_events" | "v2_stream">("v1_events");
  const [ruleName, setRuleName] = useState("");
  const [ruleMetric, setRuleMetric] = useState("ai_cost_microusd");
  const [ruleEventName, setRuleEventName] = useState("");
  const [ruleDivisor, setRuleDivisor] = useState("1000");
  const [ruleMarkupPct, setRuleMarkupPct] = useState("0");

  // Forms: Branding Profile
  const [brandName, setBrandName] = useState("");
  const [brandDisplay, setBrandDisplay] = useState("");
  const [brandDomain, setBrandDomain] = useState("");
  const [brandSupportUrl, setBrandSupportUrl] = useState("");
  const [brandHidePowered, setBrandHidePowered] = useState(false);

  // Forms: Alert Channels
  const [chanName, setChanName] = useState("");
  const [chanType, setChanType] = useState<"webhook" | "slack" | "email" | "pagerduty">("webhook");
  const [chanTarget, setChanTarget] = useState("");

  // Forms: BYO Runners
  const [runnerName, setRunnerName] = useState("");

  const loadWorkspaceSettings = useCallback(async () => {
    setError(null);
    try {
      const sub = await getPlatformSubscription();
      setSubscription(sub);
      setAuthRequired(false);

      const [pks, aks, si, rules, dels, profs, chs, rns] = await Promise.all([
        listProviderKeys().catch(() => ({ providerKeys: [] })),
        listApiKeys().catch(() => ({ apiKeys: [] })),
        getStripeIntegration().catch(() => null),
        listStripeMeterRules().catch(() => ({ rules: [] })),
        listStripeDeliveries().catch(() => ({ deliveries: [] })),
        listBrandingProfiles().catch(() => ({ profiles: [] })),
        listAlertChannels().catch(() => ({ channels: [] })),
        listRunners().catch(() => ({ runners: [] })),
      ]);
      setProviderKeys(pks.providerKeys);
      setApiKeys(aks.apiKeys);
      setStripeInt(si);
      setMeterRules(rules.rules);
      setDeliveries(dels.deliveries);
      setProfiles(profs.profiles);
      setChannels(chs.channels);
      setRunners(rns.runners);
    } catch (err) {
      if (isAuthError(err)) {
        setAuthRequired(true);
      } else {
        setError(err instanceof Error ? err.message : "Failed to load workspace settings.");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceSettings();
  }, [loadWorkspaceSettings]);

  if (loading) {
    return <PageSkeleton rows={4} />;
  }

  if (authRequired) {
    return (
      <div className="py-10">
        <SignInCard />
      </div>
    );
  }

  // ---- Platform Billing Actions ----
  const handleStartCheckout = async () => {
    setError(null);
    setBusy("checkout");
    try {
      const res = await createPlatformCheckout({
        plan: "platform",
        successUrl: `${window.location.origin}/settings?tab=billing&checkout=success`,
        cancelUrl: `${window.location.origin}/settings?tab=billing&checkout=canceled`,
      });
      window.location.assign(res.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start Stripe Checkout.");
      setBusy(null);
    }
  };

  const handleOpenPortal = async () => {
    setError(null);
    setBusy("portal");
    try {
      const res = await createPlatformBillingPortal(
        `${window.location.origin}/settings?tab=billing`,
      );
      window.location.assign(res.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to open Stripe Billing Portal.");
      setBusy(null);
    }
  };

  // ---- Provider Keys Actions ----
  const handleAddProviderKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!pkValue.trim() || busy) return;
    setError(null);
    setBusy("provider-key");
    try {
      const created = await createProviderKey({
        provider: pkProvider,
        label: pkLabel.trim() || `${pkProvider} default`,
        apiKey: pkValue.trim(),
        isDefault: true,
      });
      setProviderKeys((prev) => [created, ...prev]);
      setPkLabel("");
      setPkValue("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save provider key.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteProviderKey = async (id: string) => {
    setError(null);
    try {
      await deleteProviderKey(id);
      setProviderKeys((prev) => prev.filter((k) => k.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete provider key.");
    }
  };

  // ---- Programmatic API Keys Actions ----
  const handleCreateApiKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!apiKeyName.trim() || busy) return;
    setError(null);
    setBusy("api-key");
    try {
      const res = await createApiKey({ name: apiKeyName.trim() });
      setApiKeys((prev) => [res.apiKey, ...prev]);
      setNewApiKeyToken(res.token);
      setApiKeyName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create API key.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteApiKey = async (id: string) => {
    setError(null);
    try {
      await deleteApiKey(id);
      setApiKeys((prev) => prev.filter((k) => k.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke API key.");
    }
  };

  // ---- Customer Stripe Metering Actions ----
  const handleSaveStripeKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!rkInput.trim() || busy) return;
    setError(null);
    setStripeVerifyMsg(null);
    setBusy("stripe-save");
    try {
      const updated = await putStripeIntegration({
        apiKey: rkInput.trim(),
        deliveryMode,
        enabled: true,
      });
      setStripeInt(updated);
      setRkInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save Stripe key.");
    } finally {
      setBusy(null);
    }
  };

  const handleTestAndDiscoverStripe = async () => {
    setError(null);
    setStripeVerifyMsg(null);
    setBusy("stripe-test");
    try {
      const res = await testStripeIntegration();
      setStripeVerifyMsg(res.detail);
      if (res.ok) {
        const m = await listStripeMeters();
        setDiscoveredMeters(m.meters);
        if (m.meters[0] && !ruleEventName) setRuleEventName(m.meters[0].eventName);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Stripe verification failed.");
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnectStripe = async () => {
    setError(null);
    try {
      await deleteStripeIntegration();
      setStripeInt({
        configured: false,
        keyHint: null,
        mode: null,
        deliveryMode: "v1_events",
        enabled: false,
        lastVerifiedAt: null,
        lastError: null,
      });
      setDiscoveredMeters([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to disconnect Stripe.");
    }
  };

  const handleCreateRule = async (e: FormEvent) => {
    e.preventDefault();
    if (!ruleName.trim() || !ruleEventName.trim() || busy) return;
    setError(null);
    setBusy("stripe-rule");
    try {
      const markupBps = Math.round((100 + Number(ruleMarkupPct || "0")) * 100);
      const created = await createStripeMeterRule({
        name: ruleName.trim(),
        metric: ruleMetric,
        eventName: ruleEventName.trim(),
        unitDivisor: Math.max(1, Math.round(Number(ruleDivisor || "1"))),
        markupBps,
      });
      setMeterRules((prev) => [created, ...prev]);
      setRuleName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create meter rule.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteRule = async (id: string) => {
    setError(null);
    try {
      await deleteStripeMeterRule(id);
      setMeterRules((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete meter rule.");
    }
  };

  const handleReplayDeliveries = async () => {
    setBusy("stripe-replay");
    setError(null);
    try {
      await replayStripeDeliveries();
      const refreshed = await listStripeDeliveries();
      setDeliveries(refreshed.deliveries);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to replay deliveries.");
    } finally {
      setBusy(null);
    }
  };

  // ---- Branding Profiles Actions ----
  const handleCreateBranding = async (e: FormEvent) => {
    e.preventDefault();
    if (!brandName.trim() || !brandDisplay.trim() || busy) return;
    setError(null);
    setBusy("branding");
    try {
      const created = await createBrandingProfile({
        name: brandName.trim(),
        displayName: brandDisplay.trim(),
        customDomain: brandDomain.trim() || null,
        supportUrl: brandSupportUrl.trim() || null,
        hidePoweredBy: brandHidePowered,
      });
      setProfiles((prev) => [created, ...prev]);
      setBrandName("");
      setBrandDisplay("");
      setBrandDomain("");
      setBrandSupportUrl("");
      setBrandHidePowered(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create branding profile.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteBranding = async (id: string) => {
    setError(null);
    try {
      await deleteBrandingProfile(id);
      setProfiles((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete branding profile.");
    }
  };

  // ---- Alert Channels Actions ----
  const handleCreateChannel = async (e: FormEvent) => {
    e.preventDefault();
    if (!chanName.trim() || !chanTarget.trim() || busy) return;
    setError(null);
    setBusy("channel");
    try {
      const config =
        chanType === "email"
          ? { email: chanTarget.trim() }
          : chanType === "pagerduty"
            ? { routingKey: chanTarget.trim() }
            : chanType === "slack"
              ? { webhookUrl: chanTarget.trim() }
              : { url: chanTarget.trim() };
      const created = await createAlertChannel({
        name: chanName.trim(),
        type: chanType,
        config,
      });
      setChannels((prev) => [created, ...prev]);
      setChanName("");
      setChanTarget("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create alert channel.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteChannel = async (id: string) => {
    setError(null);
    try {
      await deleteAlertChannel(id);
      setChannels((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete alert channel.");
    }
  };

  // ---- BYO Runners Actions ----
  const handleCreateRunner = async (e: FormEvent) => {
    e.preventDefault();
    if (!runnerName.trim() || busy) return;
    setError(null);
    setBusy("runner");
    try {
      const res = await createRunnerToken(runnerName.trim());
      setRunners((prev) => [res.runner, ...prev]);
      setNewRunnerToken(res.enrollmentToken);
      setRunnerName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate runner token.");
    } finally {
      setBusy(null);
    }
  };

  const handleRevokeRunner = async (id: string) => {
    setError(null);
    try {
      await revokeRunnerToken(id);
      setRunners((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke runner.");
    }
  };

  const sub = subscription;
  const isPaidActive =
    sub != null && sub.plan !== "starter" && (sub.status === "active" || sub.status === "trialing");
  const creditPct =
    sub && sub.includedCreditMicroUsd > 0
      ? Math.min(100, Math.round((sub.periodGrossUsageMicroUsd / sub.includedCreditMicroUsd) * 100))
      : 0;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-base font-semibold tracking-tight text-on-surface">
          Workspace Settings
        </h1>
        <p className="mt-0.5 text-xs text-on-surface-secondary">
          Manage your Wakebox plan & Stripe billing, BYOK provider keys, programmatic API keys,
          customer Stripe Billing Meters, white-label Git Connect, alert channels, and BYO runners.
        </p>
      </div>

      <div className="flex flex-wrap gap-1 border-b border-border">
        {TABS.map(([id, label]) => (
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

      {error ? (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {/* 1. PLAN & BILLING */}
      {!loading && tab === "billing" && sub ? (
        <div className="space-y-4">
          {checkoutNotice === "success" ? (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
              Subscription active. Your workspace now has Wakebox Platform ($29/mo), 5 included
              machines, and $10/mo included usage credit.
            </div>
          ) : checkoutNotice === "canceled" ? (
            <div className="rounded-lg border border-border bg-surface-sunken px-4 py-3 text-xs text-on-surface-secondary">
              Checkout was canceled. Your workspace remains on the Starter plan.
            </div>
          ) : null}

          <div className="rounded-lg border border-border p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-on-surface">
                    {WAKEBOX_PLANS.find((p) => p.id === sub.plan)?.name ?? "Starter"} Plan
                  </h2>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize ${
                      isPaidActive
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : sub.status === "past_due"
                          ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                          : "border-border bg-surface-sunken text-on-surface-secondary"
                    }`}
                  >
                    {sub.status.replace("_", " ")}
                  </span>
                </div>
                <p className="mt-1 text-xs text-on-surface-secondary">
                  {sub.monthlyBaseUsd === null
                    ? "Custom enterprise contract with dedicated limits."
                    : sub.monthlyBaseUsd === 0
                      ? "$0/mo base · up to 3 machines · upgrade anytime for White-Label Connect, Stripe meter sync, and BYO runners."
                      : `$${sub.monthlyBaseUsd}/mo base · ${sub.includedMachines} included machines · ${formatUsdFromMicros(sub.includedCreditMicroUsd)}/mo usage credit · metered overages via Stripe.`}
                </p>
                {sub.currentPeriodEnd ? (
                  <p className="mt-1 font-mono text-[11px] text-on-surface-muted">
                    {sub.cancelAtPeriodEnd ? "Cancels on " : "Renews on "}
                    {new Date(sub.currentPeriodEnd).toLocaleDateString()}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!isPaidActive ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleStartCheckout()}
                    className="rounded-md bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {busy === "checkout"
                      ? "Redirecting to Stripe..."
                      : "Upgrade to Platform ($29/mo)"}
                  </button>
                ) : null}
                {sub.hasStripeCustomer ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleOpenPortal()}
                    className="rounded-md border border-border px-3.5 py-2 text-xs font-medium text-on-surface hover:bg-surface-sunken disabled:opacity-50"
                  >
                    {busy === "portal" ? "Opening Portal..." : "Manage Billing & Invoices"}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="mt-5 grid gap-3 border-t border-border pt-4 sm:grid-cols-3">
              <div className="rounded-md border border-border bg-surface p-3">
                <div className="text-[11px] text-on-surface-muted">Active Machines</div>
                <div className="mt-1 font-mono text-sm font-semibold text-on-surface">
                  {sub.activeMachines} / {sub.includedMachines} included
                </div>
                <div className="mt-0.5 text-[11px] text-on-surface-muted">
                  $2.00 / additional machine / mo
                </div>
              </div>

              <div className="rounded-md border border-border bg-surface p-3">
                <div className="text-[11px] text-on-surface-muted">Included Usage Credit</div>
                <div className="mt-1 font-mono text-sm font-semibold text-on-surface">
                  {formatUsdFromMicros(sub.periodGrossUsageMicroUsd)} /{" "}
                  {formatUsdFromMicros(sub.includedCreditMicroUsd)}
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-sunken">
                  <div
                    className="h-full rounded-full bg-emerald-600"
                    style={{ width: `${creditPct}%` }}
                  />
                </div>
              </div>

              <div className="rounded-md border border-border bg-surface p-3">
                <div className="text-[11px] text-on-surface-muted">
                  Metered Overage (This Period)
                </div>
                <div className="mt-1 font-mono text-sm font-semibold text-on-surface">
                  {formatUsdFromMicros(sub.periodBillableUsageMicroUsd)}
                </div>
                <div className="mt-0.5 text-[11px] text-on-surface-muted">
                  Billed via Stripe meter <code className="font-mono">wakebox_usage_micros</code>
                </div>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-border">
            <div className="border-b border-border bg-surface px-4 py-2.5 text-xs font-medium text-on-surface">
              Managed Cloudflare Containers Rates (first 30h/mo standard, ~53% down-ramp after 30h,
              $0 while sleeping)
            </div>
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-surface-inset text-on-surface-muted">
                  <th className="px-4 py-2 font-medium">Tier</th>
                  <th className="px-4 py-2 font-medium">Resources</th>
                  <th className="px-4 py-2 font-medium">First 30h / hr</th>
                  <th className="px-4 py-2 font-medium">After 30h / hr</th>
                  <th className="px-4 py-2 font-medium">24/7 Month (730h)</th>
                  <th className="px-4 py-2 font-medium">Sleeping</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {INSTANCE_TIERS.map((tier) => (
                  <tr key={tier.id}>
                    <td className="px-4 py-2 font-mono font-medium text-on-surface">{tier.id}</td>
                    <td className="px-4 py-2 text-on-surface-secondary">
                      {tier.vcpus} vCPU · {tier.ramGib} GiB RAM · {tier.diskGb} GB disk
                    </td>
                    <td className="px-4 py-2 font-mono text-on-surface">
                      ${tier.wakeboxHourlyUsd.toFixed(4)}
                    </td>
                    <td className="px-4 py-2 font-mono font-medium text-emerald-600 dark:text-emerald-400">
                      ${tier.after30hHourlyUsd.toFixed(4)}
                    </td>
                    <td className="px-4 py-2 font-mono text-on-surface">
                      ${tier.monthly24x7Usd.toFixed(2)}/mo
                    </td>
                    <td className="px-4 py-2 font-mono text-on-surface-muted">$0.0000</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* 2. PROVIDER KEYS */}
      {!loading && tab === "keys" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleAddProviderKey(e)}
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <div>
              <h2 className="text-xs font-semibold text-on-surface">
                Add BYOK LLM Provider Key (0% markup)
              </h2>
              <p className="mt-0.5 text-[11px] text-on-surface-muted">
                Keys are AES-GCM encrypted at rest and injected strictly by{" "}
                <code className="font-mono">proxy.wakebox.io</code>. Containers never see your raw
                LLM keys.
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <select
                value={pkProvider}
                onChange={(e) => setPkProvider(e.target.value as ProviderFamily)}
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              >
                <option value="anthropic">Anthropic</option>
                <option value="openai">OpenAI</option>
                <option value="google">Google Gemini</option>
              </select>
              <input
                type="text"
                value={pkLabel}
                onChange={(e) => setPkLabel(e.target.value)}
                placeholder="Label (e.g. Production)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              />
              <input
                type="password"
                required
                value={pkValue}
                onChange={(e) => setPkValue(e.target.value)}
                placeholder="API key (sk-ant-... / sk-... / AIza...)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
            </div>
            <button
              type="submit"
              disabled={busy === "provider-key"}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "provider-key" ? "Saving..." : "Save provider key"}
            </button>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {providerKeys.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">
                No BYOK provider keys configured yet. Add an Anthropic, OpenAI, or Google key above
                so your agents can make LLM calls.
              </p>
            ) : (
              providerKeys.map((k) => (
                <div key={k.id} className="flex items-center justify-between px-4 py-3 text-xs">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium capitalize text-on-surface">{k.provider}</span>
                      <span className="text-on-surface-secondary">{k.label}</span>
                      {k.isDefault ? (
                        <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                          default
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      {k.keyHint}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteProviderKey(k.id)}
                    className="text-xs text-on-surface-muted hover:text-red-500"
                  >
                    Delete
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* 3. API KEYS */}
      {!loading && tab === "api-keys" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleCreateApiKey(e)}
            className="flex flex-wrap gap-2 rounded-lg border border-border p-4"
          >
            <input
              type="text"
              required
              value={apiKeyName}
              onChange={(e) => setApiKeyName(e.target.value)}
              placeholder="Key name (e.g. production-backend)"
              className="flex-1 rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
            />
            <button
              type="submit"
              disabled={busy === "api-key"}
              className="rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "api-key" ? "Creating..." : "Create API key"}
            </button>
          </form>

          {newApiKeyToken ? (
            <div className="space-y-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4 text-xs">
              <div className="font-semibold text-emerald-700 dark:text-emerald-300">
                Copy your new API key now (shown once)
              </div>
              <pre className="overflow-x-auto rounded border border-border bg-surface-inset p-2.5 font-mono text-[11px] text-on-surface">
                <code>{newApiKeyToken}</code>
              </pre>
            </div>
          ) : null}

          <div className="divide-y divide-border rounded-lg border border-border">
            {apiKeys.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">
                No programmatic API keys created yet. Mint a <code className="font-mono">wbk_</code>{" "}
                key to call <code className="font-mono">https://api.wakebox.io/v1</code> from your
                backend.
              </p>
            ) : (
              apiKeys.map((k) => (
                <div key={k.id} className="flex items-center justify-between px-4 py-3 text-xs">
                  <div>
                    <div className="font-medium text-on-surface">{k.name}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      {k.keyPrefix}… · created {new Date(k.createdAt).toLocaleDateString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteApiKey(k.id)}
                    className="text-xs text-on-surface-muted hover:text-red-500"
                  >
                    Revoke
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* 4. CUSTOMER STRIPE METERING (B2B2C) */}
      {!loading && tab === "stripe" ? (
        <div className="space-y-4">
          <div className="space-y-4 rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-xs font-semibold text-on-surface">
                  Customer Stripe Billing Meter Sync (B2B2C Rebilling)
                </h2>
                <p className="mt-0.5 text-xs text-on-surface-secondary">
                  Connect your own Stripe Restricted API Key (
                  <code className="font-mono">rk_live_...</code> or{" "}
                  <code className="font-mono">rk_test_...</code>) to push agent usage directly to
                  your Stripe Billing Meters.
                </p>
              </div>
              {stripeInt?.configured ? (
                <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  Connected ({stripeInt.keyHint})
                </span>
              ) : (
                <span className="rounded-full border border-border bg-surface-sunken px-2.5 py-0.5 text-[11px] text-on-surface-muted">
                  Not connected
                </span>
              )}
            </div>

            {stripeVerifyMsg ? (
              <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                {stripeVerifyMsg}
              </div>
            ) : null}

            <form
              onSubmit={(e) => void handleSaveStripeKey(e)}
              className="grid gap-2 sm:grid-cols-3"
            >
              <input
                type="password"
                required
                value={rkInput}
                onChange={(e) => setRkInput(e.target.value)}
                placeholder="rk_live_... or rk_test_..."
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
              <select
                value={deliveryMode}
                onChange={(e) => setDeliveryMode(e.target.value as "v1_events" | "v2_stream")}
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              >
                <option value="v1_events">Stripe v1 meter_events (default)</option>
                <option value="v2_stream">Stripe v2 meter_event_stream</option>
              </select>
              <button
                type="submit"
                disabled={busy === "stripe-save"}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "stripe-save"
                  ? "Saving..."
                  : stripeInt?.configured
                    ? "Rotate key"
                    : "Connect Stripe"}
              </button>
            </form>

            {stripeInt?.configured ? (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy === "stripe-test"}
                  onClick={() => void handleTestAndDiscoverStripe()}
                  className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-sunken disabled:opacity-50"
                >
                  {busy === "stripe-test" ? "Checking..." : "Test key & discover meters"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnectStripe()}
                  className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-red-500 hover:bg-red-500/10"
                >
                  Disconnect
                </button>
              </div>
            ) : null}
          </div>

          {stripeInt?.configured ? (
            <form
              onSubmit={(e) => void handleCreateRule(e)}
              className="space-y-3 rounded-lg border border-border p-4"
            >
              <h3 className="text-xs font-semibold text-on-surface">Add Billing Meter Rule</h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                <input
                  type="text"
                  required
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="Rule name"
                  className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
                />
                <select
                  value={ruleMetric}
                  onChange={(e) => setRuleMetric(e.target.value)}
                  className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
                >
                  <option value="ai_cost_microusd">AI Cost (micro-USD)</option>
                  <option value="ai_total_tokens">Total AI Tokens</option>
                  <option value="container_active_seconds">Awake Compute Seconds</option>
                  <option value="machine_turns">Machine Turns</option>
                  <option value="webhook_tool_calls">Webhook Tool Calls</option>
                </select>
                {discoveredMeters.length > 0 ? (
                  <select
                    value={ruleEventName}
                    onChange={(e) => setRuleEventName(e.target.value)}
                    className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                  >
                    {discoveredMeters.map((m) => (
                      <option key={m.id} value={m.eventName}>
                        {m.displayName} ({m.eventName})
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    required
                    value={ruleEventName}
                    onChange={(e) => setRuleEventName(e.target.value)}
                    placeholder="Stripe meter event_name"
                    className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                  />
                )}
                <input
                  type="number"
                  min="1"
                  value={ruleDivisor}
                  onChange={(e) => setRuleDivisor(e.target.value)}
                  placeholder="Unit divisor (e.g. 1000)"
                  className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                />
                <input
                  type="number"
                  value={ruleMarkupPct}
                  onChange={(e) => setRuleMarkupPct(e.target.value)}
                  placeholder="Markup % (e.g. 25)"
                  className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                />
              </div>
              <button
                type="submit"
                disabled={busy === "stripe-rule"}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "stripe-rule" ? "Saving..." : "Add meter rule"}
              </button>
            </form>
          ) : null}

          <div className="divide-y divide-border rounded-lg border border-border">
            {meterRules.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">
                No customer meter rules configured yet.
              </p>
            ) : (
              meterRules.map((r) => (
                <div key={r.id} className="flex items-center justify-between px-4 py-3 text-xs">
                  <div>
                    <div className="font-medium text-on-surface">{r.name}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      {r.metric} → {r.eventName} · divisor {r.unitDivisor} ·{" "}
                      {(r.markupBps / 100 - 100).toFixed(0)}% markup
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteRule(r.id)}
                    className="text-xs text-on-surface-muted hover:text-red-500"
                  >
                    Delete
                  </button>
                </div>
              ))
            )}
          </div>

          {deliveries.length > 0 ? (
            <div className="divide-y divide-border rounded-lg border border-border">
              <div className="flex items-center justify-between bg-surface px-4 py-2 text-[11px] font-medium text-on-surface-muted">
                <span>Recent Meter Deliveries ({deliveries.length})</span>
                {deliveries.some((d) => d.status === "failed" || d.status === "dlq") ? (
                  <button
                    type="button"
                    disabled={busy === "stripe-replay"}
                    onClick={() => void handleReplayDeliveries()}
                    className="cursor-pointer rounded border border-border px-2 py-0.5 text-[11px] text-on-surface hover:bg-surface-sunken disabled:opacity-50"
                  >
                    {busy === "stripe-replay" ? "Replaying..." : "Replay failed / DLQ"}
                  </button>
                ) : null}
              </div>
              {deliveries.slice(0, 10).map((d) => (
                <div key={d.id} className="flex items-center justify-between px-4 py-2.5 text-xs">
                  <span className="font-mono text-on-surface">
                    {d.eventName} · {d.stripeCustomerId} · value={d.value}
                  </span>
                  <span className="font-mono text-[11px] text-on-surface-muted">{d.status}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 5. WHITE-LABEL GIT CONNECT */}
      {!loading && tab === "branding" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleCreateBranding(e)}
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <div>
              <h2 className="text-xs font-semibold text-on-surface">
                Create White-Label Git Connect Profile
              </h2>
              <p className="mt-0.5 text-[11px] text-on-surface-muted">
                Point your custom domain CNAME to{" "}
                <code className="font-mono">connect-edge.wakebox.io</code> (Cloudflare for SaaS is
                active). Zero Wakebox trackers load on customer Connect pages.
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                required
                value={brandName}
                onChange={(e) => setBrandName(e.target.value)}
                placeholder="Profile slug (e.g. production)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
              <input
                type="text"
                required
                value={brandDisplay}
                onChange={(e) => setBrandDisplay(e.target.value)}
                placeholder="Display name (e.g. Acme Agents)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              />
              <input
                type="text"
                value={brandDomain}
                onChange={(e) => setBrandDomain(e.target.value)}
                placeholder="Custom domain (optional, e.g. connect.yourdomain.com)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
              <input
                type="url"
                value={brandSupportUrl}
                onChange={(e) => setBrandSupportUrl(e.target.value)}
                placeholder="Support URL (optional, https://...)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs text-on-surface-secondary">
                <input
                  type="checkbox"
                  checked={brandHidePowered}
                  onChange={(e) => setBrandHidePowered(e.target.checked)}
                />
                Hide "Powered by Wakebox" badge
              </label>
              <button
                type="submit"
                disabled={busy === "branding"}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "branding" ? "Creating..." : "Create profile"}
              </button>
            </div>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {profiles.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">
                No white-label branding profiles yet. Without one, Git Connect sessions use{" "}
                <code className="font-mono">connect.wakebox.io</code>.
              </p>
            ) : (
              profiles.map((p) => (
                <div key={p.id} className="flex items-center justify-between px-4 py-3 text-xs">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-on-surface">{p.displayName}</span>
                      <span className="font-mono text-[11px] text-on-surface-muted">{p.id}</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      {p.customDomain
                        ? `${p.customDomain} (${p.customDomainStatus}) → CNAME connect-edge.wakebox.io`
                        : "Hosted on connect.wakebox.io"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteBranding(p.id)}
                    className="text-xs text-on-surface-muted hover:text-red-500"
                  >
                    Delete
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* 6. ALERT CHANNELS */}
      {!loading && tab === "alerts" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleCreateChannel(e)}
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <div>
              <h2 className="text-xs font-semibold text-on-surface">Add Alert Channel</h2>
              <p className="mt-0.5 text-[11px] text-on-surface-muted">
                Receive deduplicated firing and resolved alerts for sustained CPU, memory pressure,
                budget caps, burn rate, and meter failures.
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                type="text"
                required
                value={chanName}
                onChange={(e) => setChanName(e.target.value)}
                placeholder="Channel name (e.g. ops-slack)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              />
              <select
                value={chanType}
                onChange={(e) =>
                  setChanType(e.target.value as "webhook" | "slack" | "email" | "pagerduty")
                }
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              >
                <option value="webhook">Webhook (HTTPS)</option>
                <option value="slack">Slack Incoming Webhook</option>
                <option value="email">Email</option>
                <option value="pagerduty">PagerDuty Routing Key</option>
              </select>
              <input
                type="text"
                required
                value={chanTarget}
                onChange={(e) => setChanTarget(e.target.value)}
                placeholder={
                  chanType === "email"
                    ? "alerts@company.com"
                    : chanType === "pagerduty"
                      ? "PagerDuty integration key"
                      : "https://hooks.slack.com/services/..."
                }
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
            </div>
            <button
              type="submit"
              disabled={busy === "channel"}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "channel" ? "Adding..." : "Add alert channel"}
            </button>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {channels.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">No alert channels configured yet.</p>
            ) : (
              channels.map((c) => (
                <div key={c.id} className="flex items-center justify-between px-4 py-3 text-xs">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-on-surface">{c.name}</span>
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-muted">
                        {c.type}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-on-surface-muted">
                      {c.enabled ? "Enabled" : "Disabled"} · added{" "}
                      {new Date(c.createdAt).toLocaleDateString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteChannel(c.id)}
                    className="text-xs text-on-surface-muted hover:text-red-500"
                  >
                    Delete
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* 7. BYO RUNNERS */}
      {!loading && tab === "runners" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleCreateRunner(e)}
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <div>
              <h2 className="text-xs font-semibold text-on-surface">
                Enroll Self-Hosted wakebox-runner ($0 compute)
              </h2>
              <p className="mt-0.5 text-[11px] text-on-surface-muted">
                Run agents on your own Linux hosts, VPCs, or Kubernetes using{" "}
                <code className="font-mono">registry.infrawrench.com/wakebox-runner:latest</code>{" "}
                with zero inbound ports required.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                required
                value={runnerName}
                onChange={(e) => setRunnerName(e.target.value)}
                placeholder="Runner name (e.g. prod-vpc-us-east)"
                className="flex-1 rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              />
              <button
                type="submit"
                disabled={busy === "runner"}
                className="rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "runner" ? "Minting..." : "Generate enrollment token"}
              </button>
            </div>
          </form>

          {newRunnerToken ? (
            <div className="space-y-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4 text-xs">
              <div className="font-semibold text-emerald-700 dark:text-emerald-300">
                Enrollment token created (shown once)
              </div>
              <pre className="overflow-x-auto rounded border border-border bg-surface-inset p-3 font-mono text-[11px] text-on-surface">
                <code>{`WAKEBOX_RUNNER_TOKEN=${newRunnerToken} docker run -d --name wakebox-runner -v /var/run/docker.sock:/var/run/docker.sock -e WAKEBOX_RUNNER_TOKEN registry.infrawrench.com/wakebox-runner:latest`}</code>
              </pre>
            </div>
          ) : null}

          <div className="divide-y divide-border rounded-lg border border-border">
            {runners.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">
                No self-hosted runners enrolled yet. Generate an enrollment token above to connect
                your first host.
              </p>
            ) : (
              runners.map((r) => (
                <div key={r.id} className="flex items-center justify-between px-4 py-3 text-xs">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-on-surface">{r.name}</span>
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-muted">
                        {r.status}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      {r.id} · token {r.tokenPrefix}…
                      {r.lastSeenAt
                        ? ` · seen ${new Date(r.lastSeenAt).toLocaleString()}`
                        : " · awaiting first heartbeat"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRevokeRunner(r.id)}
                    className="text-xs text-on-surface-muted hover:text-red-500"
                  >
                    Revoke
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export const Route = createFileRoute("/settings")({
  component: SettingsPage,
});
