/**
 * Dev mock handlers for Ombud Hosting (`hosting.*` contract endpoints).
 */
import {
  DEFAULT_HOSTING_LIMITS,
  DEFAULT_HOSTING_PREVIEW_DOMAIN,
  DEFAULT_HOSTING_REGISTRY_HOST,
  clampRepoLimitsToOrg,
  hostingBranchHostname,
  hostingDeploymentHostname,
  hostingProductionHostname,
  hostingProjectSlug,
  type HostingBranchPreviewView,
  type HostingCustomDomainView,
  type HostingDatabaseView,
  type HostingDeploymentView,
  type HostingEnvVarView,
  type HostingOverview,
  type HostingProjectView,
} from "@infrawrench/git-contract";
import { defineMockHandlers, mockError, notFound } from "../define";
import { findRepository, requireUser } from "../db";
import { newId } from "../settings-data";

interface MockHostingState {
  project: HostingProjectView | null;
  databases: HostingDatabaseView[];
  branches: HostingBranchPreviewView[];
  deployments: HostingDeploymentView[];
  domains: HostingCustomDomainView[];
  envVars: HostingEnvVarView[];
  configYaml: string | null;
}

const byRepoId = new Map<string, MockHostingState>();

function stateFor(repoId: string): MockHostingState {
  let state = byRepoId.get(repoId);
  if (!state) {
    state = {
      project: null,
      databases: [],
      branches: [],
      deployments: [],
      domains: [],
      envVars: [],
      configYaml: null,
    };
    byRepoId.set(repoId, state);
  }
  return state;
}

const MOCK_ACCOUNTS = [
  { id: "acc_cf_1", pluginId: "cloudflare" as const, displayName: "Acme Production Cloudflare" },
  { id: "acc_neon_1", pluginId: "neon" as const, displayName: "Acme Neon Postgres" },
  { id: "acc_aws_1", pluginId: "aws" as const, displayName: "Acme AWS Production (us-east-1)" },
];

