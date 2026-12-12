/**
 * 3-field Agent Creation wired directly to `POST /v1/agents`.
 * Strictly 3 fields: Name, Model (custom searchable picker), System Prompt.
 */
import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { MODEL_CATALOG } from "@infrawrench/wakebox-core";
import { PageSkeleton, SignInCard } from "../components/AppShell";
import { ModelPicker } from "../components/ModelPicker";
import { createAgent, getSession, isAuthError } from "../lib/api";

function NewAgentPage() {
  const navigate = useNavigate();
  const [authState, setAuthState] = useState<"checking" | "authed" | "unauthed">("checking");
  const [name, setName] = useState("");
  const [model, setModel] = useState(MODEL_CATALOG[0]!.id);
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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const created = await createAgent({
        name: name.trim(),
        model,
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
      void navigate({ to: "/agents/$agentId", params: { agentId: created.id } });
    } catch (err) {
      if (isAuthError(err)) {
        window.location.assign("/auth/sign-in");
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to create agent.");
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <Link to="/agents" className="text-xs text-on-surface-muted hover:text-on-surface">
          ← Back to agents
        </Link>
        <h1 className="mt-2 text-base font-semibold tracking-tight text-on-surface">
          Create an agent
        </h1>
        <p className="mt-1 text-xs text-on-surface-secondary">
          Three fields to launch. Idle sleep (2m), R2 workspace persistence, centralized memories,
          and safe defaults are already configured.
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
          <label htmlFor="agent-name" className="block text-xs font-medium text-on-surface">
            Name
          </label>
          <input
            id="agent-name"
            type="text"
            required
            placeholder="e.g. billing-ops"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1.5 w-full rounded-md border border-border bg-surface-raised px-3 py-2 text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="agent-model" className="block text-xs font-medium text-on-surface">
            Model
          </label>
          <div className="mt-1.5">
            <ModelPicker id="agent-model" value={model} onChange={setModel} variant="full" />
          </div>
          <p className="mt-1 text-[11px] text-on-surface-muted">
            Hot-swappable anytime with zero container restart.
          </p>
        </div>

        <div>
          <label htmlFor="agent-prompt" className="block text-xs font-medium text-on-surface">
            System Prompt
          </label>
          <textarea
            id="agent-prompt"
            rows={5}
            placeholder="Describe what this agent owns, which tools it should prefer, and its guardrails..."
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
              time. Compute bills continuously while running.
            </div>
          </div>
        </label>

        <div className="flex items-center justify-between border-t border-border pt-4">
          <span className="text-[11px] text-on-surface-muted">
            {neverSleep
              ? "Always-on · never sleeps on idle"
              : "Starts sleeping at $0/hr · wakes on first message"}
          </span>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create agent"}
          </button>
        </div>
      </form>
    </div>
  );
}

export const Route = createFileRoute("/agents/new")({
  component: NewAgentPage,
});
