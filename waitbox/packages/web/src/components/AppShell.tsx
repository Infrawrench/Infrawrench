import type { ReactNode } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { openConsentPrompt } from "@infrawrench/analytics";
import { WaitboxLogo } from "./WaitboxLogo";

export function AppShell({ children }: { readonly children: ReactNode }) {
  const pathname = useLocation({ select: (l) => l.pathname });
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
              <WaitboxLogo size={22} />
              <span className="text-sm tracking-tight">Waitbox</span>
            </Link>
            <nav className="flex items-center gap-1" aria-label="Primary">
              <Link to="/agents" className={navLink(pathname.startsWith("/agents"))}>
                Agents
              </Link>
              <Link to="/settings" className={navLink(pathname.startsWith("/settings"))}>
                Settings
              </Link>
            </nav>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/agents/new"
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
            >
              New agent
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">{children}</main>

      <footer className="border-t border-border py-4">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 text-xs text-on-surface-muted sm:px-6">
          <span>Waitbox by Infrawrench · OpenCode containers that sleep at $0</span>
          <div className="flex items-center gap-4">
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
