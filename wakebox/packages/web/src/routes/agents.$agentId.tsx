/**
 * Calm Agent Detail Page:
 *  - One clean header strip: Status pill (Sleeping / Awake), inline Model
 *    dropdown for zero-restart hot-swap, compact spend bar ($1.42 / $10.00),
 *    and primary Wake/Sleep action.
 *  - Six focused tabs: Runs (sentence-buffered streaming), Tools & Repos,
 *    Memories (editable without waking), Schedules, Secrets, Limits.
 */
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  addWakeboxMemory,
  deleteWakeboxMemory,
  getWakeboxStore,
  MODEL_CATALOG,
  runSentenceBufferedTurn,
  subscribeWakeboxStore,
  updateWakeboxAgent,
} from "../lib/store";

type TabId = "runs" | "tools" | "memories" | "schedules" | "secrets" | "limits";

const TABS: ReadonlyArray<{ readonly id: TabId; readonly label: string }> = [
  { id: "runs", label: "Runs" },
  { id: "tools", label: "Tools & Repos" },
  { id: "memories", label: "Memories" },
  { id: "schedules", label: "Schedules" },
  { id: "secrets", label: "Secrets" },
  { id: "limits", label: "Limits" },
];

function AgentDetailPage() {
  const { agentId } = Route.useParams();
  const store = useSyncExternalStore(subscribeWakeboxStore, getWakeboxStore);
  const [tab, setTab] = useState<TabId>("runs");
  const [prompt, setPrompt] = useState("");
  const [memKey, setMemKey] = useState("");
  const [memContent, setMemContent] = useState("");
  const [memPinned, setMemPinned] = useState(true);

  const agent = store.agents.find((a) => a.id === agentId);
  if (!agent) {
    return (
      <div className="space-y-3">
        <p className="text-xs text-on-surface-secondary">Agent not found.</p>
        <Link to="/agents" className="text-xs text-emerald-600 underline">
          Back to agents
        </Link>
      </div>
    );
  }

  const awake = agent.status === "running" || agent.status === "waking";
  const spendPct = Math.min(
    100,
    Math.round((agent.spendUsd / Math.max(0.01, agent.budgetUsd)) * 100),
  );
  const agentRuns = store.runs.filter((r) => r.agentId === agent.id);
  const agentMemories = store.memories.filter((m) => m.agentId === agent.id);
  const agentSchedules = store.schedules.filter((s) => s.agentId === agent.id);
  const agentSecrets = store.secrets.filter((s) => s.agentId === agent.id);
  const agentTools = store.tools.filter((t) => t.agentId === agent.id);
  const agentRepos = store.repos.filter((r) => r.agentId === agent.id);

  const handleSend = (e: FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    runSentenceBufferedTurn(agent.id, prompt.trim());
    setPrompt("");
  };

  const handleAddMemory = (e: FormEvent) => {
    e.preventDefault();
    if (!memContent.trim()) return;
    addWakeboxMemory({
      agentId: agent.id,
      scope: "agent",
      namespace: "default",
      key: memKey.trim() || "note",
      content: memContent.trim(),
      pinned: memPinned,
    });
    setMemKey("");
    setMemContent("");
  };

  return (
    <div className="space-y-5">
      {/* Calm Header Strip */}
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
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Inline Model hot-swap dropdown */}
          <label className="flex items-center gap-1.5 text-[11px] text-on-surface-muted">
            <span>Model</span>
            <select
              aria-label="Active model"
              value={agent.model}
              onChange={(e) => updateWakeboxAgent(agent.id, { model: e.target.value })}
              className="rounded-md border border-border bg-surface-raised px-2 py-1 font-mono text-xs text-on-surface"
            >
              {MODEL_CATALOG.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
          </label>

          {/* Compact spend bar */}
          <div className="w-32">
            <div className="flex justify-between font-mono text-[11px]">
              <span className="text-on-surface">${agent.spendUsd.toFixed(2)}</span>
              <span className="text-on-surface-muted">/ ${agent.budgetUsd.toFixed(2)}</span>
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
            onClick={() => updateWakeboxAgent(agent.id, { status: awake ? "sleeping" : "running" })}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
          >
            {awake ? "Checkpoint & Sleep" : "Wake"}
          </button>
        </div>
      </div>

      {/* Focused Tabs */}
      <div className="flex gap-1 border-b border-border" role="tablist">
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

      {/* Tab Content */}
      {tab === "runs" ? (
        <div className="space-y-4">
          <form onSubmit={handleSend} className="flex gap-2">
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={`Send a message to ${agent.name} (streams buffered by sentence)...`}
              className="flex-1 rounded-md border border-border bg-surface-raised px-3 py-2 text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700"
            >
              Send
            </button>
          </form>

          <div className="divide-y divide-border rounded-lg border border-border">
            {agentRuns.length === 0 ? (
              <p className="p-4 text-xs text-on-surface-muted">
                No runs yet. Send a message above to wake the container.
              </p>
            ) : (
              agentRuns.map((run) => (
                <div key={run.id} className="space-y-2 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-on-surface-muted">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-on-surface">{run.id}</span>
                      <span className="font-mono">{run.model}</span>
                      <span className="rounded border border-border px-1.5 py-0.5 text-[10px]">
                        {run.status === "streaming" ? "Streaming sentences..." : run.status}
                      </span>
                    </div>
                    <span className="font-mono">
                      ${run.costUsd.toFixed(4)} · {run.durationMs}ms · {run.createdAt}
                    </span>
                  </div>
                  <p className="text-xs font-medium text-on-surface">{run.prompt}</p>
                  <div className="space-y-1 rounded-md border border-border bg-surface-inset p-3">
                    {run.sentences.map((s, idx) => (
                      <p key={idx} className="text-xs leading-relaxed text-on-surface-secondary">
                        {s}
                      </p>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {tab === "tools" ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-lg border border-border p-4">
            <h2 className="text-xs font-semibold text-on-surface">Webhook MCP Tools</h2>
            <p className="mt-1 text-[11px] text-on-surface-muted">
              Served over proxy.wakebox.io/mcp with JSON Schema validation, SSRF guards, and HMAC
              signing.
            </p>
            <div className="mt-3 divide-y divide-border">
              {agentTools.length === 0 ? (
                <p className="py-2 text-xs text-on-surface-muted">
                  Built-in filesystem, shell, and memory tools active.
                </p>
              ) : (
                agentTools.map((tool) => (
                  <div key={tool.id} className="py-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-medium text-on-surface">
                        {tool.name}
                      </span>
                      <span className="text-[11px] text-on-surface-muted">
                        {tool.maxCallsPerMinute}/min
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-on-surface-secondary">{tool.description}</p>
                    <p className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      {tool.webhookUrl}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-lg border border-border p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-on-surface">Connected Git Repositories</h2>
              <Link
                to="/s/$sessionId"
                params={{ sessionId: "wbcs_demo_acme" }}
                className="text-xs text-emerald-600 hover:underline"
              >
                Connect repo
              </Link>
            </div>
            <div className="mt-3 divide-y divide-border">
              {agentRepos.length === 0 ? (
                <p className="py-2 text-xs text-on-surface-muted">No repositories bound yet.</p>
              ) : (
                agentRepos.map((repo) => (
                  <div key={repo.id} className="py-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-medium text-on-surface">
                        {repo.repoFullName}
                      </span>
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-secondary">
                        {repo.provider} · {repo.permissions}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                      {repo.targetPath} ({repo.defaultBranch})
                      {repo.allowedPushRefPrefix ? ` · push: ${repo.allowedPushRefPrefix}*` : ""}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}

      {tab === "memories" ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-border p-4">
            <p className="text-xs text-on-surface-secondary">
              Centralized in Neon Postgres — inspect, search, or curate memories without waking a
              sleeping container.
            </p>
            <form onSubmit={handleAddMemory} className="mt-3 grid gap-2 sm:grid-cols-4">
              <input
                type="text"
                value={memKey}
                onChange={(e) => setMemKey(e.target.value)}
                placeholder="key (e.g. deploy-checklist)"
                className="rounded-md border border-border bg-surface-raised px-2.5 py-1.5 font-mono text-xs text-on-surface"
              />
              <input
                type="text"
                value={memContent}
                onChange={(e) => setMemContent(e.target.value)}
                placeholder="Durable fact or runbook..."
                className="rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-xs text-on-surface sm:col-span-2"
              />
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-xs text-on-surface-secondary">
                  <input
                    type="checkbox"
                    checked={memPinned}
                    onChange={(e) => setMemPinned(e.target.checked)}
                  />
                  Pinned
                </label>
                <button
                  type="submit"
                  className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                >
                  Add
                </button>
              </div>
            </form>
          </div>

          <div className="divide-y divide-border rounded-lg border border-border">
            {agentMemories.map((mem) => (
              <div key={mem.id} className="flex items-start justify-between gap-4 p-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-secondary">
                      {mem.scope}
                    </span>
                    <span className="font-mono text-xs font-medium text-on-surface">
                      {mem.namespace}/{mem.key}
                    </span>
                    {mem.pinned ? (
                      <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-300">
                        Pinned
                      </span>
                    ) : null}
                    {mem.locked ? (
                      <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-on-surface-muted">
                        Locked
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-on-surface-secondary">
                    {mem.content}
                  </p>
                </div>
                {!mem.locked ? (
                  <button
                    type="button"
                    onClick={() => deleteWakeboxMemory(mem.id)}
                    className="text-xs text-on-surface-muted hover:text-red-500"
                  >
                    Delete
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {tab === "schedules" ? (
        <div className="divide-y divide-border rounded-lg border border-border">
          {agentSchedules.length === 0 ? (
            <p className="p-4 text-xs text-on-surface-muted">
              No crons scheduled. Durable Object Alarms keep scheduled agents asleep at $0 until
              trigger time.
            </p>
          ) : (
            agentSchedules.map((sched) => (
              <div key={sched.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-on-surface">{sched.name}</span>
                    <span className="font-mono text-[11px] text-on-surface-muted">
                      {sched.expression} ({sched.timezone})
                    </span>
                    {sched.locked ? (
                      <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-on-surface-muted">
                        Locked
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-on-surface-secondary">{sched.prompt}</p>
                </div>
                <span className="text-xs text-on-surface-muted">Next: {sched.nextRunAt}</span>
              </div>
            ))
          )}
        </div>
      ) : null}

      {tab === "secrets" ? (
        <div className="divide-y divide-border rounded-lg border border-border">
          <div className="p-4 text-xs text-on-surface-secondary">
            Write-only runtime secrets hydrate into RAM-only{" "}
            <code className="font-mono">/run/secrets</code> tmpfs on wake, are excluded from R2
            checkpoints, and feed the streaming output masker.
          </div>
          {agentSecrets.map((sec) => (
            <div key={sec.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-medium text-on-surface">{sec.name}</span>
                  <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-on-surface-secondary">
                    {sec.target} · {sec.format}
                  </span>
                </div>
                {sec.mountAlias ? (
                  <p className="mt-0.5 font-mono text-[11px] text-on-surface-muted">
                    {sec.mountAlias}
                  </p>
                ) : null}
              </div>
              <span className="text-xs text-on-surface-muted">
                v{sec.version} · {sec.updatedAt}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {tab === "limits" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-3 rounded-lg border border-border p-4">
            <h2 className="text-xs font-semibold text-on-surface">Hard Spend Cap</h2>
            <p className="text-xs text-on-surface-secondary">
              Atomic pre-flight reservation in AgentContainerDO SQLite. Breaching pauses the agent
              immediately.
            </p>
            <label className="block text-xs text-on-surface">
              Monthly budget (USD)
              <input
                type="number"
                min={1}
                step={1}
                value={agent.budgetUsd}
                onChange={(e) =>
                  updateWakeboxAgent(agent.id, { budgetUsd: Math.max(1, Number(e.target.value)) })
                }
                className="mt-1 w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
              />
            </label>
          </div>

          <div className="space-y-3 rounded-lg border border-border p-4">
            <h2 className="text-xs font-semibold text-on-surface">Network Egress Policy</h2>
            <p className="text-xs text-on-surface-secondary">
              Public internet is enabled by default (strictly blocking RFC1918 & cloud metadata).
              Switch to proxy-only for zero direct egress.
            </p>
            <select
              aria-label="Network egress policy"
              value={agent.egressPolicy}
              onChange={(e) =>
                updateWakeboxAgent(agent.id, {
                  egressPolicy: e.target.value as "public_internet" | "proxy_only",
                })
              }
              className="w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 font-mono text-xs text-on-surface"
            >
              <option value="public_internet">public_internet (default, metadata blocked)</option>
              <option value="proxy_only">proxy_only (proxy.wakebox.io only)</option>
            </select>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export const Route = createFileRoute("/agents/$agentId")({
  component: AgentDetailPage,
});