export default defineMockHandlers({
  hosting: {
    overview: ({ params }): HostingOverview => {
      const repo = findRepository(params.owner, params.repo);
      const state = stateFor(repo.id);
      return {
        previewDomain: DEFAULT_HOSTING_PREVIEW_DOMAIN,
        registryHost: DEFAULT_HOSTING_REGISTRY_HOST,
        project: state.project,
        databases: state.databases,
        branches: state.branches,
        deployments: state.deployments,
        domains: state.domains,
        envVars: state.envVars,
        images: [],
        configYaml: state.configYaml,
      };
    },

    analyze: ({ params, payload }) => {
      findRepository(params.owner, params.repo);
      requireUser();
      const yaml = [
        "version: 1",
        "framework: tanstack-router",
        "runtime: worker",
        "build:",
        "  install: pnpm install --frozen-lockfile",
        "  command: pnpm build",
        "  output: dist",
        "database:",
        "  provider: neon",
        "  hyperdrive: true",
        "  branching: true",
        "skew_protection:",
        "  enabled: true",
        "  max_age_seconds: 86400",
        "  retain_versions: 10",
        "previews:",
        "  protection: auto",
        "  external_require_approval: true",
      ].join("\n");
      return {
        framework: "tanstack-router",
        packageManager: "pnpm",
        runtime: "worker" as const,
        nativeModules: [],
        durableObjects: [],
        databaseDetected: true,
        ormDetected: "drizzle",
        migrationCommand: "pnpm db:migrate",
        migrationDirectory: "drizzle",
        hasDockerfile: false,
        confidence: "high" as const,
        usedAi: Boolean(payload.useAi),
        notes: ["Detected TanStack Router app ready for Cloudflare Workers + Neon Hyperdrive."],
        yaml,
      };
    },

    enable: ({ params, payload }): HostingOverview => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      const now = new Date().toISOString();
      const slug = hostingProjectSlug(repo.owner.slug, repo.name);
      const project: HostingProjectView = {
        id: newId("hp"),
        slug,
        enabled: true,
        configPath: ".infrawrench/deploy.yml",
        framework: "tanstack-router",
        runtime: payload.runtime ?? "worker",
        productionUrl: `https://${hostingProductionHostname(slug)}`,
        autoDeployProduction: true,
        autoDeployPreviews: true,
        externalPreviewsRequireApproval: true,
        previewProtection: payload.previewProtection ?? "auto",
        hasPreviewPassword: Boolean(payload.previewPassword),
        skewProtectionEnabled: true,
        skewMaxAgeSeconds: DEFAULT_HOSTING_LIMITS.skewProtectionMaxAgeSeconds,
        retainedVersions: DEFAULT_HOSTING_LIMITS.maxRetainedVersions,
        ejectStatus: "managed",
        cloudflareAccountId: null,
        neonAccountId: null,
        awsAccountId: null,
        ejectedAt: null,
        activeProductionDeploymentId: null,
        neonProjectId: "neon_mock_1",
        neonRegion: DEFAULT_HOSTING_LIMITS.neonRegion,
        awsLambdaFunctionName: null,
        awsRegion: null,
        limitsOverride: null,
        effectiveLimits: { ...DEFAULT_HOSTING_LIMITS },
        orgLimits: { ...DEFAULT_HOSTING_LIMITS },
        lastDeployedAt: now,
        createdAt: now,
        updatedAt: now,
      };
      state.project = project;
      state.configYaml = payload.yaml ?? "version: 1\nruntime: worker\n";
      if (payload.database !== false && state.databases.length === 0) {
        state.databases.push({
          id: newId("hdb"),
          name: "primary",
          binding: "HYPERDRIVE",
          provider: "neon",
          isPrimary: true,
          neonProjectId: "neon_mock_1",
          neonBranchId: "br-main",
          neonEndpointHost: "ep-mock-1.us-east-2.aws.neon.tech",
          hyperdriveConfigId: "hd_mock_1",
          hyperdriveCaching: true,
          hyperdriveMaxAgeSeconds: 60,
          ejected: false,
          sqlUiAvailable: true,
          createdAt: now,
        });
      }
      const depId = newId("hdep");
      const shortId = depId.slice(-8);
      state.deployments.unshift({
        id: depId,
        shortId,
        branchName: repo.defaultBranch,
        isProduction: true,
        isExternal: false,
        commitSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
        status: "ready",
        runtime: project.runtime,
        approvedByUserId: null,
        approvedAt: null,
        previewUrl: `https://${hostingProductionHostname(slug)}`,
        deploymentUrl: `https://${hostingDeploymentHostname(slug, shortId)}`,
        cfWorkerScript: `${slug}--d-${shortId}`,
        awsLambdaVersion: null,
        awsLambdaAlias: null,
        nativeRoutes: [],
        containerImageRef: null,
        migrationStatus: "succeeded",
        migrationLog: "Migrations applied cleanly.",
        buildLog: "Built and deployed to Cloudflare Workers.",
        skewExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        errorMessage: null,
        startedAt: now,
        finishedAt: now,
        createdAt: now,
      });
      state.project = { ...project, activeProductionDeploymentId: depId };
      return {
        previewDomain: DEFAULT_HOSTING_PREVIEW_DOMAIN,
        registryHost: DEFAULT_HOSTING_REGISTRY_HOST,
        project: state.project,
        databases: state.databases,
        branches: state.branches,
        deployments: state.deployments,
        domains: state.domains,
        envVars: state.envVars,
        images: [],
        configYaml: state.configYaml,
      };
    },

    update: ({ params, payload }): HostingProjectView => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      if (!state.project) throw notFound("Hosting project not found");
      const nextLimitsOverride =
        payload.limitsOverride === undefined
          ? state.project.limitsOverride
          : payload.limitsOverride;
      const effectiveLimits = clampRepoLimitsToOrg(
        DEFAULT_HOSTING_LIMITS,
        nextLimitsOverride ?? undefined,
      );
      state.project = {
        ...state.project,
        enabled: payload.enabled ?? state.project.enabled,
        autoDeployProduction: payload.autoDeployProduction ?? state.project.autoDeployProduction,
        autoDeployPreviews: payload.autoDeployPreviews ?? state.project.autoDeployPreviews,
        externalPreviewsRequireApproval:
          payload.externalPreviewsRequireApproval ?? state.project.externalPreviewsRequireApproval,
        previewProtection: payload.previewProtection ?? state.project.previewProtection,
        hasPreviewPassword:
          payload.previewPassword !== undefined
            ? payload.previewPassword !== null
            : state.project.hasPreviewPassword,
        skewProtectionEnabled: payload.skewProtectionEnabled ?? state.project.skewProtectionEnabled,
        skewMaxAgeSeconds: payload.skewMaxAgeSeconds ?? state.project.skewMaxAgeSeconds,
        retainedVersions: payload.retainedVersions ?? state.project.retainedVersions,
        limitsOverride: nextLimitsOverride,
        effectiveLimits,
        updatedAt: new Date().toISOString(),
      };
      return state.project;
    },

    deploy: ({ params, payload }): HostingDeploymentView => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      if (!state.project) throw notFound("Hosting project not found");
      const now = new Date().toISOString();
      const branch = payload.branch ?? repo.defaultBranch;
      const isProd = branch === repo.defaultBranch;
      const depId = newId("hdep");
      const shortId = depId.slice(-8);
      const dep: HostingDeploymentView = {
        id: depId,
        shortId,
        branchName: branch,
        isProduction: isProd,
        isExternal: false,
        commitSha: payload.commitSha ?? "11223344556677889900aabbccddeeff00112233",
        status: "ready",
        runtime: state.project.runtime,
        approvedByUserId: null,
        approvedAt: null,
        previewUrl: isProd
          ? `https://${hostingProductionHostname(state.project.slug)}`
          : `https://${hostingBranchHostname(state.project.slug, branch)}`,
        deploymentUrl: `https://${hostingDeploymentHostname(state.project.slug, shortId)}`,
        cfWorkerScript: `${state.project.slug}--d-${shortId}`,
        awsLambdaVersion: null,
        awsLambdaAlias: null,
        nativeRoutes: [],
        containerImageRef: null,
        migrationStatus: "succeeded",
        migrationLog: "Migrations up to date.",
        buildLog: "Deployed cleanly.",
        skewExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        errorMessage: null,
        startedAt: now,
        finishedAt: now,
        createdAt: now,
      };
      state.deployments.unshift(dep);
      if (isProd) {
        state.project = { ...state.project, activeProductionDeploymentId: dep.id };
      }
      return dep;
    },

    approveDeployment: ({ params }): HostingDeploymentView => {
      const repo = findRepository(params.owner, params.repo);
      const user = requireUser();
      const state = stateFor(repo.id);
      const dep = state.deployments.find((d) => d.id === params.deploymentId);
      if (!dep) throw notFound("Deployment not found");
      const now = new Date().toISOString();
      const updated: HostingDeploymentView = {
        ...dep,
        status: "ready",
        approvedByUserId: user.id,
        approvedAt: now,
      };
      state.deployments = state.deployments.map((d) => (d.id === dep.id ? updated : d));
      return updated;
    },

    promoteDeployment: ({ params }): HostingDeploymentView => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      if (!state.project) throw notFound("Hosting project not found");
      const dep = state.deployments.find((d) => d.id === params.deploymentId);
      if (!dep) throw notFound("Deployment not found");
      state.project = { ...state.project, activeProductionDeploymentId: dep.id };
      return dep;
    },

    addDatabase: ({ params, payload }): HostingDatabaseView => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      if (!state.project) throw notFound("Hosting project not found");
      const now = new Date().toISOString();
      const db: HostingDatabaseView = {
        id: newId("hdb"),
        name: payload.name,
        binding: payload.binding ?? "HYPERDRIVE",
        provider: payload.provider,
        isPrimary: false,
        neonProjectId: payload.provider === "neon" ? "neon_mock_extra" : null,
        neonBranchId: payload.provider === "neon" ? "br-main" : null,
        neonEndpointHost: payload.provider === "neon" ? "ep-extra.neon.tech" : null,
        hyperdriveConfigId: newId("hd"),
        hyperdriveCaching: payload.caching ?? true,
        hyperdriveMaxAgeSeconds: payload.maxAgeSeconds ?? 60,
        ejected: false,
        sqlUiAvailable: payload.provider === "neon" && state.project.neonAccountId === null,
        createdAt: now,
      };
      state.databases.push(db);
      return db;
    },

    deleteDatabase: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      state.databases = state.databases.filter((d) => d.id !== params.databaseId);
      return { ok: true as const };
    },

    sqlSchema: ({ params, query }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      if (state.project?.neonAccountId) {
        throw mockError(409, "SQL console is unavailable after ejecting Neon");
      }
      return {
        branchName: query?.branchName ?? repo.defaultBranch,
        tables: [
          {
            schema: "public",
            name: "users",
            estimatedRows: 42,
            columns: [
              { name: "id", dataType: "uuid", nullable: false, defaultValue: "gen_random_uuid()" },
              { name: "email", dataType: "text", nullable: false, defaultValue: null },
              {
                name: "created_at",
                dataType: "timestamptz",
                nullable: false,
                defaultValue: "now()",
              },
            ],
          },
        ],
      };
    },

    sqlQuery: ({ params, payload }) => {
      findRepository(params.owner, params.repo);
      requireUser();
      return {
        command: payload.query.trim().split(/\s+/)[0]?.toUpperCase() ?? "SELECT",
        rowCount: 1,
        fields: [
          { name: "id", dataTypeID: 2950 },
          { name: "email", dataTypeID: 25 },
        ],
        rows: [{ id: "00000000-0000-0000-0000-000000000001", email: "mara@acme.example" }],
        durationMs: 12,
        truncated: false,
      };
    },

    addDomain: ({ params, payload }): HostingCustomDomainView => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      if (!state.project) throw notFound("Hosting project not found");
      const now = new Date().toISOString();
      const domain: HostingCustomDomainView = {
        id: newId("hdom"),
        hostname: payload.hostname,
        branchName: payload.branchName ?? null,
        status: "pending_validation",
        sslStatus: "pending_validation",
        cnameTarget: `${state.project.slug}.fallback.${DEFAULT_HOSTING_PREVIEW_DOMAIN}`,
        verificationRecords: [
          {
            type: "txt",
            name: `_cf-custom-hostname.${payload.hostname}`,
            value: "mock-verification-token",
          },
        ],
        lastError: null,
        lastCheckedAt: now,
        createdAt: now,
      };
      state.domains.push(domain);
      return domain;
    },

    verifyDomain: ({ params }): HostingCustomDomainView => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      const found = state.domains.find((d) => d.id === params.domainId);
      if (!found) throw notFound("Domain not found");
      const updated: HostingCustomDomainView = {
        ...found,
        status: "active",
        sslStatus: "active",
        lastCheckedAt: new Date().toISOString(),
      };
      state.domains = state.domains.map((d) => (d.id === found.id ? updated : d));
      return updated;
    },

    deleteDomain: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      state.domains = state.domains.filter((d) => d.id !== params.domainId);
      return { ok: true as const };
    },

    setEnvVar: ({ params, payload }): HostingEnvVarView => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      const now = new Date().toISOString();
      const entry: HostingEnvVarView = {
        id: newId("henv"),
        environment: payload.environment ?? "all",
        key: payload.key,
        isSecret: payload.isSecret ?? true,
        updatedAt: now,
      };
      state.envVars = [
        ...state.envVars.filter(
          (v) => !(v.key === entry.key && v.environment === entry.environment),
        ),
        entry,
      ];
      return entry;
    },

    deleteEnvVar: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      state.envVars = state.envVars.filter((v) => v.id !== params.envVarId);
      return { ok: true as const };
    },

    ejectAccounts: ({ params }) => {
      findRepository(params.owner, params.repo);
      requireUser();
      return { accounts: MOCK_ACCOUNTS };
    },

    ejectPlan: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      if (!state.project) throw notFound("Hosting project not found");
      const any = Boolean(
        payload.cloudflareAccountId || payload.neonAccountId || payload.awsAccountId,
      );
      return {
        projectSlug: state.project.slug,
        runtime: state.project.runtime,
        resultingStatus: any ? ("partial" as const) : ("managed" as const),
        containerRegistryPolicy: "retained_managed" as const,
        containerRegistryNote:
          "Container registry remains managed on Ombud Workers + R2 ($0 egress).",
        steps: [
          {
            id: "registry",
            provider: "registry" as const,
            action: "keep_managed" as const,
            title: "Keep Ombud Managed Container Registry",
            detail: "Images stay hosted on registry.ombud.io with zero egress fees.",
          },
        ],
        warnings: payload.neonAccountId
          ? ["Ejecting Neon disables the built-in Ombud SQL console."]
          : [],
        terraformHcl: `# Generated Terraform for ${state.project.slug}\n`,
      };
    },

    eject: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      const state = stateFor(repo.id);
      if (!state.project) throw notFound("Hosting project not found");
      const now = new Date().toISOString();
      const resultingStatus: "managed" | "partial" | "ejected" =
        payload.cloudflareAccountId && payload.neonAccountId
          ? "ejected"
          : payload.cloudflareAccountId || payload.neonAccountId || payload.awsAccountId
            ? "partial"
            : "managed";
      state.project = {
        ...state.project,
        cloudflareAccountId: payload.cloudflareAccountId,
        neonAccountId: payload.neonAccountId,
        awsAccountId: payload.awsAccountId,
        ejectStatus: resultingStatus,
        ejectedAt: now,
        updatedAt: now,
      };
      if (payload.neonAccountId) {
        state.databases = state.databases.map((d) =>
          d.provider === "neon" ? { ...d, ejected: true, sqlUiAvailable: false } : d,
        );
      }
      return {
        ejectionId: newId("hej"),
        status: "completed" as const,
        project: state.project,
        plan: {
          projectSlug: state.project.slug,
          runtime: state.project.runtime,
          resultingStatus,
          containerRegistryPolicy: "retained_managed" as const,
          containerRegistryNote:
            "Container registry remains managed on Ombud Workers + R2 ($0 egress).",
          steps: [],
          warnings: [],
          terraformHcl: `# Generated Terraform for ${state.project.slug}\n`,
        },
        progress: [
          {
            step: "complete",
            status: "completed",
            detail: "Ejection completed; container registry retained managed.",
            at: now,
          },
        ],
      };
    },
  },
});
