import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { MODEL_CATALOG } from "@infrawrench/wakebox-core";
import { PageSkeleton, SignInCard } from "../components/AppShell";
import { isAuthError, listAgents, sleepAgent, wakeAgent, type ApiAgentRecord } from "../lib/api";

function formatRelative(iso: string | null): string {
  if (!iso) return "never woken";
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function displayModelName(modelId: string): string {
  const found = MODEL_CATALOG.find((m) => m.id === modelId || m.upstreamModel === modelId);
  return found ? found.displayName : modelId;
}

function AgentsListPage() {
  const [agents, setAgents] = useState<ApiAgentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await listAgents();
      setAgents(res.agents);
      setAuthRequired(false);
    } catch (err) {
      if (isAuthError(err)) {
        setAuthRequired(true);
      } else {
        setError(err instanceof Error ? err.message : "Failed to load agents.");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = window.setInterval(poll, 3000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("focus", poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("focus", poll);
    };
  }, [load]);

  const handleToggleWake = async (agent: ApiAgentRecord) => {
    const awake = agent.status === "running" || agent.status === "waking";
    setBusyId(agent.id);
    setError(null);
    try {
      const updated = awake ? await sleepAgent(agent.id) : await wakeAgent(agent.id);
      setAgents((prev) => prev.map((a) => (a.id === agent.id ? updated : a)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update agent state.");
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return <PageSkeleton rows={3} />;
  }

  if (authRequired) {
    return (
      <div className="py-10">
        <SignInCard />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-base font-semibold tracking-tight text-on-surface">Agents</h1>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
              </span>
              Live
            </span>
          </div>
          <p className="mt-0.5 text-xs text-on-surface-secondary">
            Addressable agent containers that sleep at $0 idle compute and wake on demand.
          </p>
        </div>
        <Link
          to="/agents/new"
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white no-underline hover:bg-emerald-700"
        >
          New agent
        </Link>
      </div>

      {error ? (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {agents.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-10 text-center">
          <h2 className="text-sm font-semibold text-on-surface">No agents yet</h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-on-surface-secondary">
            Create your first addressable agent container. It starts sleeping at $0/hr and wakes on
            demand when you send a message or trigger a schedule.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Link
              to="/agents/new"
              className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white no-underline hover:bg-emerald-700"
            >
              Create your first agent
            </Link>
            <Link
              to="/settings"
              className="rounded-md border border-border px-4 py-2 text-xs font-medium text-on-surface no-underline hover:bg-surface-sunken"
            >
              Configure provider keys
            </Link>
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border">
          <div className="divide-y divide-border">
            {agents.map((agent) => {
              const awake = agent.status === "running" || agent.status === "waking";
              const budgetUsd = (agent.budget.max30dMicroUsd ?? 10_000_000) / 1_000_000;
              return (
                <div
                  key={agent.id}
                  className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 hover:bg-surface-sunken/40"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <Link
                        to="/agents/$agentId"
                        params={{ agentId: agent.id }}
                        className="text-xs font-semibold text-on-surface hover:underline"
                      >
                        {agent.name}
                      </Link>
                      <span className="font-mono text-[11px] text-on-surface-muted">
                        {agent.id}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                          awake
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : agent.status === "paused_budget"
                              ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                              : "border-border bg-surface-sunken text-on-surface-secondary"
                        }`}
                      >
                        {awake
                          ? "Awake"
                          : agent.status === "paused_budget"
                            ? "Budget paused"
                            : "Sleeping"}
                      </span>
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-muted">
                        {agent.runtimeMode === "byo_runner" ? "BYO runner" : agent.instanceTier}
                      </span>
                      {agent.sleepPolicy.neverSleep ? (
                        <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
                          Always-on
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-on-surface-muted">
                      <span className="font-medium text-on-surface-secondary">
                        {displayModelName(agent.model)}
                      </span>
                      <span className="font-mono text-[10px]">({agent.model})</span>
                      <span>·</span>
                      <span>
                        {awake ? "active now" : `last woken ${formatRelative(agent.lastWokeAt)}`}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="text-right font-mono text-[11px] text-on-surface-muted">
                      cap ${budgetUsd.toFixed(2)}/30d
                    </div>
                    <button
                      type="button"
                      disabled={busyId === agent.id}
                      onClick={() => void handleToggleWake(agent)}
                      className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-on-surface hover:bg-surface-sunken disabled:opacity-50"
                    >
                      {busyId === agent.id ? "..." : awake ? "Sleep" : "Wake"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export const Route = createFileRoute("/agents/")({
  component: AgentsListPage,
});
