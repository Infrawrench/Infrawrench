/**
 * Repository Settings > Hosting (`/:owner/:repo/settings/hosting`):
 * - Automated deployment & external contributor preview opt-in controls
 * - Preview protection (`auto` / `public` / `repo_members` / `password`)
 * - Skew protection retention window
 * - Custom domains via Cloudflare for SaaS (DNS CNAME/TXT records + verification)
 * - Databases & Cloudflare Hyperdrive external DB connector
 * - Built-in SQL Console (ONLY when the primary Neon DB is NOT ejected)
 * - Per-repository Neon & AWS compute limits (clamped to org ceiling)
 * - Encrypted environment variables
 * - Eject to connected Infrawrench accounts (retaining managed container registry)
 */
import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  HOSTING_AWS_REGIONS,
  HOSTING_NEON_REGIONS,
  type HostingEjectPlanView,
  type HostingLimitsPatch,
  type HostingPreviewProtection,
} from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { AppLink } from "../../components/AppLink";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { Checkbox, Field, Input, Select } from "../../components/forms";
import { Icon } from "../../components/icons";
import { Panel, PanelHeader } from "../../components/Panel";
import { EmptyState, ErrorState, InlineError, Loading } from "../../components/states";
import { HostingSqlConsole } from "../hosting/HostingSqlConsole";
import { useRepoRef, useRepository } from "../../layout/RepoLayout";
import { paths } from "../../lib/paths";
import { RepoSettingsLayout } from "./RepoSettingsLayout";

