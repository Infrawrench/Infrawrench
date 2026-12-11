/**
 * Static and AI-assisted repository analyzer that inspects a Git tree and maps
 * it into `.infrawrench/deploy.yml`.
 *
 * Static analysis runs deterministically with zero external calls so one-click
 * deploy always works even without an AI key; when AI is configured, the worker
 * passes `buildDeployAnalysisPrompt` to Claude and parses the refined config
 * with `parseAiDeployResponse`.
 */
import {
  DEFAULT_AUTO_DEPLOY_CONFIG,
  DEFAULT_PREVIEWS_CONFIG,
  DEFAULT_SKEW_PROTECTION,
  parseDeployConfig,
  serializeDeployConfig,
  type DeployConfig,
  type DeployDurableObjectBinding,
  type DeployDurableObjectMigration,
} from "./config";
import {
  parseWranglerConfigText,
  wranglerDurableObjectsToDeployBindings,
  type ParsedWranglerConfig,
} from "./wrangler";

/** Known native Node.js modules that cannot run inside Cloudflare Workers and trigger AWS Lambda SnapStart fallback. */
export const NATIVE_NODE_MODULES = new Set([
  "sharp",
  "better-sqlite3",
  "sqlite3",
  "bcrypt",
  "argon2",
  "canvas",
  "@napi-rs/canvas",
  "@napi-rs/image",
  "pg-native",
  "libpq",
  "puppeteer",
  "playwright",
  "playwright-core",
  "ffmpeg-static",
  "fluent-ffmpeg",
  "node-gyp",
  "cpu-features",
  "node-pty",
  "ssh2",
  "sodium-native",
  "keytar",
  "leveldown",
  "rocksdb",
  "re2",
  "deasync",
  "isolated-vm",
  "onnxruntime-node",
  "@tensorflow/tfjs-node",
  "hnswlib-node",
  "tree-sitter",
]);

export interface RepoSnapshot {
  /** Relative paths of files in the repository tree (capped for large repos). */
  readonly files: readonly string[];
  /** Optional contents of key manifest files keyed by relative path. */
  readonly contents: Readonly<Record<string, string>>;
}

export interface RepoAnalysis {
  readonly framework: string;
  readonly packageManager: "pnpm" | "yarn" | "bun" | "npm" | "none";
  readonly runtime: "static" | "worker" | "hybrid";
  readonly nativeModules: readonly string[];
  readonly durableObjects: readonly string[];
  readonly databaseDetected: boolean;
  readonly ormDetected: string | null;
  readonly migrationCommand: string | null;
  readonly migrationDirectory: string | null;
  readonly hasDockerfile: boolean;
  readonly confidence: "high" | "medium" | "low";
  readonly notes: readonly string[];
  readonly config: DeployConfig;
  readonly yaml: string;
}

interface PackageJsonShape {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  engines?: { node?: string };
  main?: string;
}

function parsePackageJson(raw: string | undefined): PackageJsonShape | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as PackageJsonShape) : null;
  } catch {
    return null;
  }
}

function detectPackageManager(files: ReadonlySet<string>): RepoAnalysis["packageManager"] {
  if (files.has("pnpm-lock.yaml")) return "pnpm";
  if (files.has("yarn.lock")) return "yarn";
  if (files.has("bun.lockb") || files.has("bun.lock")) return "bun";
  if (files.has("package-lock.json") || files.has("package.json")) return "npm";
  return "none";
}

function runCmd(pm: RepoAnalysis["packageManager"], script: string): string {
  switch (pm) {
    case "pnpm":
      return `pnpm run ${script}`;
    case "yarn":
      return `yarn ${script}`;
    case "bun":
      return `bun run ${script}`;
    case "npm":
      return `npm run ${script}`;
    case "none":
      return "";
  }
}

function installCmd(pm: RepoAnalysis["packageManager"]): string | undefined {
  switch (pm) {
    case "pnpm":
      return "pnpm install --frozen-lockfile";
    case "yarn":
      return "yarn install --frozen-lockfile";
    case "bun":
      return "bun install --frozen-lockfile";
    case "npm":
      return "npm ci";
    case "none":
      return undefined;
  }
}

