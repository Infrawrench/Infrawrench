/**
 * Machine Creation wired directly to `POST /v1/machines`.
 */
import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { INSTANCE_TIERS, MODEL_CATALOG, type InstanceTier } from "@infrawrench/wakebox-core";
import { PageSkeleton, SignInCard } from "../components/AppShell";
import { ModelPicker } from "../components/ModelPicker";
import { createMachine, getSession, isAuthError } from "../lib/api";

function NewMachinePage() {
  const navigate = useNavigate();
  const [authState, setAuthState] = useState<"checking" | "authed" | "unauthed">("checking");
  const [name, setName] = useState("");
  const [model, setModel] = useState(MODEL_CATALOG[0]!.id);
  const [instanceTier, setInstanceTier] = useState<InstanceTier>("basic");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [neverSleep, setNeverSleep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getSession()
      .then((s) => {
        if (!cancelled) setAuthState(s.user ? "authed" : "unauthed");
      })
      .catch(() => {
        if (!cancelled) setAuthState("unauthed");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (authState === "checking") {
    return <PageSkeleton rows={2} />;
  }

  if (authState === "unauthed") {
    return (
      <div className="py-10">
        <SignInCard />
      </div>
    );
  }

  const selectedTierSpec = INSTANCE_TIERS.find((t) => t.id === instanceTier) ?? INSTANCE_TIERS[1]!;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const created = await createMachine({
        name: name.trim(),
        model,
        instanceTier,
        systemPrompt: systemPrompt.trim(),
        ...(neverSleep
          ? {
              sleepPolicy: {
                idleTimeoutSeconds: 0,
                checkpointIntervalSeconds: 300,
                neverSleep: true,
              },
            }
          : {}),
      });
      void navigate({ to: "/machines/$machineId", params: { machineId: created.id } });
    } catch (err) {
      if (isAuthError(err)) {
        window.location.assign("/auth/sign-in");
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to create machine.");
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <Link to="/machines" className="text-xs text-on-surface-muted hover:text-on-surface">
          ← Back to machines
        </Link>
        <h1 className="mt-2 text-base font-semibold tracking-tight text-on-surface">
          Create a machine
        </h1>
        <p className="mt-1 text-xs text-on-surface-secondary">
          Addressable Linux container with multi-thread conversation history, idle sleep at $0/hr,
          and automatic ~53% compute down-ramp after 30 awake hours per month.
        </p>
      </div>

      {error ? (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-4 rounded-lg border border-border p-5"
      >
        <div>
          <label htmlFor="machine-name" className="block text-xs font-medium text-on-surface">
            Name
          </label>
          <input
            id="machine-name"
            type="text"
            required
            placeholder="e.g. billing-ops"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1.5 w-full rounded-md border border-border bg-surface-raised px-3 py-2 text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="machine-model" className="block text-xs font-medium text-on-surface">
            Model
          </label>
          <div className="mt-1.5">
            <ModelPicker id="machine-model" value={model} onChange={setModel} variant="full" />
          </div>
          <p className="mt-1 text-[11px] text-on-surface-muted">
            Hot-swappable anytime at the machine or thread level with zero restart.
          </p>
        </div>

        <div>
          <label htmlFor="machine-tier" className="block text-xs font-medium text-on-surface">
            Instance Tier
          </label>
          <select
            id="machine-tier"
            value={instanceTier}
            onChange={(e) => setInstanceTier(e.target.value as InstanceTier)}
            className="mt-1.5 w-full rounded-md border border-border bg-surface-raised px-3 py-2 font-mono text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
          >
            {INSTANCE_TIERS.map((tier) => (
              <option key={tier.id} value={tier.id}>
                {tier.id} · {tier.vcpus} vCPU / {tier.ramGib} GiB · $
                {tier.wakeboxHourlyUsd.toFixed(4)}
                /hr first 30h → ${tier.after30hHourlyUsd.toFixed(4)}/hr after ($
                {tier.monthly24x7Usd.toFixed(2)}/mo 24/7)
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-on-surface-muted">
            {selectedTierSpec.vcpus} vCPU · {selectedTierSpec.ramGib} GiB RAM ·{" "}
            {selectedTierSpec.diskGb} GB disk · ${selectedTierSpec.monthly24x7Usd.toFixed(2)}/mo max
            if awake 24/7.
          </p>
        </div>

        <div>
          <label htmlFor="machine-prompt" className="block text-xs font-medium text-on-surface">
            System Prompt
          </label>
          <textarea
            id="machine-prompt"
            rows={5}
            placeholder="Describe what this machine owns, which tools it should prefer, and its guardrails..."
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            className="mt-1.5 w-full rounded-md border border-border bg-surface-raised px-3 py-2 text-xs leading-relaxed text-on-surface focus:border-emerald-600 focus:outline-none"
          />
        </div>

        <label className="flex items-start gap-2.5 rounded-md border border-border bg-surface p-3 text-xs">
          <input
            type="checkbox"
            checked={neverSleep}
            onChange={(e) => setNeverSleep(e.target.checked)}
            className="mt-0.5"
          />
          <div>
            <div className="font-medium text-on-surface">Never sleep (always-on)</div>
            <div className="mt-0.5 text-[11px] text-on-surface-muted">
              Keep the container running continuously instead of sleeping after 2 minutes of idle
              time. After 30 hours/mo, compute automatically down-ramps to $
              {selectedTierSpec.after30hHourlyUsd.toFixed(4)}/hr (~$
              {selectedTierSpec.monthly24x7Usd.toFixed(2)}/mo 24/7).
            </div>
          </div>
        </label>

        <div className="flex items-center justify-between border-t border-border pt-4">
          <span className="text-[11px] text-on-surface-muted">
            {neverSleep
              ? `Always-on · ~$${selectedTierSpec.monthly24x7Usd.toFixed(2)}/mo 24/7`
              : "Starts sleeping at $0/hr · wakes on first thread message"}
          </span>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create machine"}
          </button>
        </div>
      </form>
    </div>
  );
}

export const Route = createFileRoute("/machines/new")({
  component: NewMachinePage,
});
