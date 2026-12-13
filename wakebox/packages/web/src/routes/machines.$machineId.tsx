/**
 * Live Machine Detail Page wired to `/v1/machines/:id/*`:
 *  - Calm header strip with live status pill, inline ModelPicker hot-swap,
 *    30d spend bar, Resume button when paused on budget, and Wake/Sleep control.
 *  - Six tabs: Threads (multi-thread conversation & runs), Repos (with live
 *    Git Connect launcher, Sync & Unbind), Memories (editable while asleep),
 *    Schedules (with Run Now & Pause/Resume), Secrets (file/env/http_header),
 *    and Limits & Danger Zone.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  COMPUTE_DOWNRAMP_THRESHOLD_HOURS,
  INSTANCE_TIERS,
  type InstanceTier,
} from "@infrawrench/wakebox-core";
import { PageSkeleton, SignInCard } from "../components/AppShell";
import { ModelPicker } from "../components/ModelPicker";
import {
  cancelMachineRun,
  createConnectSession,
  createMachineMemory,
  createMachineSchedule,
  createMachineThread,
  deleteMachine,
  deleteMachineMemory,
  deleteMachineSchedule,
  deleteMachineSecret,
  deleteMachineThread,
  getMachine,
  getMachineUsage,
  getSession,
  isAuthError,
  listMachineMemories,
  listMachineRepos,
  listMachineRuns,
  listMachineSchedules,
  listMachineSecrets,
  listMachineThreads,
  putMachineSecret,
  resumeMachine,
  sendMachineMessage,
  sendThreadMessage,
  sleepMachine,
  syncMachineRepo,
  triggerMachineSchedule,
  unbindMachineRepo,
  updateMachine,
  updateMachineSchedule,
  wakeMachine,
  type ApiMachineMemory,
  type ApiMachineRecord,
  type ApiMachineRepo,
  type ApiMachineRun,
  type ApiMachineSchedule,
  type ApiMachineSecret,
  type ApiMachineThread,
  type ApiMachineUsage,
} from "../lib/api";

type TabId = "threads" | "repos" | "memories" | "schedules" | "secrets" | "limits";

const TABS: ReadonlyArray<{ readonly id: TabId; readonly label: string }> = [
  { id: "threads", label: "Threads" },
  { id: "repos", label: "Repos" },
  { id: "memories", label: "Memories" },
  { id: "schedules", label: "Schedules" },
  { id: "secrets", label: "Secrets" },
  { id: "limits", label: "Limits" },
];

function machineStatusBadge(status: ApiMachineRecord["status"]): {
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

function MachineDetailPage() {
  const { machineId } = Route.useParams();
  const navigate = useNavigate();

  const [machine, setMachine] = useState<ApiMachineRecord | null>(null);
  const [usage, setUsage] = useState<ApiMachineUsage | null>(null);
  const [threads, setThreads] = useState<ApiMachineThread[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [runs, setRuns] = useState<ApiMachineRun[]>([]);
  const [memories, setMemories] = useState<ApiMachineMemory[]>([]);
  const [schedules, setSchedules] = useState<ApiMachineSchedule[]>([]);
  const [secrets, setSecrets] = useState<ApiMachineSecret[]>([]);
  const [repos, setRepos] = useState<ApiMachineRepo[]>([]);

  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>("threads");
  const [busy, setBusy] = useState<string | null>(null);

  // Forms
  const [prompt, setPrompt] = useState("");
  const [newThreadTitle, setNewThreadTitle] = useState("");
  const [memKey, setMemKey] = useState("");
  const [memContent, setMemContent] = useState("");
  const [memPinned, setMemPinned] = useState(true);

  const [schedName, setSchedName] = useState("");
  const [schedCron, setSchedCron] = useState("0 9 * * 1-5");
  const [schedTz, setSchedTz] = useState("UTC");
  const [schedPrompt, setSchedPrompt] = useState("");

  const [secretName, setSecretName] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [secretTarget, setSecretTarget] = useState<"file" | "env" | "http_header">("file");
  const [secretHostAllowlist, setSecretHostAllowlist] = useState("");
  const [secretHeaderName, setSecretHeaderName] = useState("Authorization");

  const [repoPerm, setRepoPerm] = useState<"read" | "write_branch" | "write">("write_branch");

  const [budgetCapUsd, setBudgetCapUsd] = useState("10");
  const [neverSleep, setNeverSleep] = useState(false);
  const [idleTimeoutSec, setIdleTimeoutSec] = useState("120");
  const [tierSelection, setTierSelection] = useState<InstanceTier>("basic");

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setError(null);
      try {
        const [m, u, th, r, mem, sc, sec, rep] = await Promise.all([
          getMachine(machineId),
          getMachineUsage(machineId).catch(() => null),
          listMachineThreads(machineId).catch(() => ({ threads: [] })),
          listMachineRuns(machineId).catch(() => ({ runs: [] })),
          listMachineMemories(machineId).catch(() => ({ memories: [] })),
          listMachineSchedules(machineId).catch(() => ({ schedules: [] })),
          listMachineSecrets(machineId).catch(() => ({ secrets: [] })),
          listMachineRepos(machineId).catch(() => ({ repos: [] })),
        ]);
        setMachine(m);
        setUsage(u);
        setThreads(th.threads);
        setSelectedThreadId((prev) => {
          if (prev && th.threads.some((t) => t.id === prev)) return prev;
          return th.threads[0]?.id ?? null;
        });
        setRuns(r.runs);
        setMemories(mem.memories);
        setSchedules(sc.schedules);
        setSecrets(sec.secrets);
        setRepos(rep.repos);
        if (!silent) {
          setBudgetCapUsd(String((m.budget.max30dMicroUsd ?? 10_000_000) / 1_000_000));
          setNeverSleep(Boolean(m.sleepPolicy.neverSleep));
          setIdleTimeoutSec(String(m.sleepPolicy.idleTimeoutSeconds || 120));
          setTierSelection(m.instanceTier);
        }
        setAuthRequired(false);
      } catch (err) {
        if (isAuthError(err)) {
          setAuthRequired(true);
        } else if (!silent) {
          setError(err instanceof Error ? err.message : "Failed to load machine.");
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [machineId],
  );

  useEffect(() => {
    setSelectedThreadId(null);
    setLoading(true);
    void loadAll(false);
  }, [loadAll]);

  // Listen for Git Connect popup completion postMessage
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { readonly type?: string } | null;
      if (data?.type === "wakebox:connect:complete") {
        void loadAll(true);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [loadAll]);

  const hasActiveRun = runs.some(
    (r) => r.status === "queued" || r.status === "waking" || r.status === "running",
  );
  const isAwake = machine?.status === "running" || machine?.status === "waking";
  const pollIntervalMs = isAwake || hasActiveRun ? 2000 : 5000;

  useEffect(() => {
    if (authRequired || loading) return;
    const poll = () => {
      if (document.visibilityState === "visible") void loadAll(true);
    };
    const timer = window.setInterval(poll, pollIntervalMs);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("focus", poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("focus", poll);
    };
  }, [authRequired, loadAll, loading, pollIntervalMs]);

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

  if (!machine) {
    return (
      <div className="space-y-3">
        <p className="text-xs text-on-surface-secondary">{error ?? "Machine not found."}</p>
        <Link to="/machines" className="text-xs text-emerald-600 underline">
          Back to machines
        </Link>
      </div>
    );
  }

  const awake = machine.status === "running" || machine.status === "waking";
  const badge = machineStatusBadge(machine.status);
  const spendUsd = (usage?.window30dMicroUsd ?? 0) / 1_000_000;
  const budgetUsd = (machine.budget.max30dMicroUsd ?? 10_000_000) / 1_000_000;
  const spendPct = Math.min(100, Math.round((spendUsd / Math.max(0.01, budgetUsd)) * 100));
  const awakeHours = (machine.periodAwakeSeconds / 3600).toFixed(1);

  const activeThread = threads.find((t) => t.id === selectedThreadId) ?? null;
  const visibleRuns = selectedThreadId
    ? runs.filter((r) => r.threadId === selectedThreadId || r.sessionId === selectedThreadId)
    : runs;

  const handleModelChange = async (nextModel: string) => {
    setError(null);
    try {
      const updated = await updateMachine(machine.id, { model: nextModel });
      setMachine(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to switch model.");
    }
  };

  const handleToggleWake = async () => {
    setBusy("wake");
    setError(null);
    try {
      const updated = awake ? await sleepMachine(machine.id) : await wakeMachine(machine.id);
      setMachine(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to toggle container state.");
    } finally {
      setBusy(null);
    }
  };

  const handleResumeBudget = async () => {
    setBusy("resume");
    setError(null);
    try {
      const updated = await resumeMachine(machine.id);
      setMachine(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resume machine.");
    } finally {
      setBusy(null);
    }
  };

  const handleCreateThread = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setBusy("thread");
    setError(null);
    try {
      const created = await createMachineThread(machine.id, {
        ...(newThreadTitle.trim() ? { title: newThreadTitle.trim() } : {}),
      });
      setThreads((prev) => [created, ...prev]);
      setSelectedThreadId(created.id);
      setNewThreadTitle("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create thread.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteThread = async (threadId: string) => {
    setError(null);
    try {
      await deleteMachineThread(machine.id, threadId);
      setThreads((prev) => {
        const next = prev.filter((t) => t.id !== threadId);
        if (selectedThreadId === threadId) {
          setSelectedThreadId(next[0]?.id ?? null);
        }
        return next;
      });
      setRuns((prev) => prev.filter((r) => r.threadId !== threadId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete thread.");
    }
  };

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || busy) return;
    setBusy("send");
    setError(null);
    try {
      const run = selectedThreadId
        ? await sendThreadMessage(machine.id, selectedThreadId, prompt.trim())
        : await sendMachineMessage(machine.id, prompt.trim());
      setRuns((prev) => [run, ...prev]);
      if (run.threadId && run.threadId !== selectedThreadId) {
        setSelectedThreadId(run.threadId);
      }
      setPrompt("");
      void loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message.");
    } finally {
      setBusy(null);
    }
  };

  const handleCancelRun = async (runId: string) => {
    setError(null);
    try {
      const updated = await cancelMachineRun(machine.id, runId);
      setRuns((prev) => prev.map((r) => (r.id === runId ? updated : r)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel run.");
    }
  };

  const handleLaunchGitConnect = async () => {
    setBusy("connect-repo");
    setError(null);
    try {
      const sess = await getSession().catch(() => null);
      const endUserId = sess?.user?.id ?? "workspace_owner";
      const created = await createConnectSession({
        machineId: machine.id,
        endUserId,
        providers: ["github", "ombud"],
        permissions: repoPerm,
        ...(repoPerm === "write_branch" ? { allowedPushRefPrefix: "refs/heads/agent/" } : {}),
      });
      const connectUrl = new URL(created.url);
      connectUrl.searchParams.set("embed", "popup");
      connectUrl.searchParams.set("origin", window.location.origin);
      const popup = window.open(
        connectUrl.toString(),
        "wakebox_git_connect",
        "popup=yes,width=560,height=720",
      );
      if (!popup) {
        window.location.assign(connectUrl.toString());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start Git Connect session.");
    } finally {
      setBusy(null);
    }
  };

  const handleSyncRepo = async (bindingId: string) => {
    setBusy(`sync-${bindingId}`);
    setError(null);
    try {
      await syncMachineRepo(machine.id, bindingId);
      void loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sync repository.");
    } finally {
      setBusy(null);
    }
  };

  const handleUnbindRepo = async (bindingId: string) => {
    setError(null);
    try {
      await unbindMachineRepo(machine.id, bindingId);
      setRepos((prev) => prev.filter((r) => r.id !== bindingId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to unbind repository.");
    }
  };

  const handleAddMemory = async (e: FormEvent) => {
    e.preventDefault();
    if (!memContent.trim() || busy) return;
    setBusy("memory");
    setError(null);
    try {
      const created = await createMachineMemory(machine.id, {
        scope: "machine",
        namespace: "default",
        ...(memKey.trim() ? { key: memKey.trim() } : {}),
        content: memContent.trim(),
        pinned: memPinned,
      });
      setMemories((prev) => [created, ...prev.filter((m) => m.id !== created.id)]);
      setMemKey("");
      setMemContent("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save memory.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setError(null);
    try {
      await deleteMachineMemory(machine.id, id);
      setMemories((prev) => prev.filter((m) => m.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete memory.");
    }
  };

  const handleAddSchedule = async (e: FormEvent) => {
    e.preventDefault();
    if (!schedName.trim() || !schedPrompt.trim() || busy) return;
    setBusy("schedule");
    setError(null);
    try {
      const created = await createMachineSchedule(machine.id, {
        name: schedName.trim(),
        kind: "cron",
        cronExpression: schedCron.trim(),
        timezone: schedTz.trim() || "UTC",
        prompt: schedPrompt.trim(),
      });
      setSchedules((prev) => [created, ...prev]);
      setSchedName("");
      setSchedPrompt("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create schedule.");
    } finally {
      setBusy(null);
    }
  };

  const handleToggleSchedule = async (sched: ApiMachineSchedule) => {
    setError(null);
    try {
      const updated = await updateMachineSchedule(machine.id, sched.id, {
        enabled: !sched.enabled,
      });
      setSchedules((prev) => prev.map((s) => (s.id === sched.id ? updated : s)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update schedule.");
    }
  };

  const handleTriggerSchedule = async (scheduleId: string) => {
    setBusy(`sched-${scheduleId}`);
    setError(null);
    try {
      const run = await triggerMachineSchedule(machine.id, scheduleId);
      setRuns((prev) => [run, ...prev]);
      setTab("threads");
      if (run.threadId) setSelectedThreadId(run.threadId);
      void loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to trigger schedule.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    setError(null);
    try {
      await deleteMachineSchedule(machine.id, id);
      setSchedules((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete schedule.");
    }
  };

  const handlePutSecret = async (e: FormEvent) => {
    e.preventDefault();
    if (!secretName.trim() || !secretValue.trim() || busy) return;
    if (secretTarget === "http_header" && !secretHostAllowlist.trim()) {
      setError("Host allowlist is required for http_header secrets (e.g. api.stripe.com).");
      return;
    }
    setBusy("secret");
    setError(null);
    try {
      const saved = await putMachineSecret(machine.id, secretName.trim(), {
        value: secretValue,
        target: secretTarget,
        ...(secretTarget === "http_header"
          ? {
              httpHostAllowlist: secretHostAllowlist.trim(),
              httpHeaderName: secretHeaderName.trim() || "Authorization",
            }
          : {}),
      });
      setSecrets((prev) => [saved, ...prev.filter((s) => s.name !== saved.name)]);
      setSecretName("");
      setSecretValue("");
      setSecretHostAllowlist("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save secret.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteSecret = async (name: string) => {
    setError(null);
    try {
      await deleteMachineSecret(machine.id, name);
      setSecrets((prev) => prev.filter((s) => s.name !== name));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke secret.");
    }
  };

  const handleSaveLimits = async (e: FormEvent) => {
    e.preventDefault();
    setBusy("limits");
    setError(null);
    try {
      const capMicros = Math.max(100_000, Math.round(Number(budgetCapUsd || "10") * 1_000_000));
      const timeoutSec = neverSleep ? 0 : Math.max(10, Math.round(Number(idleTimeoutSec || "120")));
      const updated = await updateMachine(machine.id, {
        instanceTier: tierSelection,
        budget: { ...machine.budget, max30dMicroUsd: capMicros },
        sleepPolicy: {
          idleTimeoutSeconds: timeoutSec,
          checkpointIntervalSeconds: machine.sleepPolicy.checkpointIntervalSeconds ?? 300,
          ...(machine.sleepPolicy.maxContinuousWakeSeconds !== undefined
            ? { maxContinuousWakeSeconds: machine.sleepPolicy.maxContinuousWakeSeconds }
            : {}),
          neverSleep,
        },
      });
      setMachine(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update limits.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteMachine = async () => {
    if (!window.confirm(`Delete machine "${machine.name}" (${machine.id})?`)) return;
    setBusy("delete");
    try {
      await deleteMachine(machine.id);
      void navigate({ to: "/machines" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete machine.");
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      {error ? (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {/* Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/machines" className="text-xs text-on-surface-muted hover:text-on-surface">
            Machines /
          </Link>
          <h1 className="text-sm font-semibold text-on-surface">{machine.name}</h1>
          <span className="font-mono text-[11px] text-on-surface-muted">{machine.id}</span>
          <span
            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}
          >
            {badge.label}
          </span>
          {machine.sleepPolicy.neverSleep ? (
            <span className="rounded-full border border-sky-500/40 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
              Always-on
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 text-[11px] text-on-surface-muted">
            <span>Model</span>
            <ModelPicker
              ariaLabel="Active model"
              value={machine.model}
              onChange={(nextModel) => void handleModelChange(nextModel)}
              variant="compact"
            />
          </div>

          <div className="w-32">
            <div className="flex justify-between font-mono text-[11px]">
              <span className="text-on-surface">${spendUsd.toFixed(2)}</span>
              <span className="text-on-surface-muted">/ ${budgetUsd.toFixed(2)}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-sunken">
              <div
                className="h-full rounded-full bg-emerald-600"
                style={{ width: `${spendPct}%` }}
              />
            </div>
          </div>

          {machine.status === "paused_budget" ? (
            <button
              type="button"
              disabled={busy === "resume"}
              onClick={() => void handleResumeBudget()}
              className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {busy === "resume" ? "..." : "Resume"}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy === "wake"}
              onClick={() => void handleToggleWake()}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "wake" ? "..." : awake ? "Checkpoint & Sleep" : "Wake"}
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-border" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px cursor-pointer border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
              tab === t.id
                ? "border-emerald-600 text-on-surface"
                : "border-transparent text-on-surface-muted hover:text-on-surface"
            }`}
          >
            {t.label}
            {t.id === "threads" && threads.length > 0 ? (
              <span className="ml-1.5 font-mono text-[10px] text-on-surface-muted">
                {threads.length}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {/* Threads & Runs */}
      {tab === "threads" ? (
        <div className="grid gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
          {/* Thread Sidebar */}
          <aside className="space-y-3">
            <form onSubmit={(e) => void handleCreateThread(e)} className="flex gap-1.5">
              <input
                type="text"
                value={newThreadTitle}
                onChange={(e) => setNewThreadTitle(e.target.value)}
                placeholder="New thread title..."
                className="min-w-0 flex-1 rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy === "thread"}
                className="cursor-pointer rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                + New
              </button>
            </form>

            <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
              {threads.length === 0 ? (
                <p className="p-3 text-[11px] text-on-surface-muted">
                  No threads yet. Send a message on the right or click + New to start a thread.
                </p>
              ) : (
                threads.map((t) => {
                  const selected = selectedThreadId === t.id;
                  return (
                    <div
                      key={t.id}
                      className={`flex items-center justify-between gap-2 px-3 py-2.5 text-xs transition-colors ${
                        selected ? "bg-emerald-500/10" : "hover:bg-surface-sunken/40"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedThreadId(t.id)}
                        className="min-w-0 flex-1 cursor-pointer bg-transparent p-0 text-left"
                      >
                        <div className="truncate font-medium text-on-surface">{t.title}</div>
                        <div className="mt-0.5 font-mono text-[10px] text-on-surface-muted">
                          {t.messageCount} {t.messageCount === 1 ? "turn" : "turns"} · {t.id}
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete thread ${t.title}`}
                        onClick={() => void handleDeleteThread(t.id)}
                        className="cursor-pointer bg-transparent p-1 text-[11px] text-on-surface-muted hover:text-red-500"
                      >
                        ×
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Active Thread Conversation */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-4 py-2.5 text-xs">
              <div>
                <span className="font-semibold text-on-surface">
                  {activeThread ? activeThread.title : "New thread"}
                </span>
                {activeThread ? (
                  <span className="ml-2 font-mono text-[11px] text-on-surface-muted">
                    {activeThread.id}
                  </span>
                ) : null}
              </div>
              <span className="font-mono text-[11px] text-on-surface-muted">
                {activeThread?.modelOverride ?? machine.model}
              </span>
            </div>

            <form onSubmit={(e) => void handleSend(e)} className="flex gap-2">
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={
                  activeThread
                    ? `Message thread "${activeThread.title}"...`
                    : `Start a thread in ${machine.name}...`
                }
                className="flex-1 rounded-md border border-border bg-surface-raised px-3 py-2 text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy === "send"}
                className="cursor-pointer rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "send" ? "Sending..." : "Send"}
              </button>
            </form>

            <div className="divide-y divide-border rounded-lg border border-border">
              {visibleRuns.length === 0 ? (
                <p className="p-4 text-xs text-on-surface-muted">
                  No messages in this thread yet. Send a message above to wake the machine.
                </p>
              ) : (
                visibleRuns.map((run) => (
                  <div key={run.id} className="space-y-2 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-on-surface-muted">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-on-surface">{run.id}</span>
                        <span className="font-mono">{run.model}</span>
                        <span className="rounded border border-border px-1.5 py-0.5 text-[10px]">
                          {run.status}
                        </span>
                        {run.status === "running" ||
                        run.status === "queued" ||
                        run.status === "waking" ? (
                          <button
                            type="button"
                            onClick={() => void handleCancelRun(run.id)}
                            className="cursor-pointer rounded border border-border px-1.5 py-0.5 text-[10px] text-on-surface-muted hover:border-red-500/40 hover:text-red-500"
                          >
                            Cancel
                          </button>
                        ) : null}
                      </div>
                      <span className="font-mono">
                        ${(run.costMicroUsd / 1_000_000).toFixed(4)}
                        {run.computeActiveMs > 0 ? ` · ${run.computeActiveMs}ms` : ""} ·{" "}
                        {new Date(run.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-xs font-medium text-on-surface">{run.promptPreview}</p>
                    {run.outputText ? (
                      <div className="rounded-md border border-border bg-surface-inset p-3 text-xs leading-relaxed whitespace-pre-wrap text-on-surface-secondary">
                        {run.outputText}
                      </div>
                    ) : null}
                    {run.errorMessage ? (
                      <div className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
                        {run.errorMessage}
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Repos */}
      {tab === "repos" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4">
            <div>
              <h2 className="text-xs font-semibold text-on-surface">Bound Git Repositories</h2>
              <p className="mt-1 text-[11px] text-on-surface-muted">
                Cloned through <code className="font-mono">proxy.wakebox.io/git</code> with
                single-repo scoping and zero tokens on disk.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={repoPerm}
                onChange={(e) => setRepoPerm(e.target.value as "read" | "write_branch" | "write")}
                aria-label="Repository permissions"
                className="rounded-md border border-border bg-surface-raised px-2.5 py-1.5 font-mono text-xs text-on-surface"
              >
                <option value="read">read</option>
                <option value="write_branch">write_branch (agent/*)</option>
                <option value="write">write</option>
              </select>
              <button
                type="button"
                disabled={busy === "connect-repo"}
                onClick={() => void handleLaunchGitConnect()}
                className="cursor-pointer rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "connect-repo" ? "Opening..." : "Connect repository"}
              </button>
            </div>
          </div>

          <div className="divide-y divide-border rounded-lg border border-border">
            {repos.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">
                No repositories bound yet. Click &ldquo;Connect repository&rdquo; above to authorize
                GitHub or Ombud and pick a repo.
              </p>
            ) : (
              repos.map((repo) => (
                <div
                  key={repo.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-medium text-on-surface">
                        {repo.repoOwner}/{repo.repoName}
                      </span>
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-secondary">
                        {repo.permissions}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      {repo.provider} · {repo.targetPath} ({repo.defaultBranch})
                      {repo.lastSyncedAt
                        ? ` · synced ${new Date(repo.lastSyncedAt).toLocaleString()}`
                        : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy === `sync-${repo.id}`}
                      onClick={() => void handleSyncRepo(repo.id)}
                      className="cursor-pointer rounded-md border border-border px-2.5 py-1 text-xs text-on-surface-secondary hover:bg-surface-sunken hover:text-on-surface disabled:opacity-50"
                    >
                      {busy === `sync-${repo.id}` ? "Syncing..." : "Sync"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleUnbindRepo(repo.id)}
                      className="cursor-pointer text-xs text-on-surface-muted hover:text-red-500"
                    >
                      Unbind
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* Memories */}
      {tab === "memories" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleAddMemory(e)}
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-on-surface">
                Add memory (works while machine is sleeping)
              </h2>
              <label className="flex items-center gap-1.5 text-xs text-on-surface-secondary">
                <input
                  type="checkbox"
                  checked={memPinned}
                  onChange={(e) => setMemPinned(e.target.checked)}
                />
                Pin into system prompt
              </label>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                type="text"
                value={memKey}
                onChange={(e) => setMemKey(e.target.value)}
                placeholder="Key (optional, e.g. refund_policy)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
              <input
                type="text"
                value={memContent}
                onChange={(e) => setMemContent(e.target.value)}
                placeholder="Memory fact or rule..."
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface sm:col-span-2"
              />
            </div>
            <button
              type="submit"
              disabled={busy === "memory"}
              className="cursor-pointer rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "memory" ? "Saving..." : "Save memory"}
            </button>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {memories.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">No centralized memories yet.</p>
            ) : (
              memories.map((m) => (
                <div key={m.id} className="flex items-start justify-between gap-3 p-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="font-mono font-medium text-on-surface">{m.key ?? m.id}</span>
                      <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-on-surface-muted">
                        {m.scope}
                      </span>
                      {m.pinned ? (
                        <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                          pinned
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-on-surface-secondary">{m.content}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteMemory(m.id)}
                    className="cursor-pointer text-xs text-on-surface-muted hover:text-red-500"
                  >
                    Delete
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* Schedules */}
      {tab === "schedules" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleAddSchedule(e)}
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <h2 className="text-xs font-semibold text-on-surface">Add Scheduled Cron</h2>
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                type="text"
                required
                value={schedName}
                onChange={(e) => setSchedName(e.target.value)}
                placeholder="Name (e.g. morning-digest)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              />
              <input
                type="text"
                required
                value={schedCron}
                onChange={(e) => setSchedCron(e.target.value)}
                placeholder="0 9 * * 1-5"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
              <input
                type="text"
                value={schedTz}
                onChange={(e) => setSchedTz(e.target.value)}
                placeholder="UTC"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
            </div>
            <input
              type="text"
              required
              value={schedPrompt}
              onChange={(e) => setSchedPrompt(e.target.value)}
              placeholder="Prompt to run when the schedule wakes this machine..."
              className="w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
            />
            <button
              type="submit"
              disabled={busy === "schedule"}
              className="cursor-pointer rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "schedule" ? "Creating..." : "Create schedule"}
            </button>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {schedules.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">No schedules configured.</p>
            ) : (
              schedules.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-on-surface">{s.name}</span>
                      <span className="font-mono text-[11px] text-on-surface-muted">
                        {s.cronExpression ?? "one-shot"} ({s.timezone})
                      </span>
                      {!s.enabled ? (
                        <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-on-surface-muted">
                          paused
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-on-surface-secondary">{s.prompt}</p>
                    {s.nextRunAt ? (
                      <p className="mt-0.5 font-mono text-[10px] text-on-surface-muted">
                        Next: {new Date(s.nextRunAt).toLocaleString()}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy === `sched-${s.id}`}
                      onClick={() => void handleTriggerSchedule(s.id)}
                      className="cursor-pointer rounded-md border border-border px-2.5 py-1 text-xs text-on-surface-secondary hover:bg-surface-sunken hover:text-on-surface disabled:opacity-50"
                    >
                      {busy === `sched-${s.id}` ? "Running..." : "Run now"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleSchedule(s)}
                      className="cursor-pointer rounded-md border border-border px-2.5 py-1 text-xs text-on-surface-secondary hover:bg-surface-sunken"
                    >
                      {s.enabled ? "Pause" : "Resume"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSchedule(s.id)}
                      className="cursor-pointer text-xs text-on-surface-muted hover:text-red-500"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* Secrets */}
      {tab === "secrets" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handlePutSecret(e)}
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <h2 className="text-xs font-semibold text-on-surface">
              Add or Rotate Machine Secret (Write-Only)
            </h2>
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                type="text"
                required
                value={secretName}
                onChange={(e) => setSecretName(e.target.value)}
                placeholder="Secret name (e.g. STRIPE_KEY)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
              <select
                value={secretTarget}
                onChange={(e) => setSecretTarget(e.target.value as "file" | "env" | "http_header")}
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              >
                <option value="file">/run/secrets/ tmpfs file</option>
                <option value="env">Container env var</option>
                <option value="http_header">Proxy http_header (zero-exposure)</option>
              </select>
              <input
                type="password"
                required
                value={secretValue}
                onChange={(e) => setSecretValue(e.target.value)}
                placeholder="Secret value..."
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
            </div>
            {secretTarget === "http_header" ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  required
                  value={secretHostAllowlist}
                  onChange={(e) => setSecretHostAllowlist(e.target.value)}
                  placeholder="Allowed host (e.g. api.customer.com)"
                  className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                />
                <input
                  type="text"
                  value={secretHeaderName}
                  onChange={(e) => setSecretHeaderName(e.target.value)}
                  placeholder="Header name (default Authorization)"
                  className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                />
              </div>
            ) : null}
            <button
              type="submit"
              disabled={busy === "secret"}
              className="cursor-pointer rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "secret" ? "Saving..." : "Save secret"}
            </button>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {secrets.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">No runtime secrets mounted.</p>
            ) : (
              secrets.map((sec) => (
                <div key={sec.id} className="flex items-center justify-between p-4 text-xs">
                  <div>
                    <div className="font-mono font-medium text-on-surface">{sec.name}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      target={sec.target}
                      {sec.httpHostAllowlist ? ` · host=${sec.httpHostAllowlist}` : ""}
                      {sec.httpHeaderName ? ` · header=${sec.httpHeaderName}` : ""} · v{sec.version}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSecret(sec.name)}
                    className="cursor-pointer text-xs text-on-surface-muted hover:text-red-500"
                  >
                    Revoke
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* Limits & Danger Zone */}
      {tab === "limits" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleSaveLimits(e)}
            className="space-y-4 rounded-lg border border-border p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-on-surface">
                Compute Tier, Sleep Policy & Spend Caps
              </h2>
              <span className="font-mono text-[11px] text-on-surface-muted">
                {awakeHours}h / {COMPUTE_DOWNRAMP_THRESHOLD_HOURS}h standard this month
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs text-on-surface-secondary">Instance Tier</label>
                <select
                  value={tierSelection}
                  onChange={(e) => setTierSelection(e.target.value as InstanceTier)}
                  className="mt-1 w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                >
                  {INSTANCE_TIERS.map((tier) => (
                    <option key={tier.id} value={tier.id}>
                      {tier.id} (${tier.wakeboxHourlyUsd.toFixed(4)}/hr → $
                      {tier.after30hHourlyUsd.toFixed(4)}/hr · ${tier.monthly24x7Usd.toFixed(2)}/mo
                      24/7)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-on-surface-secondary">
                  30-Day LLM Spend Cap (USD)
                </label>
                <input
                  type="number"
                  min="0.1"
                  step="0.5"
                  value={budgetCapUsd}
                  onChange={(e) => setBudgetCapUsd(e.target.value)}
                  className="mt-1 w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                />
              </div>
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
                  Keep this container running continuously without idle auto-sleep. Hours past
                  30h/mo automatically down-ramp by ~53%.
                </div>
              </div>
            </label>

            {!neverSleep ? (
              <div>
                <label className="block text-xs text-on-surface-secondary">
                  Idle Sleep Timeout (seconds)
                </label>
                <input
                  type="number"
                  min="10"
                  step="10"
                  value={idleTimeoutSec}
                  onChange={(e) => setIdleTimeoutSec(e.target.value)}
                  className="mt-1 w-40 rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                />
              </div>
            ) : null}

            <button
              type="submit"
              disabled={busy === "limits"}
              className="cursor-pointer rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "limits" ? "Saving..." : "Save limits"}
            </button>
          </form>

          <div className="flex items-center justify-between rounded-lg border border-red-500/30 bg-red-500/5 p-4">
            <div>
              <h3 className="text-xs font-semibold text-red-600 dark:text-red-400">
                Delete Machine
              </h3>
              <p className="mt-0.5 text-[11px] text-on-surface-muted">
                Immediately stops any running container and stops monthly base fee accrual.
              </p>
            </div>
            <button
              type="button"
              disabled={busy === "delete"}
              onClick={() => void handleDeleteMachine()}
              className="cursor-pointer rounded-md border border-red-500/40 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-500/10 dark:text-red-400"
            >
              {busy === "delete" ? "Deleting..." : "Delete machine"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export const Route = createFileRoute("/machines/$machineId")({
  component: MachineDetailPage,
});
