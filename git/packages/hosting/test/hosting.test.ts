import { describe, expect, it } from "vitest";
import { DEFAULT_HOSTING_LIMITS } from "@infrawrench/client-core";
import {
  CONTAINER_REGISTRY_RETAINED_NOTE,
  DEFAULT_SKEW_PROTECTION,
  DeployConfigError,
  analyzeRepository,
  buildDeployAnalysisPrompt,
  buildEjectionPlan,
  buildSkewCookieHeader,
  deployPipelineYaml,
  generateSnapStartDockerfile,
  hashPreviewPassword,
  lambdaAliasForDeployment,
  matchesNativeRoute,
  parseAiDeployResponse,
  parseDeployConfig,
  parseHostingHost,
  parseWranglerConfigText,
  partitionSkewVersions,
  resolveEffectiveProtection,
  resolveSkewTarget,
  serializeDeployConfig,
  signPreviewAuthToken,
  verifyPreviewAuthToken,
  verifyPreviewPassword,
  workerScriptForDeployment,
  workerScriptForStatefulEnvironment,
} from "../src/index";

describe("deploy.yml config parser and serializer", () => {
  it("parses and round-trips a hybrid Workers + Lambda SnapStart + Neon + Hyperdrive config", () => {
    const yaml = `
version: 1
framework: nextjs
runtime: hybrid
build:
  install: pnpm install --frozen-lockfile
  command: pnpm build
  output: .open-next/assets
  workerEntry: .open-next/worker.js
lambda:
  enabled: true
  snapStart: true
  memoryMb: 1024
  timeoutSeconds: 30
  nativeRoutes:
    - /api/images/*
    - /api/pdf
  nativeModules:
    - sharp
database:
  provider: neon
  pgVersion: 17
  hyperdrive:
    enabled: true
    binding: HYPERDRIVE
    caching: true
  migrations:
    command: pnpm db:migrate
    directory: drizzle
    runOnPreview: true
databases:
  - name: analytics
    provider: external
    connectionSecret: ANALYTICS_DATABASE_URL
    hyperdrive:
      binding: ANALYTICS_HD
      caching: false
skewProtection:
  enabled: true
  maxAgeSeconds: 43200
  retainedVersions: 8
previews:
  enabled: true
  protection: password
  branchDatabase: true
autoDeploy:
  production: true
  previews: true
domains:
  - app.example.com
`;
    const parsed = parseDeployConfig(yaml);
    expect(parsed.runtime).toBe("hybrid");
    expect(parsed.lambda?.snapStart).toBe(true);
    expect(parsed.lambda?.nativeRoutes).toEqual(["/api/images/*", "/api/pdf"]);
    expect(parsed.database?.provider).toBe("neon");
    expect(parsed.database?.hyperdrive.binding).toBe("HYPERDRIVE");
    expect(parsed.databases?.[0]?.provider).toBe("external");
    expect(parsed.databases?.[0]?.hyperdrive.binding).toBe("ANALYTICS_HD");
    expect(parsed.skewProtection.maxAgeSeconds).toBe(43200);
    expect(parsed.previews.protection).toBe("password");
    expect(parsed.domains).toEqual(["app.example.com"]);

    const roundTripped = parseDeployConfig(serializeDeployConfig(parsed));
    expect(roundTripped).toEqual(parsed);
  });

  it("parses and round-trips Cloudflare Durable Objects bindings and migrations in deploy.yml", () => {
    const yaml = `
version: 1
framework: cloudflare-worker
runtime: worker
build:
  command: pnpm build
  output: dist
  workerEntry: src/index.ts
edge:
  compatibilityDate: "2026-11-20"
  compatibilityFlags:
    - nodejs_compat
  durableObjects:
    - binding: CHAT_ROOM
      className: ChatRoom
      storage: sqlite
    - binding: RATE_LIMITER
      className: RateLimiter
      storage: kv
    - binding: SHARED_AUTH
      className: AuthSession
      scriptName: auth-worker
  migrations:
    - tag: v1
      newSqliteClasses:
        - ChatRoom
      newClasses:
        - RateLimiter
    - tag: v2
      renamedClasses:
        - from: LegacyRoom
          to: ChatRoom
      deletedClasses:
        - OldCounter
      transferredClasses:
        - from: OldSession
          fromScript: legacy-worker
          to: ImportedSession
`;
    const parsed = parseDeployConfig(yaml);
    expect(parsed.edge?.durableObjects).toEqual([
      { binding: "CHAT_ROOM", className: "ChatRoom", storage: "sqlite" },
      { binding: "RATE_LIMITER", className: "RateLimiter", storage: "kv" },
      { binding: "SHARED_AUTH", className: "AuthSession", scriptName: "auth-worker" },
    ]);
    expect(parsed.edge?.migrations).toEqual([
      { tag: "v1", newSqliteClasses: ["ChatRoom"], newClasses: ["RateLimiter"] },
      {
        tag: "v2",
        renamedClasses: [{ from: "LegacyRoom", to: "ChatRoom" }],
        deletedClasses: ["OldCounter"],
        transferredClasses: [
          { from: "OldSession", fromScript: "legacy-worker", to: "ImportedSession" },
        ],
      },
    ]);

    const roundTripped = parseDeployConfig(serializeDeployConfig(parsed));
    expect(roundTripped).toEqual(parsed);
  });

  it("rejects invalid Durable Object bindings, class names, and duplicate migration tags", () => {
    expect(() =>
      parseDeployConfig(
        `version: 1\nbuild:\n  output: dist\nedge:\n  durableObjects:\n    - binding: bad-binding\n      className: Room`,
      ),
    ).toThrow(/UPPER_SNAKE_CASE/);
    expect(() =>
      parseDeployConfig(
        `version: 1\nbuild:\n  output: dist\nedge:\n  durableObjects:\n    - binding: ROOM\n      className: "123Invalid"`,
      ),
    ).toThrow(/class identifier/);
    expect(() =>
      parseDeployConfig(
        `version: 1\nbuild:\n  output: dist\nedge:\n  durableObjects:\n    - binding: ROOM\n      className: Room\n      storage: postgres`,
      ),
    ).toThrow(/"sqlite" or "kv"/);
    expect(() =>
      parseDeployConfig(
        `version: 1\nbuild:\n  output: dist\nedge:\n  durableObjects:\n    - binding: ROOM\n      className: Room\n    - binding: ROOM\n      className: Room2`,
      ),
    ).toThrow(/Duplicate edge.durableObjects binding/);
    expect(() =>
      parseDeployConfig(
        `version: 1\nbuild:\n  output: dist\nedge:\n  migrations:\n    - tag: v1\n      newSqliteClasses: [Room]\n    - tag: v1\n      deletedClasses: [Room]`,
      ),
    ).toThrow(/Duplicate edge.migrations tag/);
  });

  it("rejects path traversal and invalid bindings", () => {
    expect(() => parseDeployConfig(`version: 1\nbuild:\n  output: ../escape`)).toThrow(
      DeployConfigError,
    );
    expect(() =>
      parseDeployConfig(`version: 1\nbuild:\n  output: dist\ndatabase:\n  provider: external`),
    ).toThrow(/connectionSecret/);
    expect(() =>
      parseDeployConfig(
        `version: 1\nbuild:\n  output: dist\ndatabase:\n  provider: neon\n  hyperdrive:\n    binding: bad-name`,
      ),
    ).toThrow(/UPPER_SNAKE_CASE/);
  });
});

