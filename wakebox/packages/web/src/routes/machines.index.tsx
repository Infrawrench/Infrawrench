import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { COMPUTE_DOWNRAMP_THRESHOLD_HOURS, MODEL_CATALOG } from "@infrawrench/wakebox-core";
import { PageSkeleton, SignInCard } from "../components/AppShell";
import {
  isAuthError,
  listMachines,
  sleepMachine,
  wakeMachine,
  type ApiMachineRecord,
} from "../lib/api";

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

function statusBadge(status: ApiMachineRecord["status"]): {
  readonly label: string;
  readonly className: string;
} {
  switch (status) {
    case "running":
    case "waking":
      return {
        label: status === "waking" ? "Waking" : "Awake",
        className: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
      };
    case "checkpointing":
      return {
        label: "Checkpointing",
        className: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
      };
    case "paused_budget":
      return {
        label: "Budget paused",
        className: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      };
    case "killed":
      return {
        label: "Killed",
        className: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
      };
    default:
      return {
        label: "Sleeping",
        className: "border-border bg-surface-sunken text-on-surface-secondary",
      };
  }
}

function MachinesListPage() {
  const [machines, setMachines] = useState<ApiMachineRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await listMachines();
      setMachines(res.machines);
      setAuthRequired(false);
    } catch (err) {
      if (isAuthError(err)) {
        setAuthRequired(true);
      } else {
        setError(err instanceof Error ? err.message : "Failed to load machines.");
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

  const handleToggleWake = async (machine: ApiMachineRecord) => {
    const awake = machine.status === "running" || machine.status === "waking";
    setBusyId(machine.id);
    setError(null);
    try {
      const updated = awake ? await sleepMachine(machine.id) : await wakeMachine(machine.id);
      setMachines((prev) => prev.map((m) => (m.id === machine.id ? updated : m)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update machine state.");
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
          <h1 className="text-base font-semibold tracking-tight text-on-surface">Machines</h1>
          <p className="mt-0.5 text-xs text-on-surface-secondary">
            Addressable agent machines with persistent threads that sleep at $0 idle compute and
            down-ramp ~53% after {COMPUTE_DOWNRAMP_THRESHOLD_HOURS}h/mo.
          </p>
        </div>
        <Link
          to="/machines/new"
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white no-underline hover:bg-emerald-700"
        >
          New machine
        </Link>
      </div>

      {error ? (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {machines.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-10 text-center">
          <h2 className="text-sm font-semibold text-on-surface">No machines yet</h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-on-surface-secondary">
            Create your first addressable machine container. It starts sleeping at $0/hr and wakes
            on demand whenever you send a message in any thread or trigger a schedule.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Link
              to="/machines/new"
              className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white no-underline hover:bg-emerald-700"
            >
              Create your first machine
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
            {machines.map((machine) => {
              const awake = machine.status === "running" || machine.status === "waking";
              const badge = statusBadge(machine.status);
              const budgetUsd = (machine.budget.max30dMicroUsd ?? 10_000_000) / 1_000_000;
              const awakeHours = (machine.periodAwakeSeconds / 3600).toFixed(1);
              return (
                <div
                  key={machine.id}
                  className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 hover:bg-surface-sunken/40"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <Link
                        to="/machines/$machineId"
                        params={{ machineId: machine.id }}
                        className="text-xs font-semibold text-on-surface hover:underline"
                      >
                        {machine.name}
                      </Link>
                      <span className="font-mono text-[11px] text-on-surface-muted">
                        {machine.id}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-muted">
                        {machine.runtimeMode === "byo_runner" ? "BYO runner" : machine.instanceTier}
                      </span>
                      {machine.sleepPolicy.neverSleep ? (
                        <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
                          Always-on
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-on-surface-muted">
                      <span className="font-medium text-on-surface-secondary">
                        {displayModelName(machine.model)}
                      </span>
                      <span className="font-mono text-[10px]">({machine.model})</span>
                      <span>·</span>
                      <span>
                        {awake ? "active now" : `last woken ${formatRelative(machine.lastWokeAt)}`}
                      </span>
                      <span>·</span>
                      <span className="font-mono">
                        {awakeHours}h awake this mo
                        {machine.periodAwakeSeconds >= COMPUTE_DOWNRAMP_THRESHOLD_HOURS * 3600
                          ? " (down-ramp active)"
                          : ""}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="text-right font-mono text-[11px] text-on-surface-muted">
                      cap ${budgetUsd.toFixed(2)}/30d
                    </div>
                    <button
                      type="button"
                      disabled={busyId === machine.id || machine.status === "paused_budget"}
                      onClick={() => void handleToggleWake(machine)}
                      className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-on-surface hover:bg-surface-sunken disabled:opacity-50"
                    >
                      {busyId === machine.id ? "..." : awake ? "Sleep" : "Wake"}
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

export const Route = createFileRoute("/machines/")({
  component: MachinesListPage,
});
