/**
 * White-Label Git Connect popup page (`/s/$sessionId`).
 *
 * Privacy invariant: `__root.tsx` strictly skips loading Wakebox's PostHog and
 * Revnu scripts on `/s/*`, and this view fetches real connect-session state
 * instead of rendering hardcoded demo data.
 */
import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";

interface ConnectSessionInfo {
  readonly id: string;
  readonly agentId: string;
  readonly providers: readonly ("github" | "ombud")[];
  readonly permissions: string;
  readonly allowedPushRefPrefix: string | null;
  readonly status: string;
  readonly expiresAt: string;
}

function WhiteLabelConnectPage() {
  const { sessionId } = Route.useParams();
  const [session, setSession] = useState<ConnectSessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [provider, setProvider] = useState<"github" | "ombud">("github");

  useEffect(() => {
    let cancelled = false;
    fetch(`/v1/connect-sessions/${encodeURIComponent(sessionId)}`, { credentials: "include" })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setError(
            res.status === 404
              ? "This Git Connect session was not found or has expired."
              : "Sign in or open a valid Git Connect session link from your host application.",
          );
          return;
        }
        const data = (await res.json()) as ConnectSessionInfo;
        setSession(data);
        if (data.providers[0]) setProvider(data.providers[0]);
      })
      .catch(() => {
        if (!cancelled) setError("Unable to load Git Connect session.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-raised p-4 text-on-surface">
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-border bg-surface-raised shadow-sm">
        <div className="border-b border-border px-5 py-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-on-surface">Git Connect</span>
            {session ? (
              <span className="rounded-full border border-border px-2 py-0.5 font-mono text-[10px] text-on-surface-muted">
                {session.permissions}
                {session.allowedPushRefPrefix ? ` · ${session.allowedPushRefPrefix}` : ""}
              </span>
            ) : null}
          </div>
          <p className="mt-1.5 text-xs text-on-surface-secondary">
            Choose a single repository to mount into your agent container. Credentials stay in the
            Git proxy and never enter the container.
          </p>
        </div>

        <div className="space-y-4 p-5">
          {loading ? (
            <p className="py-4 text-center text-xs text-on-surface-muted">Loading session...</p>
          ) : error || !session ? (
            <div className="rounded-md border border-border bg-surface-sunken p-4 text-xs text-on-surface-secondary">
              {error ?? "Invalid connect session."}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {session.providers.map((p) => (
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
              <div className="rounded-md border border-border bg-surface p-3 text-xs text-on-surface-secondary">
                <div>
                  Session: <code className="font-mono text-on-surface">{session.id}</code>
                </div>
                <div className="mt-1">
                  Agent: <code className="font-mono text-on-surface">{session.agentId}</code>
                </div>
                <div className="mt-1">
                  Status: <span className="font-mono text-on-surface">{session.status}</span>
                </div>
              </div>
              {provider === "github" ? (
                <a
                  href={`/oauth/start/github?sessionId=${encodeURIComponent(session.id)}`}
                  className="block w-full rounded-md bg-emerald-600 px-4 py-2 text-center text-xs font-medium text-white no-underline hover:bg-emerald-700"
                >
                  {session.status === "authorized"
                    ? "Manage GitHub repositories"
                    : "Continue with GitHub"}
                </a>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/s/$sessionId")({
  component: WhiteLabelConnectPage,
});