describe("repository analyzer and AI prompt", () => {
  it("detects native modules + Drizzle + Neon + Lambda SnapStart hybrid runtime", () => {
    const snapshot = {
      files: ["package.json", "pnpm-lock.yaml", "drizzle.config.ts", "src/index.ts"],
      contents: {
        "package.json": JSON.stringify({
          scripts: { build: "tsc", "db:migrate": "drizzle-kit migrate" },
          dependencies: {
            hono: "^4.0.0",
            sharp: "^0.34.0",
            "drizzle-orm": "^0.40.0",
            postgres: "^3.4.0",
          },
        }),
      },
    };
    const analysis = analyzeRepository(snapshot);
    expect(analysis.runtime).toBe("hybrid");
    expect(analysis.nativeModules).toContain("sharp");
    expect(analysis.databaseDetected).toBe(true);
    expect(analysis.ormDetected).toBe("drizzle");
    expect(analysis.migrationCommand).toBe("pnpm run db:migrate");
    expect(analysis.config.lambda?.snapStart).toBe(true);
    expect(analysis.config.database?.hyperdrive.enabled).toBe(true);

    const prompt = buildDeployAnalysisPrompt(snapshot, analysis);
    expect(prompt.system).toContain("SnapStart");
    expect(prompt.user).toContain("sharp");

    const parsedAi = parseAiDeployResponse(
      "Here is your config:\n```yaml\n" + analysis.yaml + "\n```",
    );
    expect(parsedAi.config.runtime).toBe("hybrid");
  });

  it("parses Durable Objects and migrations from wrangler.jsonc and wrangler.toml during analysis", () => {
    const jsonc = `
    {
      // Realtime chat worker
      "name": "chat-app",
      "main": "src/worker.ts",
      "compatibility_date": "2026-11-20",
      "durable_objects": {
        "bindings": [
          { "name": "CHAT_ROOM", "class_name": "ChatRoom" },
        ],
      },
      "migrations": [
        { "tag": "v1", "new_sqlite_classes": ["ChatRoom"] },
      ],
    }
    `;
    const analysisJsonc = analyzeRepository({
      files: ["package.json", "wrangler.jsonc", "src/worker.ts"],
      contents: {
        "package.json": JSON.stringify({ scripts: { build: "tsc" }, dependencies: {} }),
        "wrangler.jsonc": jsonc,
      },
    });
    expect(analysisJsonc.runtime).toBe("worker");
    expect(analysisJsonc.durableObjects).toEqual(["CHAT_ROOM (ChatRoom)"]);
    expect(analysisJsonc.config.edge?.durableObjects).toEqual([
      { binding: "CHAT_ROOM", className: "ChatRoom", storage: "sqlite" },
    ]);
    expect(analysisJsonc.config.edge?.migrations).toEqual([
      { tag: "v1", newSqliteClasses: ["ChatRoom"] },
    ]);
    expect(analysisJsonc.notes.some((n) => n.includes("Durable Objects"))).toBe(true);

    const toml = `
# Wrangler TOML with inline table bindings + array-of-tables migrations
name = "counter-worker"
main = "src/index.ts"
compatibility_date = "2026-11-20"

[durable_objects]
bindings = [
  { name = "COUNTER", class_name = "Counter" },
  { name = "EXT_DO", class_name = "ExternalObj", script_name = "other-worker" }
]

[[migrations]]
tag = "v1"
new_classes = ["Counter"]

[[migrations]]
tag = "v2"
renamed_classes = [{ from = "OldCounter", to = "Counter" }]
`;
    const parsedToml = parseWranglerConfigText("wrangler.toml", toml);
    expect(parsedToml?.durableObjects).toEqual([
      { name: "COUNTER", className: "Counter" },
      { name: "EXT_DO", className: "ExternalObj", scriptName: "other-worker" },
    ]);
    expect(parsedToml?.migrations).toEqual([
      { tag: "v1", newClasses: ["Counter"] },
      { tag: "v2", renamedClasses: [{ from: "OldCounter", to: "Counter" }] },
    ]);

    const analysisToml = analyzeRepository({
      files: ["package.json", "wrangler.toml", "src/index.ts"],
      contents: {
        "package.json": JSON.stringify({ dependencies: {} }),
        "wrangler.toml": toml,
      },
    });
    expect(analysisToml.config.edge?.durableObjects).toEqual([
      { binding: "COUNTER", className: "Counter", storage: "kv" },
      { binding: "EXT_DO", className: "ExternalObj", scriptName: "other-worker" },
    ]);

    const arrayTableToml = `
[[durable_objects.bindings]]
name = "GAME_STATE"
class_name = "GameState"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["GameState"]
`;
    const parsedArrayTable = parseWranglerConfigText("wrangler.toml", arrayTableToml);
    expect(parsedArrayTable?.durableObjects).toEqual([
      { name: "GAME_STATE", className: "GameState" },
    ]);
    expect(parsedArrayTable?.migrations).toEqual([{ tag: "v1", newSqliteClasses: ["GameState"] }]);
  });

  it("generates SnapStart Dockerfile with required AWS feature label and CI pipeline", () => {
    const analysis = analyzeRepository({
      files: ["package.json", "pnpm-lock.yaml", "drizzle.config.ts"],
      contents: {
        "package.json": JSON.stringify({
          scripts: { build: "vite build", "db:migrate": "drizzle-kit migrate" },
          dependencies: { express: "^5.0.0", sharp: "^0.34.0", "drizzle-orm": "^0.40.0" },
        }),
      },
    });
    const dockerfile = generateSnapStartDockerfile(analysis.config);
    expect(dockerfile).toContain('LABEL com.amazonaws.lambda.feature.snapstart="Allow"');
    expect(dockerfile).toContain("aws-lambda-adapter");

    const pipeline = deployPipelineYaml({
      projectSlug: "shop-acme",
      deploymentShortId: "a1b2c3d4",
      branch: "feat/checkout",
      isProduction: false,
      registryHost: "registry.ombud.io",
      repoFullName: "acme/shop",
      config: analysis.config,
    });
    expect(pipeline).toContain("registry.ombud.io/acme/shop/lambda:a1b2c3d4");
    expect(pipeline).toContain("pnpm run db:migrate");
  });
});

