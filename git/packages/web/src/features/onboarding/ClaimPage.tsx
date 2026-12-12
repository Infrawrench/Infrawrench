/**
 * `/claim`: the human half of claiming a temporary organisation or temporary
 * user account created by an agent through `ombud.io/auth.md`.
 */
import { useEffect, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  NAME_MAX_LENGTH,
  SHORT_USERNAME_MAX_LENGTH,
  SITE_ORIGIN,
  nameProblemMessage,
  namespaceSlugProblem,
  type TemporaryClaimLookup,
  type TemporaryClaimResult,
} from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate } from "../../api/queries";
import { AppLink, useGo } from "../../components/AppLink";
import { Badge } from "../../components/Badge";
import { Button, buttonClass } from "../../components/Button";
import { Field, Input } from "../../components/forms";
import { Icon } from "../../components/icons";
import { InlineError } from "../../components/states";
import { OmbudLogo } from "../../layout/SidebarShell";
import { paths } from "../../lib/paths";
import { signInHref, useSession } from "../../lib/session";
import { BulkGithubSync } from "../settings/BulkGithubSync";

const SITE_HOST = SITE_ORIGIN.replace(/^https?:\/\//, "");
const MIN_FREE_SLUG = SHORT_USERNAME_MAX_LENGTH + 1;

function formatExpiresIn(iso: string): string {
  const diffMs = new Date(iso).getTime() - Date.now();
  if (diffMs <= 0) return "expiring soon";
  const hours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(hours / 24);
  if (days >= 1) return `${days}d ${hours % 24}h`;
  const minutes = Math.max(1, Math.floor((diffMs % 3_600_000) / 60_000));
  if (hours >= 1) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function ClaimPage({
  initialCode,
  initialSource,
}: {
  initialCode?: string | undefined;
  initialSource?: string | undefined;
}) {
  const session = useSession();
  const go = useGo();
  const [code, setCode] = useState(initialCode ?? "");
  const [preview, setPreview] = useState<TemporaryClaimLookup | null>(null);
  const [claimed, setClaimed] = useState<TemporaryClaimResult | null>(null);
  const [newSlug, setNewSlug] = useState("");
  const [autoLookedUp, setAutoLookedUp] = useState(false);

  const lookup = useMutation({
    mutationFn: (value: string) => api.temporary.lookupClaim({ payload: { code: value.trim() } }),
    onSuccess: (data) => {
      setPreview(data);
    },
  });

  const claim = useMutation({
    mutationFn: () =>
      api.temporary.claim({
        payload: {
          code: code.trim(),
          ...(newSlug.trim() !== "" ? { newSlug: newSlug.trim() } : {}),
        },
      }),
    onSuccess: async (result) => {
      await Promise.all([
        invalidate("session"),
        invalidate("namespaces"),
        invalidate("repositoryLists"),
      ]);
      setClaimed(result);
    },
  });

  const signedIn = session.data?.user !== null && session.data !== undefined;

  // Auto-lookup a `?code=` arriving from the agent's link, never auto-claim.
  useEffect(() => {
    if (signedIn && initialCode && !autoLookedUp && !preview) {
      setAutoLookedUp(true);
      lookup.mutate(initialCode);
    }
  }, [signedIn, initialCode, autoLookedUp, preview, lookup]);

  const trimmedSlug = newSlug.trim();
  const slugProblem = trimmedSlug === "" ? null : namespaceSlugProblem(trimmedSlug);
  const slugTooShort =
    trimmedSlug !== "" && slugProblem === null && trimmedSlug.length < MIN_FREE_SLUG;
  const slugError =
    slugProblem !== null
      ? nameProblemMessage(slugProblem, NAME_MAX_LENGTH)
      : slugTooShort
        ? `Free names must be at least ${MIN_FREE_SLUG} characters (or leave blank to keep the current name)`
        : null;

  const canRenameAtClaim =
    preview !== null && !(preview.kind === "user" && preview.claimerHasUsername);

  const handleLookupSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (code.trim() === "") return;
    lookup.mutate(code);
  };

  const handleClaimSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (slugError !== null) return;
    claim.mutate();
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface-raised text-on-surface">
      <header className="border-b border-border bg-surface-raised/85">
        <div className="mx-auto flex h-14 max-w-[960px] items-center justify-between px-5">
          <AppLink href={paths.home()} className="flex items-center gap-2.5 text-on-surface">
            <OmbudLogo size={22} />
            <span className="text-sm font-semibold tracking-tight">Ombud</span>
          </AppLink>
          <a
            href="/auth.md"
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-on-surface-muted hover:text-on-surface"
          >
            /auth.md
          </a>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-5 py-12">
        {claimed ? (
          <div className="rounded-xl border border-border bg-surface p-6 shadow-xs">
            <div className="flex items-center gap-2 text-xs font-medium text-success">
              <Icon name="check" size={14} />
              <span>
                {claimed.kind === "org"
                  ? "Organisation claimed"
                  : claimed.mergedIntoExistingUser
                    ? `Imported ${claimed.repositoriesMoved} ${claimed.repositoriesMoved === 1 ? "repository" : "repositories"}`
                    : "Account claimed"}
              </span>
            </div>
            <h1 className="mt-2 text-xl font-semibold tracking-tight text-on-surface">
              {SITE_HOST}/{claimed.namespace} is yours
            </h1>
            {claimed.renamedRepositories.length > 0 ? (
              <p className="mt-2 text-xs text-on-surface-muted">
                Renamed to avoid collisions:{" "}
                {claimed.renamedRepositories.map((r) => `${r.from} -> ${r.to}`).join(", ")}.
              </p>
            ) : null}

            <div className="mt-5 border-t border-border pt-4">
              <h2 className="mb-2 text-sm font-semibold text-on-surface">
                Turn on two-way GitHub sync (optional)
              </h2>
              <BulkGithubSync
                namespace={claimed.namespace}
                initialSource={
                  initialSource ??
                  (preview?.kind === "org" ? (preview.displayName ?? undefined) : undefined)
                }
                onSkip={() => go(paths.namespace(claimed.namespace), { replace: true })}
                skipLabel={`Skip, open ${claimed.namespace}`}
              />
            </div>
          </div>
        ) : !signedIn ? (
          <div className="rounded-xl border border-border bg-surface p-6 shadow-xs">
            <div className="flex items-center gap-2 text-xs font-medium text-on-surface-muted">
              <Icon name="bot" size={14} />
              <span>Temporary migration handoff</span>
            </div>
            <h1 className="mt-2 text-xl font-semibold tracking-tight text-on-surface">
              Sign in to claim on Ombud
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-on-surface-muted">
              Your coding agent set up a temporary organisation or account for your migrated
              repositories. Sign in with Infrawrench to inspect it and take ownership.
            </p>
            {code.trim() !== "" ? (
              <div className="mt-4 flex items-center justify-between rounded-lg border border-border bg-surface-raised px-3 py-2 text-xs">
                <span className="text-on-surface-muted">Claim code</span>
                <code className="font-mono font-semibold tracking-wider text-on-surface">
                  {code.trim().toUpperCase()}
                </code>
              </div>
            ) : null}
            <div className="mt-5">
              <a
                href={signInHref(paths.claim(code.trim() || undefined, initialSource))}
                className={buttonClass("primary", "md", "w-full justify-center")}
              >
                Sign in with Infrawrench
              </a>
            </div>
          </div>
        ) : !preview ? (
          <form
            onSubmit={handleLookupSubmit}
            noValidate
            className="rounded-xl border border-border bg-surface p-6 shadow-xs"
          >
            <div className="flex items-center gap-2 text-xs font-medium text-on-surface-muted">
              <Icon name="bot" size={14} />
              <span>Claim temporary org or account</span>
            </div>
            <h1 className="mt-2 text-xl font-semibold tracking-tight text-on-surface">
              Enter your claim code
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-on-surface-muted">
              Enter the code your coding agent gave you. Unclaimed temporary organisations and
              accounts are deleted after 7 days.
            </p>

            <div className="mt-5 space-y-3">
              <Field label="Claim code">
                {(control) => (
                  <Input
                    {...control}
                    required
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="XXXX-XXXX"
                    value={code}
                    onChange={(event) => {
                      setCode(event.target.value);
                      if (lookup.error) lookup.reset();
                    }}
                    className="font-mono tracking-widest uppercase"
                  />
                )}
              </Field>
              <InlineError error={lookup.error} />
              <Button
                type="submit"
                variant="primary"
                busy={lookup.isPending}
                disabled={code.trim() === ""}
                className="w-full justify-center"
              >
                Continue
              </Button>
            </div>
          </form>
        ) : (
          <form
            onSubmit={handleClaimSubmit}
            noValidate
            className="rounded-xl border border-border bg-surface p-6 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge tone="notice">
                {preview.kind === "org" ? "Temporary organisation" : "Temporary user"}
              </Badge>
              <span className="text-xs text-warning">
                Expires in {formatExpiresIn(preview.expiresAt)}
              </span>
            </div>

            <h1 className="mt-3 text-xl font-semibold tracking-tight text-on-surface">
              {preview.displayName ?? preview.namespace}
            </h1>
            <p className="mt-1 font-mono text-xs text-on-surface-muted">
              {SITE_HOST}/{preview.namespace}
            </p>

            <div className="mt-4 rounded-lg border border-border bg-surface-raised p-3">
              <div className="flex items-center justify-between text-xs font-medium text-on-surface">
                <span>Migrated repositories</span>
                <span className="tabular-nums text-on-surface-muted">
                  {preview.repositoryCount}
                </span>
              </div>
              {preview.repositories.length === 0 ? (
                <p className="mt-2 text-xs text-on-surface-muted">No repositories pushed yet.</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {preview.repositories.map((repo) => (
                    <li key={repo.name} className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-mono text-on-surface-secondary">
                        {repo.name}
                      </span>
                      <Badge tone="neutral">{repo.visibility}</Badge>
                    </li>
                  ))}
                  {preview.repositoryCount > preview.repositories.length ? (
                    <li className="text-[11px] text-on-surface-muted">
                      + {preview.repositoryCount - preview.repositories.length} more
                    </li>
                  ) : null}
                </ul>
              )}
            </div>

            <p className="mt-4 text-xs leading-relaxed text-on-surface-muted">
              {preview.kind === "org"
                ? "Claiming makes you the sole owner of this free-tier organisation (unlimited public repos, 10 private repos, 100 vCPU-min/mo CI) and revokes the temporary migration token. You can rename it anytime in Settings > Organisations."
                : preview.claimerHasUsername
                  ? `You already have @${preview.claimerUsername}. Claiming will move all ${preview.repositoryCount} migrated repositories into your existing personal account, connect the free CI workspace if needed, and revoke the temporary token.`
                  : "Claiming gives you ownership of this personal account and its free CI workspace (100 vCPU-min/mo), and revokes the temporary migration token. You can rename your username anytime in Settings."}
            </p>

            {canRenameAtClaim ? (
              <div className="mt-4">
                <Field
                  label={
                    preview.kind === "org"
                      ? "Rename organisation (optional)"
                      : "Choose a different username (optional)"
                  }
                  error={slugError}
                  hint={`Leave blank to keep ${SITE_HOST}/${preview.namespace}. Free names are ${MIN_FREE_SLUG}+ characters.`}
                >
                  {(control) => (
                    <Input
                      {...control}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={NAME_MAX_LENGTH}
                      placeholder={preview.namespace}
                      value={newSlug}
                      onChange={(event) => {
                        setNewSlug(event.target.value);
                        if (claim.error) claim.reset();
                      }}
                      className="font-mono"
                    />
                  )}
                </Field>
              </div>
            ) : null}

            <div className="mt-4 space-y-2.5">
              <InlineError error={claim.error} />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setPreview(null);
                    setNewSlug("");
                    claim.reset();
                  }}
                >
                  Back
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  busy={claim.isPending}
                  disabled={slugError !== null}
                  className="flex-1 justify-center"
                >
                  {preview.kind === "org"
                    ? "Claim organisation"
                    : preview.claimerHasUsername
                      ? `Import into @${preview.claimerUsername}`
                      : "Claim account"}
                </Button>
              </div>
            </div>
          </form>
        )}
      </main>
    </div>
  );
}
