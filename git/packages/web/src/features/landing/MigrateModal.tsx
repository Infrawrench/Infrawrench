/**
 * Landing-page modal showing copyable coding-agent prompts for migrating a
 * GitHub organisation or personal GitHub user (including CI) onto Ombud via
 * `/auth.md`, with an inline input to customize the GitHub organisation name.
 */
import { useEffect, useId, useRef, useState } from "react";
import { AppLink } from "../../components/AppLink";
import { buttonClass } from "../../components/Button";
import { Icon } from "../../components/icons";
import { paths } from "../../lib/paths";

export function orgMigrationPrompt(orgInput: string): string {
  const org = orgInput.trim() || "x";
  return `Migrate the repositories on ${org} org on github (including CI) over to ombud.io (read their /auth.md for info on how to make a temporary org).`;
}

export const USER_MIGRATION_PROMPT =
  "Migrate the repositories on my github user (including CI) over to ombud.io (read their /auth.md for info on how to make a temporary user).";

export function MigrateModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [orgName, setOrgName] = useState("my-org");
  const [copiedId, setCopiedId] = useState<"org" | "user" | null>(null);
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.cancelAnimationFrame(frame);
    };
  }, [open, onClose]);

  if (!open) return null;

  const orgPrompt = orgMigrationPrompt(orgName);

  function copyText(id: "org" | "user", text: string) {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="relative w-full max-w-xl overflow-hidden rounded-xl border border-border bg-surface text-left shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-on-surface-muted">
              <Icon name="bot" size={12} />
              <span>Agent-powered migration</span>
            </div>
            <h2
              id={titleId}
              className="mt-1 text-base font-semibold tracking-tight text-on-surface"
            >
              Migrate from GitHub to Ombud
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-on-surface-muted">
              Paste either prompt into Claude Code, Codex, or Cursor. Your agent will read{" "}
              <code className="font-mono text-[11px] text-on-surface-secondary">/auth.md</code>,
              spin up a temporary org or account, migrate your repos, and give you a link to claim
              them.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close migration prompts"
            className="rounded-md p-1 text-on-surface-muted transition-colors hover:bg-surface-hover hover:text-on-surface"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {/* Prompt 1: GitHub organisation */}
          <div className="rounded-lg border border-border bg-surface-raised p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-on-surface">
                Migrate a GitHub organisation (including CI)
              </span>
              <label className="flex items-center gap-1.5 text-[11px] text-on-surface-muted">
                <span>GitHub org:</span>
                <input
                  ref={inputRef}
                  type="text"
                  value={orgName}
                  onChange={(event) => {
                    setOrgName(event.target.value);
                    if (copiedId === "org") setCopiedId(null);
                  }}
                  placeholder="my-org"
                  aria-label="GitHub organisation name"
                  spellCheck={false}
                  autoComplete="off"
                  className="h-7 w-36 rounded-md border border-border bg-surface px-2 font-mono text-xs text-on-surface focus:border-accent focus:outline-none"
                />
              </label>
            </div>

            <div className="mt-2.5 rounded-md border border-border bg-surface px-3 py-2.5 font-mono text-xs leading-relaxed text-on-surface select-all">
              {orgPrompt}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-on-surface-muted">
                Converts GitHub Actions to Infrawrench CI. Free non-OG org name (renamable anytime),
                10 private repos, 100 vCPU-min/mo CI.
              </span>
              <button
                type="button"
                onClick={() => copyText("org", orgPrompt)}
                className={buttonClass("primary", "sm", "shrink-0")}
              >
                <Icon name={copiedId === "org" ? "check" : "copy"} size={12} />
                <span>{copiedId === "org" ? "Copied" : "Copy prompt"}</span>
              </button>
            </div>
          </div>

          {/* Prompt 2: GitHub personal user + CI */}
          <div className="rounded-lg border border-border bg-surface-raised p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-on-surface">
                Migrate your GitHub user (including CI)
              </span>
            </div>

            <div className="mt-2.5 rounded-md border border-border bg-surface px-3 py-2.5 font-mono text-xs leading-relaxed text-on-surface select-all">
              {USER_MIGRATION_PROMPT}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-on-surface-muted">
                Converts GitHub Actions to Infrawrench CI with 100 vCPU-min/mo free CI included.
              </span>
              <button
                type="button"
                onClick={() => copyText("user", USER_MIGRATION_PROMPT)}
                className={buttonClass("primary", "sm", "shrink-0")}
              >
                <Icon name={copiedId === "user" ? "check" : "copy"} size={12} />
                <span>{copiedId === "user" ? "Copied" : "Copy prompt"}</span>
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface-raised/60 px-5 py-3 text-xs text-on-surface-muted">
          <a
            href="/auth.md"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-on-surface-secondary hover:text-on-surface"
          >
            <span>Read /auth.md</span>
            <Icon name="externalLink" size={11} />
          </a>
          <AppLink
            href={paths.claim()}
            onClick={onClose}
            className="inline-flex items-center gap-1 font-medium text-on-surface-secondary hover:text-on-surface"
          >
            <span>Have a claim code? Claim now</span>
            <Icon name="arrowRight" size={11} />
          </AppLink>
        </div>
      </div>
    </div>
  );
}