export function HostingSettingsPage() {
  const repo = useRepoRef();
  const repository = useRepository();

  const overview = useQuery(queries.hosting.overview({ params: repo }));
  const ejectAccounts = useQuery({
    ...queries.hosting.ejectAccounts({ params: repo }),
    enabled: Boolean(overview.data?.project?.enabled),
  });

  const [previewPassword, setPreviewPassword] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [newHostname, setNewHostname] = useState("");
  const [newDomainBranch, setNewDomainBranch] = useState("");

  const [dbName, setDbName] = useState("");
  const [dbBinding, setDbBinding] = useState("HYPERDRIVE");
  const [dbProvider, setDbProvider] = useState<"neon" | "external">("external");
  const [dbConnectionUrl, setDbConnectionUrl] = useState("");
  const [dbCaching, setDbCaching] = useState(true);

  const [envKey, setEnvKey] = useState("");
  const [envValue, setEnvValue] = useState("");
  const [envScope, setEnvScope] = useState<"all" | "production" | "preview">("all");
  const [envSecret, setEnvSecret] = useState(true);

  const [cfAccountId, setCfAccountId] = useState<string>("");
  const [neonAccountId, setNeonAccountId] = useState<string>("");
  const [awsAccountId, setAwsAccountId] = useState<string>("");
  const [ejectPlan, setEjectPlan] = useState<HostingEjectPlanView | null>(null);

  const [limitsDraft, setLimitsDraft] = useState<HostingLimitsPatch>({});

  const updateProject = useMutation({
    mutationFn: (payload: Parameters<typeof api.hosting.update>[0]["payload"]) =>
      api.hosting.update({ params: repo, payload }),
    onSuccess: () => {
      setSavedNotice("Hosting settings saved.");
      void invalidate("hosting");
    },
  });

  const addDomain = useMutation({
    mutationFn: () =>
      api.hosting.addDomain({
        params: repo,
        payload: {
          hostname: newHostname.trim(),
          branchName: newDomainBranch.trim() || null,
        },
      }),
    onSuccess: () => {
      setNewHostname("");
      setNewDomainBranch("");
      void invalidate("hosting");
    },
  });

  const verifyDomain = useMutation({
    mutationFn: (domainId: string) => api.hosting.verifyDomain({ params: { ...repo, domainId } }),
    onSuccess: () => void invalidate("hosting"),
  });

  const deleteDomain = useMutation({
    mutationFn: (domainId: string) => api.hosting.deleteDomain({ params: { ...repo, domainId } }),
    onSuccess: () => void invalidate("hosting"),
  });

  const addDatabase = useMutation({
    mutationFn: () =>
      api.hosting.addDatabase({
        params: repo,
        payload: {
          name: dbName.trim(),
          binding: dbBinding.trim() || "HYPERDRIVE",
          provider: dbProvider,
          ...(dbProvider === "external" ? { connectionUrl: dbConnectionUrl.trim() } : {}),
          caching: dbCaching,
        },
      }),
    onSuccess: () => {
      setDbName("");
      setDbConnectionUrl("");
      void invalidate("hosting");
    },
  });

  const deleteDatabase = useMutation({
    mutationFn: (databaseId: string) =>
      api.hosting.deleteDatabase({ params: { ...repo, databaseId } }),
    onSuccess: () => void invalidate("hosting"),
  });

  const setEnvVar = useMutation({
    mutationFn: () =>
      api.hosting.setEnvVar({
        params: repo,
        payload: {
          key: envKey.trim(),
          value: envValue,
          environment: envScope,
          isSecret: envSecret,
        },
      }),
    onSuccess: () => {
      setEnvKey("");
      setEnvValue("");
      void invalidate("hosting");
    },
  });

  const deleteEnvVar = useMutation({
    mutationFn: (envVarId: string) => api.hosting.deleteEnvVar({ params: { ...repo, envVarId } }),
    onSuccess: () => void invalidate("hosting"),
  });

  const planEject = useMutation({
    mutationFn: () =>
      api.hosting.ejectPlan({
        params: repo,
        payload: {
          cloudflareAccountId: cfAccountId || null,
          neonAccountId: neonAccountId || null,
          awsAccountId: awsAccountId || null,
        },
      }),
    onSuccess: (plan) => setEjectPlan(plan),
  });

  const executeEject = useMutation({
    mutationFn: () =>
      api.hosting.eject({
        params: repo,
        payload: {
          cloudflareAccountId: cfAccountId || null,
          neonAccountId: neonAccountId || null,
          awsAccountId: awsAccountId || null,
        },
      }),
    onSuccess: () => {
      setEjectPlan(null);
      setSavedNotice("Selected providers ejected to your Infrawrench accounts.");
      void invalidate("hosting");
    },
  });

  if (overview.error) {
    return (
      <RepoSettingsLayout>
        <ErrorState error={overview.error} />
      </RepoSettingsLayout>
    );
  }
  if (overview.data === undefined) {
    return (
      <RepoSettingsLayout>
        <Loading shape="code" />
      </RepoSettingsLayout>
    );
  }

  const data = overview.data;
  const project = data.project;

  if (!project) {
    return (
      <RepoSettingsLayout>
        <EmptyState
          action={
            <AppLink
              href={paths.hosting(repo)}
              className="rounded bg-accent px-3 py-1.5 text-xs font-medium text-on-accent"
            >
              Open Hosting tab to enable
            </AppLink>
          }
        >
          Hosting is not enabled for this repository yet.
        </EmptyState>
      </RepoSettingsLayout>
    );
  }

  const sqlDatabases = data.databases.filter((db) => db.sqlUiAvailable);
  const dbIsEjected = project.neonAccountId !== null;
  const accounts = ejectAccounts.data?.accounts ?? [];
  const cfAccounts = accounts.filter((a) => a.pluginId === "cloudflare");
  const neonAccounts = accounts.filter((a) => a.pluginId === "neon");
  const awsAccounts = accounts.filter((a) => a.pluginId === "aws");

  const effective = { ...project.effectiveLimits, ...limitsDraft };

  const saveLimits = (e: FormEvent) => {
    e.preventDefault();
    updateProject.mutate({ limitsOverride: limitsDraft });
  };

  return (
    <RepoSettingsLayout>
      <div className="space-y-6">
        {savedNotice ? (
          <div className="flex items-center justify-between rounded border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
            <span>{savedNotice}</span>
            <button
              type="button"
              onClick={() => setSavedNotice(null)}
              className="text-on-surface-muted hover:text-on-surface"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {updateProject.error ? <InlineError error={updateProject.error} /> : null}

        {/* 1. Automated Deployment, External Preview Opt-in & Preview Protection */}
        <Panel>
          <PanelHeader>
            <span className="font-medium text-on-surface">
              Automated deployment &amp; branch previews
            </span>
          </PanelHeader>
          <div className="space-y-4 p-4">
            <div className="space-y-2.5 text-xs">
              <Checkbox
                label={
                  <span>
                    <span className="font-medium text-on-surface">
                      Auto-deploy production on push to {repository.defaultBranch}
                    </span>
                    <span className="block text-on-surface-muted">
                      Runs migrations and deploys an immutable version with skew protection on every
                      push to the default branch.
                    </span>
                  </span>
                }
                checked={project.autoDeployProduction}
                onChange={(e) => updateProject.mutate({ autoDeployProduction: e.target.checked })}
              />

              <Checkbox
                label={
                  <span>
                    <span className="font-medium text-on-surface">
                      Auto-deploy branch previews on *.{data.previewDomain}
                    </span>
                    <span className="block text-on-surface-muted">
                      Spins up an isolated preview URL and Neon database branch for every feature
                      branch and tears it down when deleted.
                    </span>
                  </span>
                }
                checked={project.autoDeployPreviews}
                onChange={(e) => updateProject.mutate({ autoDeployPreviews: e.target.checked })}
              />

              <Checkbox
                label={
                  <span>
                    <span className="font-medium text-on-surface">
                      Require maintainer opt-in for external contributor branch previews
                    </span>
                    <span className="block text-on-surface-muted">
                      Branches pushed by contributors outside this organization wait in{" "}
                      <code className="font-mono">awaiting_approval</code> until a maintainer clicks
                      Approve for that exact commit SHA.
                    </span>
                  </span>
                }
                checked={project.externalPreviewsRequireApproval}
                onChange={(e) =>
                  updateProject.mutate({ externalPreviewsRequireApproval: e.target.checked })
                }
              />
            </div>

            <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
              <Field
                label="Preview access protection"
                hint={`Auto defaults to ${repository.visibility === "public" ? "public" : "repo members"} based on repository visibility.`}
              >
                {(control) => (
                  <Select
                    {...control}
                    value={project.previewProtection}
                    onChange={(e) =>
                      updateProject.mutate({
                        previewProtection: e.target.value as HostingPreviewProtection,
                      })
                    }
                  >
                    <option value="auto">
                      Auto ({repository.visibility === "public" ? "public" : "private"})
                    </option>
                    <option value="public">Public (anyone with link)</option>
                    <option value="repo_members">Private (repository members)</option>
                    <option value="password">Password protected</option>
                  </Select>
                )}
              </Field>

              {project.previewProtection === "password" ? (
                <Field
                  label={
                    project.hasPreviewPassword ? "Replace preview password" : "Preview password"
                  }
                >
                  {(control) => (
                    <div className="flex gap-2">
                      <Input
                        {...control}
                        type="password"
                        value={previewPassword}
                        onChange={(e) => setPreviewPassword(e.target.value)}
                        placeholder="Enter new password"
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={previewPassword.length < 4}
                        busy={updateProject.isPending}
                        onClick={() => {
                          updateProject.mutate({ previewPassword });
                          setPreviewPassword("");
                        }}
                      >
                        Save
                      </Button>
                    </div>
                  )}
                </Field>
              ) : null}
            </div>

            <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-3">
              <div className="flex items-end pb-1.5">
                <Checkbox
                  label="Enable skew protection (Workers & Lambda)"
                  checked={project.skewProtectionEnabled}
                  onChange={(e) =>
                    updateProject.mutate({ skewProtectionEnabled: e.target.checked })
                  }
                />
              </div>
              <Field label="Skew window (hours)">
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    min={1}
                    max={168}
                    defaultValue={Math.round(project.skewMaxAgeSeconds / 3600)}
                    onBlur={(e) => {
                      const hrs = Number(e.target.value);
                      if (Number.isFinite(hrs) && hrs >= 1) {
                        updateProject.mutate({ skewMaxAgeSeconds: Math.round(hrs * 3600) });
                      }
                    }}
                  />
                )}
              </Field>
              <Field label="Retained versions">
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    min={1}
                    max={25}
                    defaultValue={project.retainedVersions}
                    onBlur={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v >= 1) {
                        updateProject.mutate({ retainedVersions: Math.round(v) });
                      }
                    }}
                  />
                )}
              </Field>
            </div>
          </div>
        </Panel>

        {/* 2. Custom Domains (Cloudflare for SaaS) */}
        <Panel>
          <PanelHeader>
            <span className="font-medium text-on-surface">
              Custom domains (Cloudflare for SaaS)
            </span>
          </PanelHeader>
          <div className="space-y-4 p-4">
            <p className="text-xs text-on-surface-muted">
              Attach any apex or subdomain using Cloudflare for SaaS custom hostnames with automatic
              TLS certificates.
            </p>
            {addDomain.error ? <InlineError error={addDomain.error} /> : null}
            {verifyDomain.error ? <InlineError error={verifyDomain.error} /> : null}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (newHostname.trim()) addDomain.mutate();
              }}
              className="flex flex-wrap items-end gap-2"
            >
              <div className="min-w-[14rem] flex-1">
                <Field label="Hostname">
                  {(control) => (
                    <Input
                      {...control}
                      value={newHostname}
                      onChange={(e) => setNewHostname(e.target.value)}
                      placeholder="app.example.com"
                    />
                  )}
                </Field>
              </div>
              <div className="w-40">
                <Field label="Branch" optional>
                  {(control) => (
                    <Input
                      {...control}
                      value={newDomainBranch}
                      onChange={(e) => setNewDomainBranch(e.target.value)}
                      placeholder={repository.defaultBranch}
                    />
                  )}
                </Field>
              </div>
              <Button
                type="submit"
                size="sm"
                variant="primary"
                busy={addDomain.isPending}
                disabled={newHostname.trim().length < 3}
              >
                Add domain
              </Button>
            </form>

            {data.domains.length > 0 ? (
              <div className="divide-y divide-border rounded border border-border">
                {data.domains.map((domain) => (
                  <div key={domain.id} className="space-y-2 p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-medium text-on-surface">
                          {domain.hostname}
                        </span>
                        <Badge tone={domain.status === "active" ? "success" : "warning"}>
                          {domain.status}
                        </Badge>
                        <Badge tone="neutral">SSL: {domain.sslStatus}</Badge>
                        {domain.branchName ? (
                          <span className="font-mono text-on-surface-muted">
                            → {domain.branchName}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          busy={verifyDomain.isPending}
                          onClick={() => verifyDomain.mutate(domain.id)}
                        >
                          Verify DNS
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          busy={deleteDomain.isPending}
                          onClick={() => deleteDomain.mutate(domain.id)}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>

                    <div className="space-y-1 rounded bg-surface-sunken p-2 font-mono text-[11px] text-on-surface-muted">
                      <div>
                        CNAME <span className="text-on-surface">{domain.hostname}</span> →{" "}
                        <span className="text-on-surface">{domain.cnameTarget}</span>
                      </div>
                      {domain.verificationRecords.map((rec, idx) => (
                        <div key={idx}>
                          {rec.type.toUpperCase()}{" "}
                          <span className="text-on-surface">{rec.name}</span> →{" "}
                          <span className="text-on-surface">{rec.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </Panel>

        {/* 3. Databases & Cloudflare Hyperdrive */}
        <Panel>
          <PanelHeader>
            <span className="font-medium text-on-surface">
              Databases &amp; Cloudflare Hyperdrive
            </span>
          </PanelHeader>
          <div className="space-y-4 p-4">
            <p className="text-xs text-on-surface-muted">
              Managed Neon Postgres databases automatically receive Cloudflare Hyperdrive edge
              connection pooling. You can also connect any external Postgres or MySQL database via
              Hyperdrive.
            </p>
            {addDatabase.error ? <InlineError error={addDatabase.error} /> : null}

            {data.databases.length > 0 ? (
              <div className="divide-y divide-border rounded border border-border">
                {data.databases.map((db) => (
                  <div
                    key={db.id}
                    className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-medium text-on-surface">{db.binding}</span>
                        <span className="text-on-surface-muted">({db.name})</span>
                        <Badge tone="neutral">
                          {db.provider === "neon" ? "Neon Postgres" : "External Hyperdrive"}
                        </Badge>
                        {db.hyperdriveConfigId ? (
                          <Badge tone="notice">
                            Hyperdrive {db.hyperdriveCaching ? "(cached)" : "(pooled)"}
                          </Badge>
                        ) : null}
                        {db.ejected ? <Badge tone="success">Ejected</Badge> : null}
                      </div>
                      {db.neonEndpointHost ? (
                        <p className="font-mono text-[11px] text-on-surface-muted">
                          {db.neonEndpointHost}
                        </p>
                      ) : null}
                    </div>
                    {!db.isPrimary ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        busy={deleteDatabase.isPending}
                        onClick={() => deleteDatabase.mutate(db.id)}
                      >
                        Disconnect
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (dbName.trim()) addDatabase.mutate();
              }}
              className="space-y-3 rounded border border-border bg-surface-inset p-3"
            >
              <h4 className="text-xs font-medium text-on-surface">
                Connect a database via Cloudflare Hyperdrive
              </h4>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Provider">
                  {(control) => (
                    <Select
                      {...control}
                      value={dbProvider}
                      onChange={(e) => setDbProvider(e.target.value as "neon" | "external")}
                    >
                      <option value="external">External Postgres / MySQL (Hyperdrive)</option>
                      <option value="neon">Managed Neon Postgres (+ Hyperdrive)</option>
                    </Select>
                  )}
                </Field>
                <Field label="Name">
                  {(control) => (
                    <Input
                      {...control}
                      value={dbName}
                      onChange={(e) => setDbName(e.target.value)}
                      placeholder="analytics-db"
                    />
                  )}
                </Field>
                <Field label="Worker binding">
                  {(control) => (
                    <Input
                      {...control}
                      value={dbBinding}
                      onChange={(e) => setDbBinding(e.target.value)}
                      placeholder="HYPERDRIVE_ANALYTICS"
                    />
                  )}
                </Field>
              </div>
              {dbProvider === "external" ? (
                <Field label="Connection string (encrypted at rest, bound via Hyperdrive)">
                  {(control) => (
                    <Input
                      {...control}
                      type="password"
                      value={dbConnectionUrl}
                      onChange={(e) => setDbConnectionUrl(e.target.value)}
                      placeholder="postgresql://user:pass@host:5432/dbname?sslmode=require"
                    />
                  )}
                </Field>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Checkbox
                  label="Enable Hyperdrive edge read query caching"
                  checked={dbCaching}
                  onChange={(e) => setDbCaching(e.target.checked)}
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  busy={addDatabase.isPending}
                  disabled={
                    dbName.trim() === "" ||
                    (dbProvider === "external" && dbConnectionUrl.trim() === "")
                  }
                >
                  Attach database
                </Button>
              </div>
            </form>
          </div>
        </Panel>

        {/* 4. Built-in SQL Console (ONLY when DB is NOT ejected) */}
        <Panel>
          <PanelHeader>
            <span className="font-medium text-on-surface">SQL console</span>
          </PanelHeader>
          <div className="p-4">
            {dbIsEjected ? (
              <div className="space-y-1.5 rounded border border-border bg-surface-inset p-3 text-xs text-on-surface-muted">
                <p className="font-medium text-on-surface">
                  SQL console disabled because this database is ejected
                </p>
                <p>
                  Your Neon database is now running directly inside your connected Infrawrench Neon
                  account. Run SQL queries from the Neon Console or your Infrawrench account
                  dashboard.
                </p>
              </div>
            ) : sqlDatabases.length > 0 ? (
              <HostingSqlConsole repo={repo} database={sqlDatabases[0]!} branches={data.branches} />
            ) : (
              <p className="text-xs text-on-surface-muted">
                Provision a managed Neon Postgres database above to unlock the built-in SQL console.
              </p>
            )}
          </div>
        </Panel>

        {/* 5. Neon & AWS Limits (Per-repo overrides clamped to org ceiling) */}
        <Panel>
          <PanelHeader>
            <span className="font-medium text-on-surface">
              Neon &amp; AWS compute limits (repository overrides)
            </span>
          </PanelHeader>
          <form onSubmit={saveLimits} className="space-y-4 p-4">
            <p className="text-xs text-on-surface-muted">
              Override Neon Postgres and AWS Lambda SnapStart guardrails for this repository. Values
              are clamped to your organization&apos;s ceiling configured in Infrawrench Settings
              &gt; Hosting.
            </p>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label={`Neon min CU (org: ${project.orgLimits.neonMinCu})`}>
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    step="0.25"
                    min={0.25}
                    max={project.orgLimits.neonMaxCu}
                    value={effective.neonMinCu}
                    onChange={(e) =>
                      setLimitsDraft((d) => ({ ...d, neonMinCu: Number(e.target.value) }))
                    }
                  />
                )}
              </Field>
              <Field label={`Neon max CU (ceiling: ${project.orgLimits.neonMaxCu})`}>
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    step="0.25"
                    min={0.25}
                    max={project.orgLimits.neonMaxCu}
                    value={effective.neonMaxCu}
                    onChange={(e) =>
                      setLimitsDraft((d) => ({ ...d, neonMaxCu: Number(e.target.value) }))
                    }
                  />
                )}
              </Field>
              <Field label={`Neon max storage GB (ceiling: ${project.orgLimits.neonMaxStorageGb})`}>
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    min={1}
                    max={project.orgLimits.neonMaxStorageGb}
                    value={effective.neonMaxStorageGb}
                    onChange={(e) =>
                      setLimitsDraft((d) => ({ ...d, neonMaxStorageGb: Number(e.target.value) }))
                    }
                  />
                )}
              </Field>
              <Field label="Neon region">
                {(control) => (
                  <Select
                    {...control}
                    value={effective.neonRegion}
                    onChange={(e) =>
                      setLimitsDraft((d) => ({
                        ...d,
                        neonRegion: e.target.value as (typeof HOSTING_NEON_REGIONS)[number],
                      }))
                    }
                  >
                    {HOSTING_NEON_REGIONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>

              <Field label={`AWS Lambda memory MB (ceiling: ${project.orgLimits.awsMemoryMb})`}>
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    step={128}
                    min={128}
                    max={project.orgLimits.awsMemoryMb}
                    value={effective.awsMemoryMb}
                    onChange={(e) =>
                      setLimitsDraft((d) => ({ ...d, awsMemoryMb: Number(e.target.value) }))
                    }
                  />
                )}
              </Field>
              <Field label={`AWS timeout sec (ceiling: ${project.orgLimits.awsTimeoutSeconds})`}>
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    min={1}
                    max={project.orgLimits.awsTimeoutSeconds}
                    value={effective.awsTimeoutSeconds}
                    onChange={(e) =>
                      setLimitsDraft((d) => ({ ...d, awsTimeoutSeconds: Number(e.target.value) }))
                    }
                  />
                )}
              </Field>
              <Field
                label={`AWS max concurrency (ceiling: ${project.orgLimits.awsMaxConcurrency})`}
              >
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    min={1}
                    max={project.orgLimits.awsMaxConcurrency}
                    value={effective.awsMaxConcurrency}
                    onChange={(e) =>
                      setLimitsDraft((d) => ({ ...d, awsMaxConcurrency: Number(e.target.value) }))
                    }
                  />
                )}
              </Field>
              <Field label="AWS Lambda region">
                {(control) => (
                  <Select
                    {...control}
                    value={effective.awsRegion}
                    onChange={(e) =>
                      setLimitsDraft((d) => ({
                        ...d,
                        awsRegion: e.target.value as (typeof HOSTING_AWS_REGIONS)[number],
                      }))
                    }
                  >
                    {HOSTING_AWS_REGIONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" variant="primary" busy={updateProject.isPending}>
                Save repository limits
              </Button>
              {project.limitsOverride ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setLimitsDraft({});
                    updateProject.mutate({ limitsOverride: null });
                  }}
                >
                  Reset to organization defaults
                </Button>
              ) : null}
            </div>
          </form>
        </Panel>

        {/* 6. Encrypted Environment Variables */}
        <Panel>
          <PanelHeader>
            <span className="font-medium text-on-surface">Environment variables</span>
          </PanelHeader>
          <div className="space-y-4 p-4">
            {setEnvVar.error ? <InlineError error={setEnvVar.error} /> : null}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (envKey.trim()) setEnvVar.mutate();
              }}
              className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]"
            >
              <Input
                value={envKey}
                onChange={(e) => setEnvKey(e.target.value)}
                placeholder="KEY_NAME"
                aria-label="Environment variable key"
                className="font-mono"
              />
              <Input
                type={envSecret ? "password" : "text"}
                value={envValue}
                onChange={(e) => setEnvValue(e.target.value)}
                placeholder="Value"
                aria-label="Environment variable value"
              />
              <Select
                aria-label="Environment scope"
                value={envScope}
                onChange={(e) => setEnvScope(e.target.value as "all" | "production" | "preview")}
              >
                <option value="all">All</option>
                <option value="production">Production</option>
                <option value="preview">Preview</option>
              </Select>
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                busy={setEnvVar.isPending}
                disabled={envKey.trim() === ""}
              >
                Save
              </Button>
            </form>
            <Checkbox
              label="Mark as secret (write-only encrypted value)"
              checked={envSecret}
              onChange={(e) => setEnvSecret(e.target.checked)}
            />

            {data.envVars.length > 0 ? (
              <div className="divide-y divide-border rounded border border-border">
                {data.envVars.map((v) => (
                  <div
                    key={v.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-medium text-on-surface">{v.key}</span>
                      <Badge tone="neutral">{v.environment}</Badge>
                      {v.isSecret ? <Badge tone="neutral">secret</Badge> : null}
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={deleteEnvVar.isPending}
                      onClick={() => deleteEnvVar.mutate(v.id)}
                    >
                      Delete
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </Panel>

        {/* 7. Eject to Connected Infrawrench Accounts */}
        <Panel>
          <PanelHeader>
            <span className="font-medium text-on-surface">Eject to your Infrawrench accounts</span>
          </PanelHeader>
          <div className="space-y-4 p-4">
            <p className="text-xs text-on-surface-muted">
              Move Cloudflare Workers, Neon Postgres, and/or AWS Lambda SnapStart directly into
              cloud accounts connected to your Infrawrench organization. Ejected resources carry $0
              Infrawrench markup. The managed OCI container registry always remains on Ombud so you
              never have to operate an ECR/R2 registry yourself.
            </p>

            {planEject.error ? <InlineError error={planEject.error} /> : null}
            {executeEject.error ? <InlineError error={executeEject.error} /> : null}

            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Cloudflare account">
                {(control) => (
                  <Select
                    {...control}
                    value={cfAccountId || project.cloudflareAccountId || ""}
                    onChange={(e) => setCfAccountId(e.target.value)}
                  >
                    <option value="">Keep Infrawrench managed</option>
                    {cfAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Neon account">
                {(control) => (
                  <Select
                    {...control}
                    value={neonAccountId || project.neonAccountId || ""}
                    onChange={(e) => setNeonAccountId(e.target.value)}
                  >
                    <option value="">Keep Infrawrench managed</option>
                    {neonAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="AWS account (Lambda SnapStart)">
                {(control) => (
                  <Select
                    {...control}
                    value={awsAccountId || project.awsAccountId || ""}
                    onChange={(e) => setAwsAccountId(e.target.value)}
                  >
                    <option value="">Keep Infrawrench managed</option>
                    {awsAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>

            <div className="flex items-center gap-2 rounded border border-border bg-surface-inset px-3 py-2 text-xs text-on-surface-muted">
              <Icon name="lock" size={13} className="shrink-0 text-accent" />
              <span>
                <strong>Container Registry:</strong> Kept on Ombud Managed R2 Registry (not
                ejected).
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                busy={planEject.isPending}
                onClick={() => planEject.mutate()}
              >
                Preview ejection plan &amp; Terraform
              </Button>
              {ejectPlan ? (
                <Button
                  size="sm"
                  variant="primary"
                  busy={executeEject.isPending}
                  onClick={() => executeEject.mutate()}
                >
                  Eject selected providers
                </Button>
              ) : null}
            </div>

            {ejectPlan ? (
              <div className="space-y-3 rounded border border-border bg-surface-inset p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-on-surface">
                    Ejection plan ({ejectPlan.resultingStatus})
                  </span>
                  <Badge tone="neutral">{ejectPlan.containerRegistryPolicy}</Badge>
                </div>
                <p className="text-on-surface-muted">{ejectPlan.containerRegistryNote}</p>
                <div className="space-y-1.5">
                  {ejectPlan.steps.map((step) => (
                    <div
                      key={step.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-surface px-2.5 py-1.5"
                    >
                      <div>
                        <span className="font-medium text-on-surface">{step.title}</span>
                        <span className="block text-[11px] text-on-surface-muted">
                          {step.detail}
                        </span>
                      </div>
                      <Badge tone={step.action === "migrate" ? "notice" : "neutral"}>
                        {step.action}
                      </Badge>
                    </div>
                  ))}
                </div>
                {ejectPlan.warnings.length > 0 ? (
                  <ul className="list-disc space-y-0.5 pl-4 text-warning">
                    {ejectPlan.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                ) : null}
                <div>
                  <p className="mb-1 text-[11px] font-medium text-on-surface-muted">
                    Generated Terraform HCL (optional export)
                  </p>
                  <pre className="max-h-56 overflow-auto rounded border border-border bg-surface-sunken p-2.5 font-mono text-[11px] text-on-surface">
                    {ejectPlan.terraformHcl}
                  </pre>
                </div>
              </div>
            ) : null}
          </div>
        </Panel>
      </div>
    </RepoSettingsLayout>
  );
}