/** Deterministically analyze a repository snapshot into a ready-to-deploy `.infrawrench/deploy.yml`. */
export function analyzeRepository(snapshot: RepoSnapshot): RepoAnalysis {
  const fileSet = new Set(snapshot.files.map((f) => f.replace(/^\/+/, "")));
  const pkg = parsePackageJson(snapshot.contents["package.json"]);
  const pm = detectPackageManager(fileSet);
  const allDeps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const runtimeDeps = pkg?.dependencies ?? {};
  const scripts = pkg?.scripts ?? {};
  const notes: string[] = [];

  // Detect native modules in production dependencies (or Dockerfile native builds)
  const nativeModules: string[] = [];
  for (const dep of Object.keys(runtimeDeps)) {
    if (NATIVE_NODE_MODULES.has(dep) || dep.startsWith("@napi-rs/")) {
      nativeModules.push(dep);
    }
  }
  const hasDockerfile = fileSet.has("Dockerfile") || fileSet.has("dockerfile");

  // Detect framework & build output
  let framework = "static";
  let output = "dist";
  let buildCommand = scripts["build"] ? runCmd(pm, "build") : "";
  let workerEntry: string | undefined;
  let lambdaEntry: string | undefined;
  let runtime: "static" | "worker" | "hybrid" = "static";
  let confidence: "high" | "medium" | "low" = "high";

  const hasWrangler =
    fileSet.has("wrangler.jsonc") || fileSet.has("wrangler.json") || fileSet.has("wrangler.toml");

  // Parse root wrangler config when present so Durable Objects, migrations, entry, and compat settings carry over
  let parsedWrangler: ParsedWranglerConfig | null = null;
  for (const name of ["wrangler.jsonc", "wrangler.json", "wrangler.toml"] as const) {
    const raw = snapshot.contents[name];
    if (raw) {
      parsedWrangler = parseWranglerConfigText(name, raw);
      if (parsedWrangler) break;
    }
  }
  const detectedDurableObjects: DeployDurableObjectBinding[] = parsedWrangler
    ? wranglerDurableObjectsToDeployBindings(parsedWrangler)
    : [];
  const detectedDoMigrations: DeployDurableObjectMigration[] = parsedWrangler
    ? [...parsedWrangler.migrations]
    : [];
  const durableObjectSummary = detectedDurableObjects.map((b) => `${b.binding} (${b.className})`);

  if (allDeps["next"]) {
    framework = "nextjs";
    output = ".open-next/assets";
    workerEntry = ".open-next/worker.js";
    buildCommand = scripts["build"]
      ? `${runCmd(pm, "build")} && npx @opennextjs/cloudflare build`
      : "npx @opennextjs/cloudflare build";
    runtime = nativeModules.length > 0 ? "hybrid" : "worker";
  } else if (allDeps["astro"]) {
    framework = "astro";
    output = "dist";
    const isSsr = Boolean(allDeps["@astrojs/cloudflare"]) || Boolean(allDeps["@astrojs/node"]);
    workerEntry = isSsr ? "dist/_worker.js/index.js" : undefined;
    runtime = nativeModules.length > 0 ? "hybrid" : isSsr ? "worker" : "static";
  } else if (allDeps["@sveltejs/kit"]) {
    framework = "sveltekit";
    output = ".svelte-kit/cloudflare";
    workerEntry = ".svelte-kit/cloudflare/_worker.js";
    runtime = nativeModules.length > 0 ? "hybrid" : "worker";
  } else if (allDeps["@remix-run/react"] || allDeps["react-router"]) {
    framework = "react-router";
    output = "build/client";
    workerEntry = "build/server/index.js";
    runtime = nativeModules.length > 0 ? "hybrid" : "worker";
  } else if (allDeps["nuxt"]) {
    framework = "nuxt";
    output = ".output/public";
    workerEntry = ".output/server/index.mjs";
    runtime = nativeModules.length > 0 ? "hybrid" : "worker";
  } else if (allDeps["hono"] || allDeps["itty-router"] || hasWrangler) {
    framework = allDeps["hono"] ? "hono" : "cloudflare-worker";
    output = "dist";
    workerEntry = pkg?.main ?? (fileSet.has("src/index.ts") ? "src/index.ts" : "dist/index.js");
    runtime = nativeModules.length > 0 ? "hybrid" : "worker";
  } else if (
    allDeps["express"] ||
    allDeps["fastify"] ||
    allDeps["koa"] ||
    allDeps["@nestjs/core"]
  ) {
    framework = allDeps["fastify"] ? "fastify" : allDeps["@nestjs/core"] ? "nestjs" : "express";
    output = fileSet.has("public") ? "public" : "dist";
    lambdaEntry = pkg?.main ?? "dist/index.js";
    workerEntry = "dist/edge-router.js";
    runtime = "hybrid";
    notes.push(
      `Detected Node server framework (${framework}): routing static assets through Cloudflare Workers with AWS Lambda SnapStart fallback for dynamic API routes.`,
    );
  } else if (allDeps["vite"]) {
    framework = "vite";
    output = "dist";
    runtime = nativeModules.length > 0 ? "hybrid" : "static";
  } else if (fileSet.has("requirements.txt") || fileSet.has("pyproject.toml")) {
    framework = "python";
    output = "static";
    buildCommand = "pip install -r requirements.txt";
    runtime = "hybrid";
    notes.push(
      "Detected Python project: routing static assets via Cloudflare Workers and executing Python routes on AWS Lambda SnapStart.",
    );
  } else if (fileSet.has("index.html") || fileSet.has("public/index.html")) {
    framework = "static";
    output = fileSet.has("public/index.html") ? "public" : ".";
    runtime = "static";
  } else {
    framework = "custom";
    output = "dist";
    runtime = hasDockerfile ? "hybrid" : "static";
    confidence = "low";
    notes.push("Could not identify a standard framework; generated baseline configuration.");
  }

  if (nativeModules.length > 0) {
    runtime = "hybrid";
    notes.push(
      `Detected native Node.js modules (${nativeModules.join(", ")}): enabling AWS Lambda SnapStart fallback alongside the Cloudflare Worker edge layer.`,
    );
  }

  if (detectedDurableObjects.length > 0) {
    if (runtime === "static") runtime = "worker";
    if (!workerEntry && parsedWrangler?.main) {
      workerEntry = parsedWrangler.main;
    }
    notes.push(
      `Detected Cloudflare Durable Objects (${detectedDurableObjects.map((b) => `${b.binding} -> ${b.className}`).join(", ")}): configuring stateful Worker bindings, migrations, and stable per-environment script names.`,
    );
  }

  // Detect database, ORM, and migrations
  let ormDetected: string | null = null;
  let migrationCommand: string | null = null;
  let migrationDirectory: string | null = null;
  let databaseDetected = false;

  const hasDrizzle =
    Boolean(allDeps["drizzle-orm"] || allDeps["drizzle-kit"]) ||
    snapshot.files.some((f) => /drizzle\.config\.(ts|js|mjs)$/.test(f));
  const hasPrisma =
    Boolean(allDeps["prisma"] || allDeps["@prisma/client"]) || fileSet.has("prisma/schema.prisma");
  const hasKnex =
    Boolean(allDeps["knex"]) || snapshot.files.some((f) => /knexfile\.(ts|js)$/.test(f));
  const hasTypeOrm = Boolean(allDeps["typeorm"]);
  const hasPg = Boolean(
    allDeps["pg"] ||
    allDeps["postgres"] ||
    allDeps["@neondatabase/serverless"] ||
    allDeps["kysely"],
  );
  const hasAlembic = fileSet.has("alembic.ini");
  const hasSqlMigrationsDir = snapshot.files.some((f) => /^(db\/)?migrations\/.+\.sql$/i.test(f));

  if (hasDrizzle) {
    databaseDetected = true;
    ormDetected = "drizzle";
    migrationCommand = scripts["db:migrate"]
      ? runCmd(pm, "db:migrate")
      : scripts["migrate"]
        ? runCmd(pm, "migrate")
        : "npx drizzle-kit migrate";
    migrationDirectory = snapshot.files.some((f) => f.startsWith("drizzle/"))
      ? "drizzle"
      : "migrations";
  } else if (hasPrisma) {
    databaseDetected = true;
    ormDetected = "prisma";
    migrationCommand = scripts["db:migrate"]
      ? runCmd(pm, "db:migrate")
      : "npx prisma migrate deploy";
    migrationDirectory = "prisma/migrations";
  } else if (hasKnex) {
    databaseDetected = true;
    ormDetected = "knex";
    migrationCommand = scripts["migrate"] ? runCmd(pm, "migrate") : "npx knex migrate:latest";
    migrationDirectory = "migrations";
  } else if (hasTypeOrm) {
    databaseDetected = true;
    ormDetected = "typeorm";
    migrationCommand = scripts["migration:run"]
      ? runCmd(pm, "migration:run")
      : "npx typeorm migration:run";
  } else if (hasAlembic) {
    databaseDetected = true;
    ormDetected = "alembic";
    migrationCommand = "alembic upgrade head";
    migrationDirectory = "alembic/versions";
  } else if (hasPg || hasSqlMigrationsDir) {
    databaseDetected = true;
    ormDetected = allDeps["kysely"] ? "kysely" : "postgres";
    if (scripts["db:migrate"]) migrationCommand = runCmd(pm, "db:migrate");
    else if (scripts["migrate"]) migrationCommand = runCmd(pm, "migrate");
    if (hasSqlMigrationsDir) {
      migrationDirectory = snapshot.files.some((f) => f.startsWith("db/migrations/"))
        ? "db/migrations"
        : "migrations";
    }
  }

  if (databaseDetected) {
    notes.push(
      `Detected PostgreSQL${ormDetected ? ` (${ormDetected})` : ""}: provisioning managed Neon database with Cloudflare Hyperdrive connection pooling and per-branch preview databases.`,
    );
  }

  const compatDate =
    parsedWrangler?.compatibilityDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(parsedWrangler.compatibilityDate) &&
    parsedWrangler.compatibilityDate > "2026-11-20"
      ? parsedWrangler.compatibilityDate
      : "2026-11-20";
  const compatFlags = [
    ...new Set(["nodejs_compat", ...(parsedWrangler?.compatibilityFlags ?? [])]),
  ];

  const install = installCmd(pm);
  const config: DeployConfig = {
    version: 1,
    framework,
    runtime,
    build: {
      ...(install ? { install } : {}),
      command: buildCommand,
      output,
      ...(workerEntry ? { workerEntry } : {}),
      ...(lambdaEntry ? { lambdaEntry } : {}),
      ...(hasDockerfile ? { dockerfile: "Dockerfile" } : {}),
      nodeVersion: "22",
    },
    ...(runtime !== "static"
      ? {
          edge: {
            compatibilityDate: compatDate,
            compatibilityFlags: compatFlags,
            assetsDir: output,
            ...(detectedDurableObjects.length > 0
              ? { durableObjects: detectedDurableObjects }
              : {}),
            ...(detectedDoMigrations.length > 0 ? { migrations: detectedDoMigrations } : {}),
          },
        }
      : {}),
    ...(runtime === "hybrid"
      ? {
          lambda: {
            enabled: true,
            runtime: framework === "python" ? "python3.12" : "container",
            snapStart: true,
            memoryMb: 1024,
            timeoutSeconds: 30,
            nativeRoutes: ["/api/*"],
            ...(nativeModules.length > 0 ? { nativeModules } : {}),
          },
        }
      : {}),
    ...(databaseDetected
      ? {
          database: {
            provider: "neon",
            pgVersion: 17,
            hyperdrive: {
              enabled: true,
              binding: "HYPERDRIVE",
              caching: true,
            },
            ...(migrationCommand || migrationDirectory
              ? {
                  migrations: {
                    ...(migrationCommand ? { command: migrationCommand } : {}),
                    ...(migrationDirectory ? { directory: migrationDirectory } : {}),
                    lockTimeoutSeconds: 60,
                    runOnPreview: true,
                  },
                }
              : {}),
          },
        }
      : {}),
    skewProtection: DEFAULT_SKEW_PROTECTION,
    previews: {
      ...DEFAULT_PREVIEWS_CONFIG,
      branchDatabase: databaseDetected,
    },
    autoDeploy: DEFAULT_AUTO_DEPLOY_CONFIG,
  };

  return {
    framework,
    packageManager: pm,
    runtime,
    nativeModules,
    durableObjects: durableObjectSummary,
    databaseDetected,
    ormDetected,
    migrationCommand,
    migrationDirectory,
    hasDockerfile,
    confidence,
    notes,
    config,
    yaml: serializeDeployConfig(config),
  };
}

