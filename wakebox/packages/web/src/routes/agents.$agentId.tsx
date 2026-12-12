/**
 * Live Agent Detail Page wired to `/v1/agents/:id/*`:
 *  - Calm header strip with live status pill, inline ModelPicker hot-swap,
 *    30d spend bar, and Wake/Sleep control.
 *  - Six tabs: Runs, Repos, Memories (editable while asleep), Schedules,
 *    Secrets (write-only tmpfs/env/header), and Limits & Danger Zone.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { INSTANCE_TIERS, type InstanceTier } from "@infrawrench/wakebox-core";
import { PageSkeleton, SignInCard } from "../components/AppShell";
import { ModelPicker } from "../components/ModelPicker";
import {
  createAgentMemory,
  createAgentSchedule,
  deleteAgent,
  deleteAgentMemory,
  deleteAgentSchedule,
  deleteAgentSecret,
  getAgent,
  getAgentUsage,
  isAuthError,
  listAgentMemories,
  listAgentRepos,
  listAgentRuns,
  listAgentSchedules,
  listAgentSecrets,
  putAgentSecret,
  sendAgentMessage,
  sleepAgent,
  updateAgent,
  wakeAgent,
  type ApiAgentMemory,
  type ApiAgentRecord,
  type ApiAgentRepo,
  type ApiAgentRun,
  type ApiAgentSchedule,
  type ApiAgentSecret,
  type ApiAgentUsage,
} from "../lib/api";

type TabId = "runs" | "repos" | "memories" | "schedules" | "secrets" | "limits";

const TABS: ReadonlyArray<{ readonly id: TabId; readonly label: string }> = [
  { id: "runs", label: "Runs" },
  { id: "repos", label: "Repos" },
  { id: "memories", label: "Memories" },
  { id: "schedules", label: "Schedules" },
  { id: "secrets", label: "Secrets" },
  { id: "limits", label: "Limits" },
];

function AgentDetailPage() {
  const { agentId } = Route.useParams();
  const navigate = useNavigate();

  const [agent, setAgent] = useState<ApiAgentRecord | null>(null);
  const [usage, setUsage] = useState<ApiAgentUsage | null>(null);
  const [runs, setRuns] = useState<ApiAgentRun[]>([]);
  const [memories, setMemories] = useState<ApiAgentMemory[]>([]);
  const [schedules, setSchedules] = useState<ApiAgentSchedule[]>([]);
  const [secrets, setSecrets] = useState<ApiAgentSecret[]>([]);
  const [repos, setRepos] = useState<ApiAgentRepo[]>([]);

  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>("runs");
  const [busy, setBusy] = useState<string | null>(null);

  // Forms
  const [prompt, setPrompt] = useState("");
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

  const [budgetCapUsd, setBudgetCapUsd] = useState("10");
  const [neverSleep, setNeverSleep] = useState(false);
  const [idleTimeoutSec, setIdleTimeoutSec] = useState("120");

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setError(null);
      try {
        const [a, u, r, m, sc, sec, rep] = await Promise.all([
          getAgent(agentId),
          getAgentUsage(agentId).catch(() => null),
          listAgentRuns(agentId).catch(() => ({ runs: [] })),
          listAgentMemories(agentId).catch(() => ({ memories: [] })),
          listAgentSchedules(agentId).catch(() => ({ schedules: [] })),
          listAgentSecrets(agentId).catch(() => ({ secrets: [] })),
          listAgentRepos(agentId).catch(() => ({ repos: [] })),
        ]);
        setAgent(a);
        setUsage(u);
        setRuns(r.runs);
        setMemories(m.memories);
        setSchedules(sc.schedules);
        setSecrets(sec.secrets);
        setRepos(rep.repos);
        if (!silent) {
          setBudgetCapUsd(String((a.budget.max30dMicroUsd ?? 10_000_000) / 1_000_000));
          setNeverSleep(Boolean(a.sleepPolicy.neverSleep));
          setIdleTimeoutSec(String(a.sleepPolicy.idleTimeoutSeconds || 120));
        }
        setAuthRequired(false);
      } catch (err) {
        if (isAuthError(err)) {
          setAuthRequired(true);
        } else if (!silent) {
          setError(err instanceof Error ? err.message : "Failed to load agent.");
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [agentId],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const hasActiveRun = runs.some(
    (r) => r.status === "queued" || r.status === "waking" || r.status === "running",
  );
  const isAwake = agent?.status === "running" || agent?.status === "waking";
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

  if (!agent) {
    return (
      <div className="space-y-3">
        <p className="text-xs text-on-surface-secondary">{error ?? "Agent not found."}</p>
        <Link to="/agents" className="text-xs text-emerald-600 underline">
          Back to agents
        </Link>
      </div>
    );
  }

  const awake = agent.status === "running" || agent.status === "waking";
  const spendUsd = (usage?.window30dMicroUsd ?? 0) / 1_000_000;
  const budgetUsd = (agent.budget.max30dMicroUsd ?? 10_000_000) / 1_000_000;
  const spendPct = Math.min(100, Math.round((spendUsd / Math.max(0.01, budgetUsd)) * 100));

  const handleModelChange = async (nextModel: string) => {
    setError(null);
    try {
      const updated = await updateAgent(agent.id, { model: nextModel });
      setAgent(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to switch model.");
    }
  };

  const handleToggleWake = async () => {
    setBusy("wake");
    setError(null);
    try {
      const updated = awake ? await sleepAgent(agent.id) : await wakeAgent(agent.id);
      setAgent(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to toggle container state.");
    } finally {
      setBusy(null);
    }
  };

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || busy) return;
    setBusy("send");
    setError(null);
    try {
      const run = await sendAgentMessage(agent.id, prompt.trim());
      setRuns((prev) => [run, ...prev]);
      setPrompt("");
      void loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message.");
    } finally {
      setBusy(null);
    }
  };

  const handleAddMemory = async (e: FormEvent) => {
    e.preventDefault();
    if (!memContent.trim() || busy) return;
    setBusy("memory");
    setError(null);
    try {
      const created = await createAgentMemory(agent.id, {
        scope: "agent",
        namespace: "default",
        key: memKey.trim() || "note",
        content: memContent.trim(),
        pinned: memPinned,
      });
      setMemories((prev) => [created, ...prev]);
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
      await deleteAgentMemory(agent.id, id);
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
      const created = await createAgentSchedule(agent.id, {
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

  const handleDeleteSchedule = async (id: string) => {
    setError(null);
    try {
      await deleteAgentSchedule(agent.id, id);
      setSchedules((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete schedule.");
    }
  };

  const handlePutSecret = async (e: FormEvent) => {
    e.preventDefault();
    if (!secretName.trim() || !secretValue.trim() || busy) return;
    setBusy("secret");
    setError(null);
    try {
      const saved = await putAgentSecret(agent.id, secretName.trim(), {
        value: secretValue,
        target: secretTarget,
      });
      setSecrets((prev) => [saved, ...prev.filter((s) => s.name !== saved.name)]);
      setSecretName("");
      setSecretValue("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save secret.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteSecret = async (name: string) => {
    setError(null);
    try {
      await deleteAgentSecret(agent.id, name);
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
      const updated = await updateAgent(agent.id, {
        budget: { ...agent.budget, max30dMicroUsd: capMicros },
        sleepPolicy: {
          idleTimeoutSeconds: timeoutSec,
          checkpointIntervalSeconds: agent.sleepPolicy.checkpointIntervalSeconds ?? 300,
          ...(agent.sleepPolicy.maxContinuousWakeSeconds !== undefined
            ? { maxContinuousWakeSeconds: agent.sleepPolicy.maxContinuousWakeSeconds }
            : {}),
          neverSleep,
        },
      });
      setAgent(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update limits.");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteAgent = async () => {
    if (!window.confirm(`Delete agent "${agent.name}" (${agent.id})?`)) return;
    setBusy("delete");
    try {
      await deleteAgent(agent.id);
      void navigate({ to: "/agents" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete agent.");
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
          <Link to="/agents" className="text-xs text-on-surface-muted hover:text-on-surface">
            Agents /
          </Link>
          <h1 className="text-sm font-semibold text-on-surface">{agent.name}</h1>
          <span className="font-mono text-[11px] text-on-surface-muted">{agent.id}</span>
          <span
            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
              awake
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-border bg-surface-sunken text-on-surface-secondary"
            }`}
          >
            {awake ? "Awake" : "Sleeping"}
          </span>
          {agent.sleepPolicy.neverSleep ? (
            <span className="rounded-full border border-sky-500/40 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
              Always-on
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
            </span>
            Live
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 text-[11px] text-on-surface-muted">
            <span>Model</span>
            <ModelPicker
              ariaLabel="Active model"
              value={agent.model}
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

          <button
            type="button"
            disabled={busy === "wake"}
            onClick={() => void handleToggleWake()}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {busy === "wake" ? "..." : awake ? "Checkpoint & Sleep" : "Wake"}
          </button>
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
            className={`-mb-px border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
              tab === t.id
                ? "border-emerald-600 text-on-surface"
                : "border-transparent text-on-surface-muted hover:text-on-surface"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Runs */}
      {tab === "runs" ? (
        <div className="space-y-4">
          <form onSubmit={(e) => void handleSend(e)} className="flex gap-2">
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={`Send a message to ${agent.name}...`}
              className="flex-1 rounded-md border border-border bg-surface-raised px-3 py-2 text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy === "send"}
              className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "send" ? "Sending..." : "Send"}
            </button>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {runs.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">
                No runs yet. Send a message above to wake the container.
              </p>
            ) : (
              runs.map((run) => (
                <div key={run.id} className="space-y-2 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-on-surface-muted">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-on-surface">{run.id}</span>
                      <span className="font-mono">{run.model}</span>
                      <span className="rounded border border-border px-1.5 py-0.5 text-[10px]">
                        {run.status}
                      </span>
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
                  ) : run.errorMessage ? (
                    <div className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
                      {run.errorMessage}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* Repos */}
      {tab === "repos" ? (
        <div className="rounded-lg border border-border p-4">
          <h2 className="text-xs font-semibold text-on-surface">Bound Git Repositories</h2>
          <p className="mt-1 text-[11px] text-on-surface-muted">
            Cloned through proxy.wakebox.io/git with single-repo scoping and zero tokens on disk.
            Bind repos via API (<code className="font-mono">POST /v1/agents/{agent.id}/repos</code>)
            or White-Label Git Connect.
          </p>
          <div className="mt-3 divide-y divide-border">
            {repos.length === 0 ? (
              <p className="py-3 text-xs text-on-surface-muted">No repositories bound yet.</p>
            ) : (
              repos.map((repo) => (
                <div key={repo.id} className="flex items-center justify-between py-2.5 text-xs">
                  <div>
                    <div className="font-mono font-medium text-on-surface">
                      {repo.repoOwner}/{repo.repoName}
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      {repo.provider} · {repo.targetPath} ({repo.defaultBranch})
                    </div>
                  </div>
                  <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-secondary">
                    {repo.permissions}
                  </span>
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
                Add memory (works while agent is sleeping)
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
                placeholder="Key (e.g. refund_policy)"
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
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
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
                      <span className="font-mono font-medium text-on-surface">{m.key}</span>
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

      {/* Schedules */}
      {tab === "schedules" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleAddSchedule(e)}
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <h2 className="text-xs font-semibold text-on-surface">
              Add cron schedule (Durable Object Alarm)
            </h2>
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
                placeholder="UTC or America/New_York"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
            </div>
            <input
              type="text"
              required
              value={schedPrompt}
              onChange={(e) => setSchedPrompt(e.target.value)}
              placeholder="Prompt to run when the schedule fires..."
              className="w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
            />
            <button
              type="submit"
              disabled={busy === "schedule"}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "schedule" ? "Saving..." : "Create schedule"}
            </button>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {schedules.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">No schedules configured yet.</p>
            ) : (
              schedules.map((s) => (
                <div key={s.id} className="flex items-start justify-between gap-3 p-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-medium text-on-surface">{s.name}</span>
                      <span className="font-mono text-[11px] text-on-surface-muted">
                        {s.cronExpression ?? s.kind} ({s.timezone})
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-on-surface-secondary">{s.prompt}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSchedule(s.id)}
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

      {/* Secrets */}
      {tab === "secrets" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handlePutSecret(e)}
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <h2 className="text-xs font-semibold text-on-surface">
              Store write-only container secret
            </h2>
            <p className="text-[11px] text-on-surface-muted">
              Values are encrypted at rest and never returned in API responses.
            </p>
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                type="text"
                required
                value={secretName}
                onChange={(e) => setSecretName(e.target.value)}
                placeholder="Name (e.g. LINEAR_API_KEY)"
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
              <select
                value={secretTarget}
                onChange={(e) => setSecretTarget(e.target.value as "file" | "env" | "http_header")}
                className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface"
              >
                <option value="file">RAM tmpfs file (/run/secrets)</option>
                <option value="env">Environment variable</option>
                <option value="http_header">Proxy HTTP header</option>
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
            <button
              type="submit"
              disabled={busy === "secret"}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy === "secret" ? "Encrypting..." : "Save secret"}
            </button>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {secrets.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">No container secrets stored yet.</p>
            ) : (
              secrets.map((sec) => (
                <div key={sec.id} className="flex items-center justify-between gap-3 p-4 text-xs">
                  <div>
                    <div className="font-mono font-medium text-on-surface">{sec.name}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      target: {sec.target} · v{sec.version} · {sec.format}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSecret(sec.name)}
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

      {/* Limits & Danger Zone */}
      {tab === "limits" ? (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleSaveLimits(e)}
            className="space-y-4 rounded-lg border border-border p-4 text-xs"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-xs text-on-surface">
                30-Day Hard Budget Cap (USD)
                <input
                  type="number"
                  min="0.1"
                  step="0.5"
                  value={budgetCapUsd}
                  onChange={(e) => setBudgetCapUsd(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                />
              </label>

              <label className="block text-xs text-on-surface">
                Managed Instance Tier
                <select
                  value={agent.instanceTier}
                  onChange={(e) =>
                    void updateAgent(agent.id, { instanceTier: e.target.value as InstanceTier })
                      .then(setAgent)
                      .catch((err) =>
                        setError(err instanceof Error ? err.message : "Failed to update tier."),
                      )
                  }
                  className="mt-1.5 w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
                >
                  {INSTANCE_TIERS.map((tier) => (
                    <option key={tier.id} value={tier.id}>
                      {tier.id} ({tier.vcpus} vCPU, {tier.ramGib} GiB, $
                      {tier.wakeboxHourlyUsd.toFixed(4)}/hr)
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs text-on-surface">
                Idle Sleep Timeout (seconds)
                <input
                  type="number"
                  min="10"
                  step="10"
                  disabled={neverSleep}
                  value={idleTimeoutSec}
                  onChange={(e) => setIdleTimeoutSec(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface disabled:opacity-50"
                />
              </label>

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
                    Disable automatic idle sleep. Compute bills continuously while running; you can
                    still sleep manually anytime.
                  </div>
                </div>
              </label>
            </div>

            <div className="flex items-center justify-between border-t border-border pt-3">
              <span className="text-[11px] text-on-surface-muted">
                Egress: <code className="font-mono">{agent.egressPolicy}</code> · Idle sleep:{" "}
                {agent.sleepPolicy.neverSleep
                  ? "disabled (always-on)"
                  : `${agent.sleepPolicy.idleTimeoutSeconds ?? 120}s`}
              </span>
              <button
                type="submit"
                disabled={busy === "limits"}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "limits" ? "Saving..." : "Save limits"}
              </button>
            </div>
          </form>

          <div className="flex items-center justify-between rounded-lg border border-red-500/30 bg-red-500/5 p-4 text-xs">
            <div>
              <div className="font-semibold text-on-surface">Delete agent</div>
              <div className="mt-0.5 text-on-surface-secondary">
                Stops container compute and stops base fee accrual immediately.
              </div>
            </div>
            <button
              type="button"
              disabled={busy === "delete"}
              onClick={() => void handleDeleteAgent()}
              className="rounded-md border border-red-500/40 bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
            >
              {busy === "delete" ? "Deleting..." : "Delete agent"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export const Route = createFileRoute("/agents/$agentId")({
  component: AgentDetailPage,
});
