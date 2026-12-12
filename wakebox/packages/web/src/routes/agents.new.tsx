/**
 * Anti-"Onion Election Machine" 3-field Agent Creation.
 * Strictly 3 fields: Name, Model (picker), System Prompt.
 * Every other guardrail (2m idle sleep, R2 persistence, public_internet egress
 * with metadata blocking, atomic budget caps, built-in tools) ships with smart defaults.
 */
import { useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { createWakeboxAgent, MODEL_CATALOG } from "../lib/store";

function NewAgentPage() {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [model, setModel] = useState(MODEL_CATALOG[0]!.id);
  const [systemPrompt, setSystemPrompt] = useState("");

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const created = createWakeboxAgent({ name, model, systemPrompt });
    void navigate({ to: "/agents/$agentId", params: { agentId: created.id } });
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

      <form onSubmit={handleSubmit} className="space-y-4 rounded-lg border border-border p-5">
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
          <select
            id="agent-model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className="mt-1.5 w-full rounded-md border border-border bg-surface-raised px-3 py-2 font-mono text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
          >
            {MODEL_CATALOG.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName} ({m.id})
              </option>
            ))}
          </select>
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

        <div className="flex items-center justify-between border-t border-border pt-4">
          <span className="text-[11px] text-on-surface-muted">
            Starts sleeping at $0/hr · wakes on first message
          </span>
          <button
            type="submit"
            className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700"
          >
            Create agent
          </button>
        </div>
      </form>
    </div>
  );
}

export const Route = createFileRoute("/agents/new")({
  component: NewAgentPage,
});