/**
 * Build the system + user prompts sent to Claude when one-click hosting asks AI
 * to map a repository cleanly into `.infrawrench/deploy.yml`.
 */
export function buildDeployAnalysisPrompt(
  snapshot: RepoSnapshot,
  baseline: RepoAnalysis,
): { readonly system: string; readonly user: string } {
  const system = [
    "You are Infrawrench's hosting configuration planner.",
    "Given a Git repository's file tree, manifest files, and a static baseline analysis, output ONLY a valid `.infrawrench/deploy.yml` YAML document inside a ```yaml fenced block.",
    "Architecture rules:",
    "- Deploy static sites and edge SSR/API code to Cloudflare Workers (runtime: static | worker).",
    "- When Cloudflare Durable Objects are declared in wrangler.jsonc/json/toml or exported as DurableObject classes, set runtime: worker (or hybrid if native Node modules are present) and preserve them under edge.durableObjects (with binding, className, storage: sqlite|kv, optional scriptName) and edge.migrations (with tag, newSqliteClasses/newClasses/renamedClasses/deletedClasses/transferredClasses).",
    "- When native Node modules (e.g. sharp, better-sqlite3, bcrypt, canvas, playwright) or Express/Fastify/Python server routes are present, set runtime: hybrid with lambda.enabled: true, lambda.snapStart: true, and accurate lambda.nativeRoutes so the Cloudflare Worker handles edge/assets and falls back to AWS Lambda SnapStart for native routes.",
    "- When a Postgres database or ORM (Drizzle, Prisma, Knex, TypeORM, Kysely, Alembic, SQL migrations) is present, configure database.provider: neon with database.hyperdrive.enabled: true and database.migrations.command so migrations run before traffic cutover.",
    "- Keep skewProtection.enabled: true so Cloudflare Workers and AWS Lambda keep pinned versions active for in-flight clients.",
    "- Keep previews.enabled: true and autoDeploy.production/previews: true.",
    "- Never invent secrets or credentials; only reference secret names.",
  ].join("\n");

  const fileList = snapshot.files.slice(0, 200).join("\n");
  const manifests = Object.entries(snapshot.contents)
    .slice(0, 12)
    .map(([path, text]) => `### ${path}\n\`\`\`\n${text.slice(0, 4000)}\n\`\`\``)
    .join("\n\n");

  const user = [
    "Analyze this repository and produce the best `.infrawrench/deploy.yml`:",
    "",
    "## Files",
    fileList || "(empty repository)",
    "",
    "## Key files",
    manifests || "(none)",
    "",
    "## Static baseline candidate",
    "```yaml",
    baseline.yaml.trim(),
    "```",
  ].join("\n");

  return { system, user };
}

/**
 * Extract and validate `.infrawrench/deploy.yml` from an AI model response.
 * Throws `DeployConfigError` if the model produced invalid YAML or schema violations.
 */
export function parseAiDeployResponse(text: string): {
  readonly config: DeployConfig;
  readonly yaml: string;
} {
  const fenced = text.match(/```(?:ya?ml)?\s*\n([\s\S]*?)```/i);
  const rawYaml = (fenced ? fenced[1]! : text).trim();
  const config = parseDeployConfig(rawYaml);
  return { config, yaml: serializeDeployConfig(config) };
}
