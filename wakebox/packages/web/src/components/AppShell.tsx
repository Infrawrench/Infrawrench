import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { openConsentPrompt } from "@infrawrench/analytics";
import { getSession, signOut, type WakeboxSession } from "../lib/api";
import { WakeboxLogo } from "./WakeboxLogo";

export function PageSkeleton({ rows = 3 }: { readonly rows?: number }) {
  return (
    <div className="animate-pulse space-y-5" aria-busy="true" aria-label="Loading">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2">
          <div className="h-5 w-36 rounded bg-surface-sunken" />
          <div className="h-3 w-72 rounded bg-surface-sunken" />
        </div>
        <div className="h-8 w-24 rounded-md bg-surface-sunken" />
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="divide-y divide-border">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="flex items-center justify-between gap-4 px-4 py-4">
              <div className="space-y-2">
                <div className="h-3.5 w-44 rounded bg-surface-sunken" />
                <div className="h-3 w-64 rounded bg-surface-sunken" />
              </div>
              <div className="h-7 w-20 rounded-md bg-surface-sunken" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SignInCard({
  title = "Sign in to your Wakebox workspace",
  description = "Sign in with WorkOS to create machines, run threads, manage BYOK provider keys, configure Stripe billing, and connect repositories.",
}: {
  readonly title?: string;
  readonly description?: string;
}) {
  return (
    <div className="mx-auto max-w-md rounded-lg border border-border bg-surface p-6 text-center">
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface-raised">
        <WakeboxLogo size={24} />
      </div>
      <h2 className="mt-3 text-sm font-semibold text-on-surface">{title}</h2>
      <p className="mt-1.5 text-xs leading-relaxed text-on-surface-secondary">{description}</p>
      <a
        href="/auth/sign-in"
        className="mt-5 inline-flex items-center justify-center rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white no-underline hover:bg-emerald-700"
      >
        Sign in with WorkOS
      </a>
    </div>
  );
}

export function AppShell({ children }: { readonly children: ReactNode }) {
  const pathname = useLocation({ select: (l) => l.pathname });
  const [session, setSession] = useState<WakeboxSession | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSession()
      .then((s) => {
        if (!cancelled) setSession(s);
      })
      .catch(() => {
        if (!cancelled) {
          setSession({ user: null, organization: null, signInUrl: "/auth/sign-in" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      const res = await signOut();
      window.location.assign(res.redirectTo || "/");
    } catch {
      window.location.assign("/");
    }
  };

  const navLink = (active: boolean) =>
    `rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
      active
        ? "bg-surface-sunken text-on-surface"
        : "text-on-surface-secondary hover:bg-surface-sunken hover:text-on-surface"
    }`;

  return (
    <div className="flex min-h-screen flex-col bg-surface-raised text-on-surface">
      <header className="sticky top-0 z-30 border-b border-border bg-surface-raised/95 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <Link
              to="/"
              className="flex items-center gap-2 font-semibold text-on-surface no-underline"
            >
              <WakeboxLogo size={22} />
              <span className="text-sm tracking-tight">Wakebox</span>
            </Link>
            <nav className="flex items-center gap-1" aria-label="Primary">
              <Link to="/machines" className={navLink(pathname.startsWith("/machines"))}>
                Machines
              </Link>
              <Link to="/settings" className={navLink(pathname.startsWith("/settings"))}>
                Settings
              </Link>
              <Link to="/docs" className={navLink(pathname.startsWith("/docs"))}>
                API Spec
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-2.5">
            {session === null ? (
              <div className="h-7 w-24 animate-pulse rounded-md bg-surface-sunken" />
            ) : session.user ? (
              <>
                <span className="hidden text-xs text-on-surface-muted sm:inline">
                  {session.user.email}
                </span>
                <button
                  type="button"
                  disabled={signingOut}
                  onClick={() => void handleSignOut()}
                  className="rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-on-surface-secondary hover:bg-surface-sunken hover:text-on-surface disabled:opacity-50"
                >
                  Sign out
                </button>
              </>
            ) : (
              <a
                href={session.signInUrl || "/auth/sign-in"}
                className="rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-on-surface no-underline hover:bg-surface-sunken"
              >
                Sign in
              </a>
            )}
            <Link
              to="/machines/new"
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white no-underline hover:bg-emerald-700"
            >
              New machine
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">{children}</main>

      <footer className="border-t border-border py-4">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 text-xs text-on-surface-muted sm:px-6">
          <span>Wakebox by Infrawrench · © 2026 Infrawrench Services, Inc.</span>
          <div className="flex items-center gap-4">
            <Link to="/docs" className="hover:text-on-surface">
              API Spec
            </Link>
            <Link to="/privacy" className="hover:text-on-surface">
              Privacy
            </Link>
            <button
              type="button"
              onClick={openConsentPrompt}
              className="cursor-pointer bg-transparent p-0 text-xs text-on-surface-muted hover:text-on-surface"
            >
              Cookie settings
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
