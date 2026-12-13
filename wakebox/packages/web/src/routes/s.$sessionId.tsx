/**
 * White-Label Git Connect popup page (`/s/$sessionId`).
 *
 * Works seamlessly on `connect.wakebox.io`, Cloudflare-for-SaaS custom domains
 * (e.g. `connect.acme.dev`), and `wakebox.io` without requiring Wakebox login.
 *
 * Flow:
 *  1. Loads capability-scoped session + branding from `/api/connect/sessions/:id`
 *  2. Lets end user authorize via GitHub App or Ombud OAuth 2.1 PKCE
 *  3. After OAuth callback, fetches accessible repos from `/api/connect/sessions/:id/repos`
 *  4. Lets user search & pick a single repo -> `POST /api/connect/sessions/:id/bind`
 *  5. Emits `window.opener.postMessage({ type: "wakebox:connect:complete", repo }, targetOrigin)`
 *     for `@wakebox/connect-js` popups, or safely redirects to validated `returnUrl`.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";

interface ConnectBranding {
  readonly displayName: string;
  readonly hidePoweredBy: boolean;
  readonly supportUrl: string | null;
  readonly privacyUrl: string | null;
  readonly termsUrl: string | null;
  readonly theme: {
    readonly accentColor: string;
    readonly surfaceColor: string;
    readonly textColor: string;
    readonly borderRadius: string;
    readonly colorScheme: "light" | "dark" | "auto";
  };
  readonly copy: Record<string, string>;
  readonly logoLightUrl: string | null;
  readonly logoDarkUrl: string | null;
}

interface ConnectSessionInfo {
  readonly id: string;
  readonly machineId: string;
  readonly machineName: string;
  readonly providers: readonly ("github" | "ombud")[];
  readonly permissions: string;
  readonly allowedPushRefPrefix: string | null;
  readonly status: string;
  readonly returnUrl: string | null;
  readonly expiresAt: string;
  readonly ombudConfigured: boolean;
  readonly githubConfigured: boolean;
  readonly branding: ConnectBranding | null;
  readonly connections: ReadonlyArray<{
    readonly id: string;
    readonly provider: "github" | "ombud";
    readonly externalAccountLogin: string;
    readonly createdAt: string;
  }>;
  readonly boundRepos: ReadonlyArray<{
    readonly bindingId: string;
    readonly connectionId: string;
    readonly provider: "github" | "ombud";
    readonly repoOwner: string;
    readonly repoName: string;
    readonly defaultBranch: string;
    readonly targetPath: string;
    readonly permissions: string;
  }>;
}

interface RemoteRepoItem {
  readonly externalId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly private: boolean;
  readonly defaultBranch: string;
  readonly pushedAt: string | null;
}

function WhiteLabelConnectPage() {
  const { sessionId } = Route.useParams();
  const [session, setSession] = useState<ConnectSessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [provider, setProvider] = useState<"github" | "ombud">("github");

  const [repos, setRepos] = useState<RemoteRepoItem[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null);
  const [activeAccountLogin, setActiveAccountLogin] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedFullName, setSelectedFullName] = useState<string | null>(null);
  const [binding, setBinding] = useState(false);
  const [boundResult, setBoundResult] = useState<{
    readonly bindingId: string;
    readonly repoOwner: string;
    readonly repoName: string;
    readonly returnUrl: string | null;
  } | null>(null);

  // Preserve popup embed origin across OAuth redirects.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const originParam = params.get("origin");
    if (originParam) {
      try {
        sessionStorage.setItem(`wb_connect_origin_${sessionId}`, originParam);
      } catch {
        // Ignore storage errors in restricted contexts.
      }
    }
  }, [sessionId]);

  const loadRepos = useCallback(
    async (connectionId?: string) => {
      setReposLoading(true);
      try {
        const qs = connectionId ? `?connectionId=${encodeURIComponent(connectionId)}` : "";
        const res = await fetch(
          `/api/connect/sessions/${encodeURIComponent(sessionId)}/repos${qs}`,
          { headers: { accept: "application/json" } },
        );
        const data = (await res.json()) as {
          readonly connectionId?: string | null;
          readonly accountLogin?: string;
          readonly repos?: RemoteRepoItem[];
          readonly error?: string;
        };
        if (!res.ok) {
          setError(data.error ?? "Failed to load repositories from provider.");
          return;
        }
        setActiveConnectionId(data.connectionId ?? null);
        setActiveAccountLogin(data.accountLogin ?? null);
        setRepos(data.repos ?? []);
      } catch {
        setError("Failed to fetch repositories.");
      } finally {
        setReposLoading(false);
      }
    },
    [sessionId],
  );

  useEffect(() => {
    let cancelled = false;
    const urlParams = new URLSearchParams(window.location.search);
    const connectedConnId = urlParams.get("connectionId") ?? undefined;

    fetch(`/api/connect/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { accept: "application/json" },
    })
      .then(async (res) => {
        if (cancelled) return;
        const body = (await res.json().catch(() => null)) as
          (ConnectSessionInfo & { readonly error?: string }) | null;
        if (!res.ok || !body) {
          setError(
            body?.error ??
              (res.status === 404
                ? "This Git Connect session was not found or has expired."
                : "Unable to load Git Connect session."),
          );
          return;
        }
        setSession(body);
        if (body.providers[0]) setProvider(body.providers[0]);

        const chosenConn =
          (connectedConnId ? body.connections.find((c) => c.id === connectedConnId) : undefined) ??
          body.connections[0];
        if (chosenConn) {
          setProvider(chosenConn.provider);
          setActiveConnectionId(chosenConn.id);
          setActiveAccountLogin(chosenConn.externalAccountLogin);
          void loadRepos(chosenConn.id);
        }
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
  }, [sessionId, loadRepos]);

  const filteredRepos = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter((r) => r.fullName.toLowerCase().includes(q));
  }, [repos, search]);

  const handleBindSelected = async () => {
    const picked = repos.find((r) => r.fullName === selectedFullName);
    if (!picked || binding) return;
    setBinding(true);
    setError(null);
    try {
      const res = await fetch(`/api/connect/sessions/${encodeURIComponent(sessionId)}/bind`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          connectionId: activeConnectionId ?? undefined,
          repoOwner: picked.owner,
          repoName: picked.name,
          repoExternalId: picked.externalId,
          defaultBranch: picked.defaultBranch,
        }),
      });
      const data = (await res.json()) as {
        readonly ok?: boolean;
        readonly error?: string;
        readonly repo?: {
          readonly bindingId: string;
          readonly connectionId: string;
          readonly provider: "github" | "ombud";
          readonly repoOwner: string;
          readonly repoName: string;
          readonly defaultBranch: string;
          readonly targetPath: string;
          readonly permissions: "read" | "write_branch" | "write";
        };
        readonly returnUrl?: string | null;
      };
      if (!res.ok || !data.repo) {
        setError(data.error ?? "Failed to bind repository.");
        return;
      }

      setBoundResult({
        bindingId: data.repo.bindingId,
        repoOwner: data.repo.repoOwner,
        repoName: data.repo.repoName,
        returnUrl: data.returnUrl ?? null,
      });

      // Notify opener window for `@wakebox/connect-js` and dashboard popup.
      let targetOrigin = "*";
      try {
        const stored = sessionStorage.getItem(`wb_connect_origin_${sessionId}`);
        if (stored) targetOrigin = stored;
      } catch {
        // Ignore storage errors.
      }
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(
          { type: "wakebox:connect:complete", repo: data.repo },
          targetOrigin,
        );
      }
    } catch {
      setError("Failed to bind repository.");
    } finally {
      setBinding(false);
    }
  };

  const handleCancel = async () => {
    await fetch(`/api/connect/sessions/${encodeURIComponent(sessionId)}/cancel`, {
      method: "POST",
    }).catch(() => {});
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage({ type: "wakebox:connect:cancelled" }, "*");
      window.close();
    }
  };

  const brandTitle = session?.branding?.displayName || "Git Connect";
  const hasConnection = Boolean(activeConnectionId || (session && session.connections.length > 0));

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-raised p-4 text-on-surface">
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-border bg-surface-raised shadow-sm">
        <div className="border-b border-border px-5 py-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-on-surface">{brandTitle}</span>
            {session ? (
              <span className="rounded-full border border-border px-2 py-0.5 font-mono text-[10px] text-on-surface-muted">
                {session.permissions}
                {session.allowedPushRefPrefix ? ` · ${session.allowedPushRefPrefix}` : ""}
              </span>
            ) : null}
          </div>
          <p className="mt-1.5 text-xs text-on-surface-secondary">
            {session?.branding?.copy?.["subtitle"] ||
              `Connect a single repository to ${session?.machineName ?? "your machine"}. Credentials stay in the Git proxy and never enter the container.`}
          </p>
        </div>

        <div className="space-y-4 p-5">
          {loading ? (
            <div className="animate-pulse space-y-3 py-2" aria-busy="true">
              <div className="h-9 rounded-md bg-surface-sunken" />
              <div className="h-20 rounded-md bg-surface-sunken" />
            </div>
          ) : error && !session ? (
            <div className="rounded-md border border-border bg-surface-sunken p-4 text-xs text-on-surface-secondary">
              {error}
            </div>
          ) : boundResult ? (
            <div className="space-y-4">
              <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-4 text-xs text-emerald-700 dark:text-emerald-300">
                <div className="font-semibold">Repository connected</div>
                <p className="mt-1 font-mono">
                  {boundResult.repoOwner}/{boundResult.repoName}
                </p>
                <p className="mt-1 text-[11px] opacity-90">
                  Bound to <code className="font-mono">{session?.machineName}</code> via scoped Git
                  proxy ({boundResult.bindingId}).
                </p>
              </div>
              <div className="flex items-center justify-end gap-2">
                {boundResult.returnUrl ? (
                  <a
                    href={boundResult.returnUrl}
                    className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white no-underline hover:bg-emerald-700"
                  >
                    Return to app
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => window.close()}
                    className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700"
                  >
                    Done
                  </button>
                )}
              </div>
            </div>
          ) : session ? (
            <>
              {error ? (
                <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {error}
                </div>
              ) : null}

              {/* Provider selector */}
              {session.providers.length > 1 ? (
                <div className="grid grid-cols-2 gap-2">
                  {session.providers.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setProvider(p)}
                      className={`cursor-pointer rounded-md border px-3 py-2 text-xs font-medium ${
                        provider === p
                          ? "border-emerald-600 bg-emerald-500/10 text-on-surface"
                          : "border-border text-on-surface-secondary hover:bg-surface-sunken"
                      }`}
                    >
                      {p === "github" ? "GitHub App" : "Ombud (ombud.io)"}
                    </button>
                  ))}
                </div>
              ) : null}

              {/* Step 1: Authorize if not yet connected */}
              {!hasConnection ? (
                <div className="space-y-3">
                  <div className="rounded-md border border-border bg-surface p-3 text-xs text-on-surface-secondary">
                    <div>
                      Machine:{" "}
                      <code className="font-mono text-on-surface">{session.machineName}</code>
                    </div>
                    <div className="mt-1">
                      Permissions:{" "}
                      <span className="font-mono text-on-surface">{session.permissions}</span>
                    </div>
                  </div>
                  {provider === "github" ? (
                    <a
                      href={`/oauth/start/github?sessionId=${encodeURIComponent(session.id)}`}
                      className="block w-full rounded-md bg-emerald-600 px-4 py-2.5 text-center text-xs font-medium text-white no-underline hover:bg-emerald-700"
                    >
                      Continue with GitHub
                    </a>
                  ) : session.ombudConfigured ? (
                    <a
                      href={`/oauth/start/ombud?sessionId=${encodeURIComponent(session.id)}`}
                      className="block w-full rounded-md bg-emerald-600 px-4 py-2.5 text-center text-xs font-medium text-white no-underline hover:bg-emerald-700"
                    >
                      Continue with Ombud
                    </a>
                  ) : (
                    <div className="rounded-md border border-border bg-surface-sunken p-3 text-xs text-on-surface-muted">
                      Ombud OAuth is not configured on this branding profile yet. Switch to GitHub
                      App above or add BYO Ombud OAuth credentials in Settings.
                    </div>
                  )}
                </div>
              ) : (
                /* Step 2: Repository Picker */
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-on-surface-secondary">
                      Connected as{" "}
                      <span className="font-mono font-medium text-on-surface">
                        {activeAccountLogin ?? session.connections[0]?.externalAccountLogin}
                      </span>
                    </span>
                    <a
                      href={
                        provider === "github"
                          ? `/oauth/start/github?sessionId=${encodeURIComponent(session.id)}`
                          : `/oauth/start/ombud?sessionId=${encodeURIComponent(session.id)}`
                      }
                      className="text-[11px] text-on-surface-muted hover:text-on-surface hover:underline"
                    >
                      Change access
                    </a>
                  </div>

                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search repositories..."
                    className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-xs text-on-surface focus:border-emerald-600 focus:outline-none"
                  />

                  <div className="max-h-60 divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface">
                    {reposLoading ? (
                      <div className="p-4 text-center text-xs text-on-surface-muted">
                        Loading repositories...
                      </div>
                    ) : filteredRepos.length === 0 ? (
                      <div className="space-y-2 p-4 text-center text-xs text-on-surface-muted">
                        <p>No repositories available for this installation yet.</p>
                        <a
                          href={`/oauth/start/github?sessionId=${encodeURIComponent(session.id)}`}
                          className="inline-block font-medium text-emerald-600 hover:underline"
                        >
                          Grant repository access on GitHub →
                        </a>
                      </div>
                    ) : (
                      filteredRepos.map((r) => {
                        const selected = selectedFullName === r.fullName;
                        return (
                          <button
                            key={r.fullName}
                            type="button"
                            onClick={() => setSelectedFullName(r.fullName)}
                            className={`flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs transition-colors ${
                              selected
                                ? "bg-emerald-500/10 text-on-surface"
                                : "bg-transparent text-on-surface-secondary hover:bg-surface-sunken/50"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="truncate font-mono font-medium text-on-surface">
                                {r.fullName}
                              </div>
                              <div className="font-mono text-[10px] text-on-surface-muted">
                                {r.defaultBranch} · {r.private ? "private" : "public"}
                              </div>
                            </div>
                            <span
                              className={`h-3.5 w-3.5 shrink-0 rounded-full border ${
                                selected
                                  ? "border-emerald-600 bg-emerald-600"
                                  : "border-border bg-transparent"
                              }`}
                            />
                          </button>
                        );
                      })
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleCancel()}
                      className="cursor-pointer rounded-md border border-border px-3 py-2 text-xs font-medium text-on-surface-secondary hover:bg-surface-sunken"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!selectedFullName || binding}
                      onClick={() => void handleBindSelected()}
                      className="cursor-pointer rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {binding ? "Connecting..." : "Connect repository"}
                    </button>
                  </div>
                </div>
              )}

              {!session.branding?.hidePoweredBy ? (
                <div className="flex items-center justify-between border-t border-border pt-3 text-[10.5px] text-on-surface-muted">
                  <span>Secured by Wakebox Git Proxy</span>
                  <div className="flex items-center gap-3">
                    {session.branding?.privacyUrl ? (
                      <a
                        href={session.branding.privacyUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:text-on-surface"
                      >
                        Privacy
                      </a>
                    ) : null}
                    {session.branding?.supportUrl ? (
                      <a
                        href={session.branding.supportUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:text-on-surface"
                      >
                        Support
                      </a>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/s/$sessionId")({
  component: WhiteLabelConnectPage,
});
