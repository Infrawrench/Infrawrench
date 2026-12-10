import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useGT } from "gt-react";
import {
  ALLOWED_NEON_CU_STEPS,
  DEFAULT_HOSTING_LIMITS,
  HOSTING_AWS_REGIONS,
  HOSTING_LIMIT_BOUNDS,
  HOSTING_NEON_REGIONS,
  HOSTING_PREVIEW_PROTECTIONS,
  formatHostingMicros,
  hostingLimitsError,
  type HostingAwsRegion,
  type HostingLimits,
  type HostingNeonRegion,
  type HostingPreviewProtection,
  type OrgHostingProjectSummary,
  type OrgHostingSettings,
  type OrgHostingUsageSummary,
} from "@infrawrench/client-core";
import { useStableGT } from "../i18n/stable-gt.js";
import { useSettingsHost } from "./host.js";
import { CARD, INPUT, LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from "./styles.js";

function centsToDollarsInput(cents: number | null): string {
  if (cents === null) return "";
  return (cents / 100).toFixed(2);
}

function dollarsInputToCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100);
}

export function HostingSection() {
  const gt = useGT();
  const stableGt = useStableGT();
  const { orgId, api, has, openExternal } = useSettingsHost();
  const canEdit = has("git:admin");

  const [settings, setSettings] = useState<OrgHostingSettings | null>(null);
  const [draft, setDraft] = useState<HostingLimits>(DEFAULT_HOSTING_LIMITS);
  const [neonBudgetText, setNeonBudgetText] = useState("");
  const [awsBudgetText, setAwsBudgetText] = useState("");
  const [totalBudgetText, setTotalBudgetText] = useState("");
  const [usage, setUsage] = useState<OrgHostingUsageSummary | null>(null);
  const [projects, setProjects] = useState<readonly OrgHostingProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const applySettings = useCallback((next: OrgHostingSettings) => {
    setSettings(next);
    setDraft(next.limits);
    setNeonBudgetText(centsToDollarsInput(next.limits.neonMonthlyBudgetCents));
    setAwsBudgetText(centsToDollarsInput(next.limits.awsMonthlyBudgetCents));
    setTotalBudgetText(centsToDollarsInput(next.limits.monthlyHostingBudgetCents));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, u, p] = await Promise.all([
        api.get<OrgHostingSettings>(`/api/org/${orgId}/hosting/settings`),
        api.get<OrgHostingUsageSummary>(`/api/org/${orgId}/hosting/usage`),
        api.get<{ projects: OrgHostingProjectSummary[] }>(`/api/org/${orgId}/hosting/projects`),
      ]);
      applySettings(s);
      setUsage(u);
      setProjects(p.projects ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : stableGt("Failed to load hosting settings."));
    } finally {
      setLoading(false);
    }
  }, [api, applySettings, orgId, stableGt]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (!canEdit) return;
    setError(null);
    setNotice(null);

    const payload: HostingLimits = {
      ...draft,
      neonMonthlyBudgetCents: dollarsInputToCents(neonBudgetText),
      awsMonthlyBudgetCents: dollarsInputToCents(awsBudgetText),
      monthlyHostingBudgetCents: dollarsInputToCents(totalBudgetText),
    };
    const problem = hostingLimitsError(payload);
    if (problem) {
      setError(problem);
      return;
    }

    setSaving(true);
    try {
      const updated = await api.put<OrgHostingSettings>(
        `/api/org/${orgId}/hosting/settings`,
        payload,
      );
      applySettings(updated);
      setNotice(gt("Hosting limits saved."));
    } catch (err) {
      setError(err instanceof Error ? err.message : gt("Failed to save hosting limits."));
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = () => {
    setDraft(DEFAULT_HOSTING_LIMITS);
    setNeonBudgetText(centsToDollarsInput(DEFAULT_HOSTING_LIMITS.neonMonthlyBudgetCents));
    setAwsBudgetText(centsToDollarsInput(DEFAULT_HOSTING_LIMITS.awsMonthlyBudgetCents));
    setTotalBudgetText(centsToDollarsInput(DEFAULT_HOSTING_LIMITS.monthlyHostingBudgetCents));
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className={CARD}>
          <p className="text-sm text-on-surface-tertiary">{gt("Loading hosting settings...")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-on-surface">{gt("Hosting")}</h2>
        <p className="mt-1 text-sm text-on-surface-tertiary">
          {gt(
            "Configure organization-wide Neon Postgres and AWS Lambda SnapStart guardrails, skew protection defaults, and review managed hosting usage across Ombud repositories.",
          )}
        </p>
      </div>

      {error ? (
        <div className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success">
          {notice}
        </div>
      ) : null}

      {/* Limits Form */}
      <form onSubmit={(e) => void handleSave(e)} className="space-y-6">
        {/* Neon Postgres Limits */}
        <section className={CARD}>
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-on-surface">{gt("Neon Postgres limits")}</h3>
            <p className="mt-0.5 text-xs text-on-surface-tertiary">
              {gt(
                "Organization ceiling for managed Neon Postgres databases and branch previews. Repositories can set lower overrides, never higher.",
              )}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className={LABEL} htmlFor="hosting-neon-min-cu">
                {gt("Min compute (CU)")}
              </label>
              <select
                id="hosting-neon-min-cu"
                className={INPUT}
                disabled={!canEdit}
                value={draft.neonMinCu}
                onChange={(e) => setDraft((d) => ({ ...d, neonMinCu: Number(e.target.value) }))}
              >
                {ALLOWED_NEON_CU_STEPS.map((cu) => (
                  <option key={cu} value={cu}>
                    {gt("{cu} CU", { cu })}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-neon-max-cu">
                {gt("Max compute (CU)")}
              </label>
              <select
                id="hosting-neon-max-cu"
                className={INPUT}
                disabled={!canEdit}
                value={draft.neonMaxCu}
                onChange={(e) => setDraft((d) => ({ ...d, neonMaxCu: Number(e.target.value) }))}
              >
                {ALLOWED_NEON_CU_STEPS.map((cu) => (
                  <option key={cu} value={cu}>
                    {gt("{cu} CU", { cu })}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-neon-suspend">
                {gt("Auto-suspend idle (seconds)")}
              </label>
              <input
                id="hosting-neon-suspend"
                type="number"
                className={INPUT}
                disabled={!canEdit}
                min={HOSTING_LIMIT_BOUNDS.neonSuspendTimeoutSeconds.min}
                max={HOSTING_LIMIT_BOUNDS.neonSuspendTimeoutSeconds.max}
                value={draft.neonSuspendTimeoutSeconds}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, neonSuspendTimeoutSeconds: Number(e.target.value) }))
                }
              />
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-neon-storage">
                {gt("Max storage per project (GB)")}
              </label>
              <input
                id="hosting-neon-storage"
                type="number"
                className={INPUT}
                disabled={!canEdit}
                min={HOSTING_LIMIT_BOUNDS.neonMaxStorageGb.min}
                max={HOSTING_LIMIT_BOUNDS.neonMaxStorageGb.max}
                value={draft.neonMaxStorageGb}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, neonMaxStorageGb: Number(e.target.value) }))
                }
              />
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-neon-branches">
                {gt("Max preview DB branches")}
              </label>
              <input
                id="hosting-neon-branches"
                type="number"
                className={INPUT}
                disabled={!canEdit}
                min={HOSTING_LIMIT_BOUNDS.neonMaxPreviewBranches.min}
                max={HOSTING_LIMIT_BOUNDS.neonMaxPreviewBranches.max}
                value={draft.neonMaxPreviewBranches}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, neonMaxPreviewBranches: Number(e.target.value) }))
                }
              />
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-neon-ttl">
                {gt("Preview branch TTL (hours)")}
              </label>
              <input
                id="hosting-neon-ttl"
                type="number"
                className={INPUT}
                disabled={!canEdit}
                min={HOSTING_LIMIT_BOUNDS.neonPreviewBranchTtlHours.min}
                max={HOSTING_LIMIT_BOUNDS.neonPreviewBranchTtlHours.max}
                value={draft.neonPreviewBranchTtlHours}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, neonPreviewBranchTtlHours: Number(e.target.value) }))
                }
              />
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-neon-region">
                {gt("Default Neon region")}
              </label>
              <select
                id="hosting-neon-region"
                className={INPUT}
                disabled={!canEdit}
                value={draft.neonRegion}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, neonRegion: e.target.value as HostingNeonRegion }))
                }
              >
                {HOSTING_NEON_REGIONS.map((region) => (
                  <option key={region} value={region}>
                    {region}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-neon-budget">
                {gt("Monthly Neon cap (USD, optional)")}
              </label>
              <input
                id="hosting-neon-budget"
                type="number"
                step="0.01"
                min="0"
                className={INPUT}
                disabled={!canEdit}
                placeholder={gt("No cap")}
                value={neonBudgetText}
                onChange={(e) => setNeonBudgetText(e.target.value)}
              />
            </div>
          </div>
        </section>

        {/* AWS Lambda SnapStart Limits */}
        <section className={CARD}>
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-on-surface">
              {gt("AWS Lambda SnapStart limits")}
            </h3>
            <p className="mt-0.5 text-xs text-on-surface-tertiary">
              {gt(
                "Used automatically when a repository requires native Node modules or container compute alongside Cloudflare Workers.",
              )}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className={LABEL} htmlFor="hosting-aws-memory">
                {gt("Max memory (MB)")}
              </label>
              <input
                id="hosting-aws-memory"
                type="number"
                step={128}
                className={INPUT}
                disabled={!canEdit}
                min={HOSTING_LIMIT_BOUNDS.awsMemoryMb.min}
                max={HOSTING_LIMIT_BOUNDS.awsMemoryMb.max}
                value={draft.awsMemoryMb}
                onChange={(e) => setDraft((d) => ({ ...d, awsMemoryMb: Number(e.target.value) }))}
              />
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-aws-timeout">
                {gt("Max timeout (seconds)")}
              </label>
              <input
                id="hosting-aws-timeout"
                type="number"
                className={INPUT}
                disabled={!canEdit}
                min={HOSTING_LIMIT_BOUNDS.awsTimeoutSeconds.min}
                max={HOSTING_LIMIT_BOUNDS.awsTimeoutSeconds.max}
                value={draft.awsTimeoutSeconds}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, awsTimeoutSeconds: Number(e.target.value) }))
                }
              />
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-aws-concurrency">
                {gt("Max concurrency")}
              </label>
              <input
                id="hosting-aws-concurrency"
                type="number"
                className={INPUT}
                disabled={!canEdit}
                min={HOSTING_LIMIT_BOUNDS.awsMaxConcurrency.min}
                max={HOSTING_LIMIT_BOUNDS.awsMaxConcurrency.max}
                value={draft.awsMaxConcurrency}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, awsMaxConcurrency: Number(e.target.value) }))
                }
              />
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-aws-region">
                {gt("Default AWS region")}
              </label>
              <select
                id="hosting-aws-region"
                className={INPUT}
                disabled={!canEdit}
                value={draft.awsRegion}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, awsRegion: e.target.value as HostingAwsRegion }))
                }
              >
                {HOSTING_AWS_REGIONS.map((region) => (
                  <option key={region} value={region}>
                    {region}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-aws-budget">
                {gt("Monthly AWS cap (USD, optional)")}
              </label>
              <input
                id="hosting-aws-budget"
                type="number"
                step="0.01"
                min="0"
                className={INPUT}
                disabled={!canEdit}
                placeholder={gt("No cap")}
                value={awsBudgetText}
                onChange={(e) => setAwsBudgetText(e.target.value)}
              />
            </div>

            <div className="flex items-end pb-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-on-surface-secondary">
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={draft.awsSnapStartEnabled}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, awsSnapStartEnabled: e.target.checked }))
                  }
                />
                <span>{gt("Enable Lambda SnapStart caching")}</span>
              </label>
            </div>
          </div>
        </section>

        {/* Skew Protection, Preview Defaults & Monthly Budget */}
        <section className={CARD}>
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-on-surface">
              {gt("Skew protection, previews & overall budget")}
            </h3>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className={LABEL} htmlFor="hosting-skew-age">
                {gt("Max skew window (seconds)")}
              </label>
              <input
                id="hosting-skew-age"
                type="number"
                className={INPUT}
                disabled={!canEdit}
                min={HOSTING_LIMIT_BOUNDS.skewProtectionMaxAgeSeconds.min}
                max={HOSTING_LIMIT_BOUNDS.skewProtectionMaxAgeSeconds.max}
                value={draft.skewProtectionMaxAgeSeconds}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    skewProtectionMaxAgeSeconds: Number(e.target.value),
                  }))
                }
              />
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-retained-versions">
                {gt("Max retained deployment versions")}
              </label>
              <input
                id="hosting-retained-versions"
                type="number"
                className={INPUT}
                disabled={!canEdit}
                min={HOSTING_LIMIT_BOUNDS.maxRetainedVersions.min}
                max={HOSTING_LIMIT_BOUNDS.maxRetainedVersions.max}
                value={draft.maxRetainedVersions}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, maxRetainedVersions: Number(e.target.value) }))
                }
              />
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-default-protection">
                {gt("Default preview protection")}
              </label>
              <select
                id="hosting-default-protection"
                className={INPUT}
                disabled={!canEdit}
                value={draft.defaultPreviewProtection}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    defaultPreviewProtection: e.target.value as HostingPreviewProtection,
                  }))
                }
              >
                {HOSTING_PREVIEW_PROTECTIONS.map((mode) => (
                  <option key={mode} value={mode}>
                    {mode === "auto"
                      ? gt("Auto (matches repo visibility)")
                      : mode === "public"
                        ? gt("Public")
                        : mode === "repo_members"
                          ? gt("Repository members")
                          : gt("Password protected")}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={LABEL} htmlFor="hosting-total-budget">
                {gt("Monthly hosting cap (USD, optional)")}
              </label>
              <input
                id="hosting-total-budget"
                type="number"
                step="0.01"
                min="0"
                className={INPUT}
                disabled={!canEdit}
                placeholder={gt("No cap")}
                value={totalBudgetText}
                onChange={(e) => setTotalBudgetText(e.target.value)}
              />
            </div>
          </div>

          {canEdit ? (
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button type="submit" disabled={saving} className={PRIMARY_BUTTON}>
                {saving ? gt("Saving...") : gt("Save hosting limits")}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleResetDefaults}
                className={SECONDARY_BUTTON}
              >
                {gt("Reset to defaults")}
              </button>
            </div>
          ) : (
            <p className="mt-4 text-xs text-on-surface-tertiary">
              {gt("You need Git Admin permission to edit hosting limits.")}
            </p>
          )}
        </section>
      </form>

      {/* Current Month Usage Breakdown */}
      {usage ? (
        <section className={CARD}>
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-on-surface">
                {gt("Managed hosting usage ({month})", { month: usage.month })}
              </h3>
              <p className="mt-0.5 text-xs text-on-surface-tertiary">
                {gt(
                  "{active} active projects ({managed} managed, {ejected} ejected), {previews} branch previews, {domains} custom domains.",
                  {
                    active: usage.activeProjects,
                    managed: usage.managedProjects,
                    ejected: usage.ejectedProjects,
                    previews: usage.activePreviewBranches,
                    domains: usage.customDomains,
                  },
                )}
              </p>
            </div>
            <span className="font-mono text-sm font-semibold text-on-surface">
              {gt("Estimated: {amount}", {
                amount: formatHostingMicros(usage.totalEstimatedCostMicros),
              })}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-on-surface-tertiary">
                  <th className="py-2 pr-4 font-medium">{gt("Component")}</th>
                  <th className="py-2 pr-4 font-medium">{gt("Used")}</th>
                  <th className="py-2 pr-4 font-medium">{gt("Included")}</th>
                  <th className="py-2 pr-4 font-medium">{gt("Rate")}</th>
                  <th className="py-2 text-right font-medium">{gt("Estimated")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {usage.lines.map((line) => (
                  <tr key={line.component}>
                    <td className="py-2 pr-4 font-medium text-on-surface">{line.label}</td>
                    <td className="py-2 pr-4 font-mono text-on-surface-secondary">
                      {line.totalUnits.toLocaleString()} {line.unitLabel}
                    </td>
                    <td className="py-2 pr-4 font-mono text-on-surface-tertiary">
                      {line.includedUnits.toLocaleString()}
                    </td>
                    <td className="py-2 pr-4 text-on-surface-tertiary">{line.rateSummary}</td>
                    <td className="py-2 text-right font-mono text-on-surface">
                      {formatHostingMicros(line.estimatedCostMicros)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Hosted Projects */}
      <section className={CARD}>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-on-surface">{gt("Hosted repositories")}</h3>
            {settings ? (
              <p className="mt-0.5 text-xs text-on-surface-tertiary">
                {gt("Preview domain: *.{previewDomain} · Container registry: {registryHost}", {
                  previewDomain: settings.previewDomain,
                  registryHost: settings.registryHost,
                })}
              </p>
            ) : null}
          </div>
        </div>

        {projects.length === 0 ? (
          <p className="text-sm text-on-surface-tertiary">
            {gt(
              "No repositories have enabled Ombud Hosting yet. Open any repository on Ombud and click Hosting to deploy in one click.",
            )}
          </p>
        ) : (
          <div className="divide-y divide-border">
            {projects.map((proj) => (
              <div
                key={proj.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm first:pt-0 last:pb-0"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium text-on-surface">
                      {proj.repositoryFullName}
                    </span>
                    <span className="rounded bg-surface-overlay px-2 py-0.5 text-xs text-on-surface-secondary">
                      {proj.runtime}
                    </span>
                    <span className="rounded bg-surface-overlay px-2 py-0.5 text-xs text-on-surface-tertiary">
                      {proj.ejectStatus}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-on-surface-tertiary">
                    {gt("{previews} previews · {domains} custom domains", {
                      previews: proj.activePreviewBranches,
                      domains: proj.customDomainCount,
                    })}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openExternal(proj.productionUrl)}
                  className={SECONDARY_BUTTON}
                >
                  {gt("Open site")}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
