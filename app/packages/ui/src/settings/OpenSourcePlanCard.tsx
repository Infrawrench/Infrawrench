import { useCallback, useEffect, useState } from "react";
import { useGT } from "gt-react";
import type { OpenSourceStatus, OpenSourceVerification } from "../api-types.js";
import { useSettingsHost } from "./host.js";

/**
 * Infrawrench for Open Source, in Billing: the organisation's open source
 * plan, or the GitHub organisations it can verify through and what each
 * repository missed. Shared by web and the desktop's Settings tab.
 */
export function OpenSourcePlanCard({ onGranted }: { onGranted: () => void }) {
  const gt = useGT();
  const { orgId, api, openExternal, has } = useSettingsHost();
  const [status, setStatus] = useState<OpenSourceStatus | null>(null);
  const [installationId, setInstallationId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OpenSourceVerification | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await api.get<OpenSourceStatus>(`/api/org/${orgId}/billing/open-source`);
      setStatus(next);
      setInstallationId(
        (current) => current ?? next.githubOrganizations[0]?.installationId ?? null,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Failed to load the open source plan"));
    }
  }, [api, orgId, gt]);

  useEffect(() => {
    void load();
  }, [load]);

  async function connect() {
    setError(null);
    try {
      const res = await api.get<{ url: string }>(
        `/api/org/${orgId}/github/install-url?return=settings/billing`,
      );
      openExternal(res.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Could not start the GitHub connection"));
    }
  }

  async function verify() {
    if (installationId === null) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.post<OpenSourceVerification>(
        `/api/org/${orgId}/billing/open-source/verify`,
        { installationId },
      );
      setResult(res);
      await load();
      if (res.granted) onGranted();
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Verification failed"));
    } finally {
      setBusy(false);
    }
  }

  if (!status) {
    return error ? <p className="mt-8 text-sm text-danger">{error}</p> : null;
  }

  const { criteria, program } = status;
  const live = program !== null && program.status !== "ended";
  const canVerify = has("billing:write");
  const canConnect = has("dashboards:write");
  const numbers = new Intl.NumberFormat();

  return (
    <div className="mt-8 border border-border rounded-xl p-5">
      <div className="flex items-center justify-between mb-1">
        <h3 className="text-sm font-medium text-on-surface-secondary">{gt("Open source")}</h3>
        {program && (
          <span
            className={`text-xs font-medium px-2 py-1 rounded-md ${
              program.status === "active"
                ? "bg-green-500/10 text-success"
                : program.status === "ending"
                  ? "bg-yellow-500/10 text-warning"
                  : "bg-surface-overlay text-on-surface-tertiary"
            }`}
          >
            {program.status === "active"
              ? gt("Active")
              : program.status === "ending"
                ? gt("Ending")
                : gt("Ended")}
          </span>
        )}
      </div>
      <p className="text-xs text-on-surface-muted mb-4">
        {gt(
          "A public repository in your GitHub organization with an OSI-approved license, {stars}+ stars, {contributors}+ contributors and a push in the last {days} days.",
          {
            stars: numbers.format(criteria.minStars),
            contributors: criteria.minContributors,
            days: criteria.activeWithinDays,
          },
        )}
      </p>

      {program && (
        <div className="mb-4 text-sm">
          <p className="text-on-surface-secondary">
            <a
              href={`https://github.com/${program.repository.fullName}`}
              target="_blank"
              rel="noreferrer"
              className="text-accent hover:underline"
            >
              {program.repository.fullName}
            </a>
            <span className="text-xs text-on-surface-muted ml-2">
              {program.repository.contributors === null
                ? gt("{stars} stars · too many contributors to count · {license}", {
                    stars: numbers.format(program.repository.stars),
                    license: program.repository.license,
                  })
                : gt("{stars} stars · {contributors} contributors · {license}", {
                    stars: numbers.format(program.repository.stars),
                    contributors: numbers.format(program.repository.contributors),
                    license: program.repository.license,
                  })}
            </span>
          </p>
          <p className="text-xs text-on-surface-muted mt-1">
            {gt("Verified {verified} · checked {checked}", {
              verified: new Date(program.verifiedAt).toLocaleDateString(),
              checked: new Date(program.checkedAt).toLocaleDateString(),
            })}
          </p>
          {program.status === "ending" && program.endsAt && (
            <p className="text-xs text-warning mt-2">
              {gt("Ends {date} unless the project qualifies again: {reason}", {
                date: new Date(program.endsAt).toLocaleDateString(),
                reason: program.endReason ?? "",
              })}
            </p>
          )}
          {program.status === "ended" && (
            <p className="text-xs text-on-surface-muted mt-2">
              {gt("Ended {date}: {reason}", {
                date: program.endsAt ? new Date(program.endsAt).toLocaleDateString() : "",
                reason: program.endReason ?? "",
              })}
            </p>
          )}
        </div>
      )}

      {error && <p className="text-sm text-danger mb-3">{error}</p>}

      {!status.githubAppConfigured ? (
        <p className="text-xs text-on-surface-muted">
          {gt("This server has no GitHub App to verify through.")}
        </p>
      ) : status.githubOrganizations.length === 0 ? (
        canConnect && (
          <button
            type="button"
            onClick={() => void connect()}
            className="px-4 py-2 text-sm font-medium bg-accent hover:bg-accent-hover text-on-accent rounded-lg transition-colors"
          >
            {gt("Connect a GitHub organization")}
          </button>
        )
      ) : (
        canVerify && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-on-surface-muted">{gt("GitHub organization")}</span>
              <select
                value={installationId ?? ""}
                onChange={(e) => setInstallationId(Number(e.target.value))}
                className="px-2 py-1.5 text-sm bg-surface-overlay border border-border rounded-lg text-on-surface"
              >
                {status.githubOrganizations.map((o) => (
                  <option key={o.installationId} value={o.installationId}>
                    {o.login ?? `#${o.installationId}`}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => void verify()}
              disabled={busy || installationId === null}
              className="px-4 py-2 text-sm font-medium bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent rounded-lg transition-colors"
            >
              {busy ? gt("Checking…") : live ? gt("Check again") : gt("Verify")}
            </button>
            {canConnect && (
              <button
                type="button"
                onClick={() => void connect()}
                className="px-4 py-2 text-sm font-medium border border-border-strong text-on-surface-secondary hover:text-on-surface rounded-lg transition-colors"
              >
                {gt("Connect another")}
              </button>
            )}
          </div>
        )
      )}

      {result && !result.granted && (
        <div className="mt-4">
          <p className="text-sm text-on-surface-secondary mb-2">
            {result.repositories.length === 0
              ? gt("{org} has no public repositories that are not forks or archived.", {
                  org: result.githubLogin,
                })
              : gt("No repository in {org} qualifies yet.", { org: result.githubLogin })}
          </p>
          {result.repositories.length > 0 && (
            <ul className="divide-y divide-border border-t border-border">
              {result.repositories.map((r) => (
                <li key={r.fullName} className="py-2 text-sm">
                  <span className="text-on-surface-secondary">{r.fullName}</span>
                  <span className="text-xs text-on-surface-muted ml-2">
                    {gt("{stars} stars", { stars: numbers.format(r.stars) })}
                    {r.contributors !== null &&
                      gt(" · {count} contributors", { count: numbers.format(r.contributors) })}
                    {r.contributorListTooLarge === true && gt(" · too many contributors to count")}
                  </span>
                  <ShortfallList shortfalls={r.shortfalls} criteria={criteria} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {result?.granted && (
        <p className="mt-4 text-sm text-success">
          {gt("{org} qualifies. This organization is now on the open source plan.", {
            org: result.githubLogin,
          })}
        </p>
      )}
    </div>
  );
}

function ShortfallList({
  shortfalls,
  criteria,
}: {
  shortfalls: string[];
  criteria: OpenSourceStatus["criteria"];
}) {
  const gt = useGT();
  if (shortfalls.length === 0) return null;
  const numbers = new Intl.NumberFormat();
  const text = (s: string): string => {
    switch (s) {
      case "private":
        return gt("private");
      case "fork":
        return gt("a fork");
      case "archived":
        return gt("archived");
      case "license":
        return gt("no OSI-approved license detected");
      case "stars":
        return gt("under {count} stars", { count: numbers.format(criteria.minStars) });
      case "contributors":
        return gt("under {count} contributors", { count: criteria.minContributors });
      case "inactive":
        return gt("no push in {days} days", { days: criteria.activeWithinDays });
      default:
        return s;
    }
  };
  return <p className="text-xs text-warning mt-0.5">{shortfalls.map(text).join(", ")}</p>;
}