describe("skew protection across Cloudflare Workers and AWS Lambda", () => {
  const now = 1_700_000_000_000;
  const v1 = {
    id: "dep-1",
    shortId: "aaaa1111",
    cfWorkerScript: workerScriptForDeployment("app-acme", "aaaa1111"),
    awsLambdaVersion: "1",
    awsLambdaAlias: lambdaAliasForDeployment("aaaa1111"),
    awsLambdaUrl: "https://v1.lambda-url.us-east-2.on.aws/",
    nativeRoutes: ["/api/images/*"],
    createdAtMs: now - 3_600_000,
    skewExpiresAtMs: now + 3_600_000,
  };
  const v2 = {
    id: "dep-2",
    shortId: "bbbb2222",
    cfWorkerScript: workerScriptForDeployment("app-acme", "bbbb2222"),
    awsLambdaVersion: "2",
    awsLambdaAlias: lambdaAliasForDeployment("bbbb2222"),
    awsLambdaUrl: "https://v2.lambda-url.us-east-2.on.aws/",
    nativeRoutes: ["/api/images/*"],
    createdAtMs: now,
    skewExpiresAtMs: now + 86_400_000,
  };

  it("pins API/asset calls to historical version from cookie while advancing top-level HTML navigations", () => {
    const assetReq = new Request("https://app-acme.ombudpreviews.com/assets/chunk.js", {
      headers: {
        cookie: "__ombud_dpl=aaaa1111",
        "sec-fetch-mode": "cors",
      },
    });
    const pinned = resolveSkewTarget({
      request: assetReq,
      active: v2,
      retained: [v1, v2],
      config: DEFAULT_SKEW_PROTECTION,
      nowMs: now,
    });
    expect(pinned.pinned).toBe(true);
    expect(pinned.target.shortId).toBe("aaaa1111");
    expect(pinned.target.awsLambdaAlias).toBe("d-aaaa1111");

    const navReq = new Request("https://app-acme.ombudpreviews.com/dashboard", {
      headers: {
        cookie: "__ombud_dpl=aaaa1111",
        accept: "text/html",
        "sec-fetch-mode": "navigate",
      },
    });
    const navResolved = resolveSkewTarget({
      request: navReq,
      active: v2,
      retained: [v1, v2],
      config: DEFAULT_SKEW_PROTECTION,
      nowMs: now,
    });
    expect(navResolved.pinned).toBe(false);
    expect(navResolved.target.shortId).toBe("bbbb2222");
    expect(navResolved.stampCookie).toBe(true);

    const cookie = buildSkewCookieHeader("bbbb2222", DEFAULT_SKEW_PROTECTION);
    expect(cookie).toContain("__ombud_dpl=bbbb2222");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
  });

  it("derives stable Cloudflare script names for stateful Durable Object environments within 63 chars", () => {
    expect(
      workerScriptForStatefulEnvironment({
        projectSlug: "chat-acme",
        branchName: "main",
        isProduction: true,
      }),
    ).toBe("chat-acme");

    const preview = workerScriptForStatefulEnvironment({
      projectSlug: "chat-acme",
      branchName: "feat/realtime-rooms",
      isProduction: false,
    });
    expect(preview).toMatch(/^chat-acme--b-/);
    expect(preview.length).toBeLessThanOrEqual(63);
    expect(preview).not.toContain("--d-");

    const veryLong = workerScriptForStatefulEnvironment({
      projectSlug: "a-very-long-project-slug-for-testing",
      branchName: "feature/an-extremely-long-branch-name-that-would-overflow-cloudflare",
      isProduction: false,
    });
    expect(veryLong.length).toBeLessThanOrEqual(63);
    expect(veryLong).toMatch(/^a-very-long-project-slug-for-testing--b-/);
  });

  it("matches native routes and partitions expired versions for pruning", () => {
    expect(matchesNativeRoute("/api/images/resize", ["/api/images/*"])).toBe(true);
    expect(matchesNativeRoute("/api/images", ["/api/images/*"])).toBe(true);
    expect(matchesNativeRoute("/api/users", ["/api/images/*"])).toBe(false);

    const expired = { ...v1, id: "dep-old", skewExpiresAtMs: now - 1000 };
    const { keep, prune } = partitionSkewVersions([v2, v1, expired], "dep-2", 2, now);
    expect(keep.map((v) => v.id)).toEqual(["dep-2", "dep-1"]);
    expect(prune.map((v) => v.id)).toEqual(["dep-old"]);
  });
});

