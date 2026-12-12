/**
 * White-Label Git Connect popup page (`/s/$sessionId`).
 *
 * Privacy invariant: `__root.tsx` strictly skips loading Waitbox's PostHog and
 * Revnu scripts on `/s/*`, and this view renders customer branding cleanly.
 */
import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";

const DEMO_REPOS = [
  {
    owner: "acme",
    name: "checkout",
    provider: "github" as const,
    branch: "main",
    private: true,
    pushed: "12m ago",
  },
  {
    owner: "acme",
    name: "billing-runbooks",
    provider: "ombud" as const,
    branch: "main",
    private: true,
    pushed: "2h ago",
  },
  {
    owner: "acme",
    name: "docs-site",
    provider: "github" as const,
    branch: "main",
    private: false,
    pushed: "1d ago",
  },
];

function WhiteLabelConnectPage() {
  const { sessionId } = Route.useParams();
  const [provider, setProvider] = useState<"github" | "ombud">("github");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("acme/checkout");
  const [connected, setConnected] = useState(false);

  const filtered = DEMO_REPOS.filter(
    (r) =>
      r.provider === provider && `${r.owner}/${r.name}`.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-raised p-4 text-on-surface">
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-border bg-surface-raised shadow-sm">
        <div className="border-b border-border px-5 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-6 w-6 items-center justify-center rounded-md bg-emerald-600 text-xs font-bold text-white">
                A
              </div>
              <span className="text-sm font-semibold text-on-surface">Acme Agents</span>
            </div>
            <span className="rounded-full border border-border px-2 py-0.5 font-mono text-[10px] text-on-surface-muted">
              write_branch · refs/heads/agent/*
            </span>
          </div>
          <p className="mt-2 text-xs text-on-surface-secondary">
            Choose a single repository to mount into your agent container. Credentials stay in the
            Git proxy and never enter the container.
          </p>
        </div>

        <div className="space-y-4 p-5">
          <div className="grid grid-cols-2 gap-2">
            {(["github", "ombud"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setProvider(p)}
                className={`rounded-md border px-3 py-2 text-xs font-medium capitalize ${
                  provider === p
                    ? "border-emerald-600 bg-emerald-500/10 text-on-surface"
                    : "border-border text-on-surface-secondary hover:bg-surface-sunken"
                }`}
              >
                {p === "github" ? "GitHub App" : "Ombud (ombud.io)"}
              </button>
            ))}
          </div>

          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search repositories..."
            className="w-full rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
          />

          <div className="divide-y divide-border rounded-lg border border-border">
            {filtered.map((repo) => {
              const full = `${repo.owner}/${repo.name}`;
              return (
                <button
                  key={full}
                  type="button"
                  onClick={() => setSelected(full)}
                  className={`flex w-full items-center justify-between px-3 py-2.5 text-left text-xs ${
                    selected === full ? "bg-surface-sunken" : "hover:bg-surface-sunken/40"
                  }`}
                >
                  <div>
                    <div className="font-mono font-medium text-on-surface">{full}</div>
                    <div className="text-[11px] text-on-surface-muted">
                      {repo.branch} · updated {repo.pushed}
                    </div>
                  </div>
                  <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-on-surface-muted">
                    {repo.private ? "Private" : "Public"}
                  </span>
                </button>
              );
            })}
          </div>

          {connected ? (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
              Bound <code className="font-mono">{selected}</code> to session{" "}
              <code className="font-mono">{sessionId}</code>. Live clone started over{" "}
              <code className="font-mono">proxy.waitbox.io/git/...</code>.
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConnected(true)}
              className="w-full rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700"
            >
              Connect {selected}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/s/$sessionId")({
  component: WhiteLabelConnectPage,
});
