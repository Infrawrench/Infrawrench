import { useSyncExternalStore } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { getWaitboxStore, subscribeWaitboxStore, updateWaitboxAgent } from "../lib/store";

function AgentsListPage() {
  const store = useSyncExternalStore(subscribeWaitboxStore, getWaitboxStore);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight text-on-surface">Agents</h1>
          <p className="mt-0.5 text-xs text-on-surface-secondary">
            Addressable OpenCode containers that sleep at $0 idle compute and wake on demand.
          </p>
        </div>
        <Link
          to="/agents/new"
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
        >
          New agent
        </Link>
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <div className="divide-y divide-border">
          {store.agents.map((agent) => {
            const pct = Math.min(
              100,
              Math.round((agent.spendUsd / Math.max(0.01, agent.budgetUsd)) * 100),
            );
            const awake = agent.status === "running" || agent.status === "waking";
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
                    <span className="font-mono text-[11px] text-on-surface-muted">{agent.id}</span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                        awake
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                          : "border-border bg-surface-sunken text-on-surface-secondary"
                      }`}
                    >
                      {awake ? "Awake" : "Sleeping"}
                    </span>
                    <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-muted">
                      {agent.runtimeMode === "byo_runner" ? "BYO runner" : agent.instanceTier}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-on-surface-muted">
                    <span className="font-mono">{agent.model}</span>
                    <span>·</span>
                    <span>{agent.lastActive}</span>
                  </div>
                </div>

                <div className="flex items-center gap-4">
                  <div className="w-32">
                    <div className="flex justify-between font-mono text-[11px] text-on-surface-secondary">
                      <span>${agent.spendUsd.toFixed(2)}</span>
                      <span className="text-on-surface-muted">/ ${agent.budgetUsd.toFixed(2)}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-sunken">
                      <div
                        className="h-full rounded-full bg-emerald-600"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      updateWaitboxAgent(agent.id, { status: awake ? "sleeping" : "running" })
                    }
                    className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-on-surface hover:bg-surface-sunken"
                  >
                    {awake ? "Sleep" : "Wake"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/agents/")({
  component: AgentsListPage,
});