describe("preview routing, protection, and WebCrypto tokens", () => {
  it("parses production, branch, deployment, and custom hosts", () => {
    expect(parseHostingHost("shop-acme.ombudpreviews.com")).toEqual({
      kind: "production",
      projectSlug: "shop-acme",
    });
    expect(parseHostingHost("feat-login--shop-acme.ombudpreviews.com")).toEqual({
      kind: "branch",
      projectSlug: "shop-acme",
      branchSlug: "feat-login",
    });
    expect(parseHostingHost("d-a1b2c3--shop-acme.ombudpreviews.com")).toEqual({
      kind: "deployment",
      projectSlug: "shop-acme",
      shortId: "a1b2c3",
    });
    expect(parseHostingHost("app.customer.com")).toEqual({
      kind: "custom",
      hostname: "app.customer.com",
    });
  });

  it("defaults auto protection to public for public repos and repo_members for private repos", () => {
    expect(resolveEffectiveProtection("auto", "public")).toBe("public");
    expect(resolveEffectiveProtection("auto", "private")).toBe("repo_members");
    expect(resolveEffectiveProtection("password", "public")).toBe("password");
    expect(resolveEffectiveProtection("repo_members", "public")).toBe("repo_members");
  });

  it("signs and verifies preview auth tokens and PBKDF2 passwords", async () => {
    const token = await signPreviewAuthToken(
      { pid: "proj-1", mode: "repo_members", uid: "user-1", exp: 2_000_000_000 },
      "super-secret-signing-key",
    );
    const verified = await verifyPreviewAuthToken(
      token,
      "super-secret-signing-key",
      "proj-1",
      1_900_000_000,
    );
    expect(verified?.uid).toBe("user-1");
    expect(
      await verifyPreviewAuthToken(token, "super-secret-signing-key", "proj-other", 1_900_000_000),
    ).toBeNull();
    expect(
      await verifyPreviewAuthToken(token, "super-secret-signing-key", "proj-1", 2_100_000_000),
    ).toBeNull();

    const hash = await hashPreviewPassword("preview-secret-123");
    expect(await verifyPreviewPassword("preview-secret-123", hash)).toBe(true);
    expect(await verifyPreviewPassword("wrong-password", hash)).toBe(false);
  });
});

describe("ejection planner", () => {
  it("plans full ejection to user accounts while always retaining managed container registry", () => {
    const plan = buildEjectionPlan({
      projectSlug: "shop-acme",
      runtime: "hybrid",
      hasNeonDatabase: true,
      hasHyperdrive: true,
      customDomains: ["shop.acme.com"],
      limits: DEFAULT_HOSTING_LIMITS,
      selection: {
        cloudflareAccountId: "acc-cf",
        neonAccountId: "acc-neon",
        awsAccountId: "acc-aws",
      },
      accounts: [
        { id: "acc-cf", pluginId: "cloudflare", displayName: "Acme CF" },
        { id: "acc-neon", pluginId: "neon", displayName: "Acme Neon" },
        { id: "acc-aws", pluginId: "aws", displayName: "Acme AWS" },
      ],
    });

    expect(plan.resultingStatus).toBe("ejected");
    expect(plan.containerRegistryPolicy).toBe("retained_managed");
    expect(plan.containerRegistryNote).toBe(CONTAINER_REGISTRY_RETAINED_NOTE);
    expect(plan.steps.find((s) => s.provider === "registry")?.action).toBe("keep_managed");
    expect(plan.warnings.some((w) => w.includes("SQL console"))).toBe(true);
    expect(plan.terraformHcl).toContain('resource "neon_project"');
    expect(plan.terraformHcl).toContain('resource "cloudflare_hyperdrive_config"');
    expect(plan.terraformHcl).toContain('resource "cloudflare_custom_hostname"');
    expect(plan.terraformHcl).toContain('apply_on = "PublishedVersions"');
  });

  it("includes Durable Object bindings, migrations, and storage warning when ejecting Cloudflare", () => {
    const plan = buildEjectionPlan({
      projectSlug: "chat-acme",
      runtime: "worker",
      hasNeonDatabase: false,
      hasHyperdrive: false,
      durableObjects: [{ binding: "CHAT_ROOM", className: "ChatRoom", storage: "sqlite" }],
      durableObjectMigrations: [{ tag: "v1", newSqliteClasses: ["ChatRoom"] }],
      customDomains: [],
      limits: DEFAULT_HOSTING_LIMITS,
      selection: {
        cloudflareAccountId: "acc-cf",
        neonAccountId: null,
        awsAccountId: null,
      },
      accounts: [{ id: "acc-cf", pluginId: "cloudflare", displayName: "Acme CF" }],
    });

    expect(plan.steps[0]?.title).toContain("Durable Objects");
    expect(plan.warnings.some((w) => w.includes("Durable Object storage"))).toBe(true);
    expect(plan.terraformHcl).toContain('type       = "durable_object_namespace"');
    expect(plan.terraformHcl).toContain('class_name = "ChatRoom"');
    expect(plan.terraformHcl).toContain('new_sqlite_classes = ["ChatRoom"]');
  });
});
