/**
 * Schema migrations around a release: `migrate:` (expand, additive) runs as a
 * CI job against the environment's databases before anything uploads, so
 * the old release keeps working on the new schema; `contract:` (removing
 * what the old release still reads) is held while any older release is
 * pinned, and runs from the prune pass once none is.
 *
 * Each run is an ordinary CI run of the repository with one job per
 * migration, in the service's build directory, with the service's
 * variables as `${{ secrets.<NAME> }}` (masked by the runner). The values
 * reach the runner through `hostingDispatchSecrets`, which CI's dispatch
 * calls for a run whose dedupe key starts with `hosting-migrate:`, and for
 * no other (`ci/hosting-runs.ts`). The commands are each service's
 * `migrate:` and `contract:` in `app.yml`.
 */
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { ciRuns } from "../db/ci-schema.js";
import { hostingReleases } from "../db/hosting-schema.js";
import { buildProgress, pipelineValueProblem, startBuildRun } from "./build.js";
import { HOSTING_MIGRATION_RUN_PREFIX } from "../ci/hosting-runs.js";
import { GIT_SOURCE_INSTALLATION_ID, gitOwnerKey } from "../ci/source.js";
import type { DesiredService } from "./desired.js";
import { releaseScope, updateRelease } from "./scope.js";
import { hostingSource } from "./source.js";
import { engineStateOf, type EngineMigration } from "./state.js";
import type { StepContext, StepOutcome } from "./steps.js";
import { serviceEnvironment } from "./variables.js";

export const MIGRATION_POLL_MS = 15_000;

/** The dedupe key of a release's migration run, by phase. */
export const migrationDedupeKey = (releaseId: string, phase: "expand" | "contract"): string =>
  `${HOSTING_MIGRATION_RUN_PREFIX}${phase}:${releaseId}`;

const SECRET_NAME = /^[A-Z_][A-Z0-9_]{0,99}$/;

const q = (v: string) => JSON.stringify(v);

/** The pipeline running `migrations`, each with its service's variables as secrets. */
export function migrationPipeline(input: {
  phase: "expand" | "contract";
  releaseNumber: number;
  migrations: readonly {
    migration: EngineMigration;
    service: DesiredService;
    variables: readonly string[];
  }[];
}): { yaml: string; problems: string[] } {
  const problems: string[] = [];
  const lines = [
    `name: ${q(`Hosting release ${input.releaseNumber} ${input.phase} migrations`)}`,
    "on:",
    "  manual: {}",
    "jobs:",
  ];
  input.migrations.forEach(({ migration, service, variables }, index) => {
    for (const value of [migration.command, service.build.path]) {
      const problem = pipelineValueProblem(value);
      if (problem) problems.push(`${service.name}: the migration ${problem}`);
    }
    lines.push(`  migrate-${index}:`);
    lines.push(`    name: ${q(`${input.phase} ${service.name}`)}`);
    lines.push("    platform: linux");
    lines.push("    timeout: 30m");
    lines.push("    env:");
    lines.push(`      IW_PATH: ${q(service.build.path || ".")}`);
    lines.push(`      IW_COMMAND: ${q(migration.command)}`);
    for (const name of variables) {
      if (SECRET_NAME.test(name)) lines.push(`      ${name}: "\${{ secrets.${name} }}"`);
    }
    lines.push("    run: |");
    lines.push('      cd "$IW_PATH"');
    lines.push(
      "      if [ -f pnpm-lock.yaml ]; then corepack enable >/dev/null 2>&1 || npm install -g pnpm; pnpm install --frozen-lockfile",
    );
    lines.push(
      "      elif [ -f yarn.lock ]; then corepack enable >/dev/null 2>&1 || true; yarn install --frozen-lockfile",
    );
    lines.push("      elif [ -f package-lock.json ]; then npm ci");
    lines.push("      elif [ -f requirements.txt ]; then pip install -r requirements.txt");
    lines.push("      fi");
    lines.push('      bash -c "$IW_COMMAND"');
  });
  return { yaml: `${lines.join("\n")}\n`, problems };
}

/**
 * Start (once) or follow a release's migration run of one phase. Returns
 * the outcome a step would: done when it passed or there is nothing to run.
 */
export async function runMigrations(
  release: typeof hostingReleases.$inferSelect,
  phase: "expand" | "contract",
  migrations: readonly EngineMigration[],
): Promise<StepOutcome> {
  const engine = engineStateOf(release.planInput);
  if (!engine) return { kind: "fail", message: "The release has no build record." };
  if (migrations.length === 0) return { kind: "skipped", message: "No migrations" };
  const scope = await releaseScope(release);
  if (!scope) return { kind: "fail", message: "The project or environment is gone." };
  const source = await hostingSource(scope.project.repository);
  if (!source || !release.commitSha)
    return { kind: "fail", message: "The release has no commit to migrate from." };

  const dedupeKey = migrationDedupeKey(release.id, phase);
  const [known] = await db.select().from(ciRuns).where(eq(ciRuns.dedupeKey, dedupeKey)).limit(1);
  if (!known) {
    const jobs = migrations.flatMap((migration) => {
      const service = engine.desired.services.find((s) => s.id === migration.serviceId);
      if (!service) return [];
      const variables = release.variables
        .filter((v) => v.serviceId === service.id || v.serviceId === null)
        .map((v) => v.name);
      return [{ migration, service, variables: [...new Set(variables)] }];
    });
    const pipeline = migrationPipeline({ phase, releaseNumber: release.number, migrations: jobs });
    if (pipeline.problems.length > 0)
      return { kind: "fail", message: pipeline.problems.join("; ") };
    const branch = release.branch ?? scope.environment.branch ?? scope.project.productionBranch;
    const runId = await startBuildRun({
      id: crypto.randomUUID(),
      organizationId: release.organizationId,
      installationId: GIT_SOURCE_INSTALLATION_ID,
      gitRepositoryId: source.gitRepositoryId,
      repoFullName: source.repoFullName,
      ownerKey: gitOwnerKey(source.namespaceSlug),
      repoKey: source.name.toLowerCase(),
      event: "manual",
      pipelineText: pipeline.yaml,
      startedByUserId: release.createdByUserId,
      branch,
      headRef: branch,
      defaultBranch: source.defaultBranch,
      sha: release.commitSha,
      baseSha: null,
      fromFork: false,
      noTaskCache: true,
      status: "queued",
      dedupeKey,
    });
    if (phase === "expand") {
      await updateRelease(release.id, {
        planInput: { ...(release.planInput as object), engine: { ...engine, expandRunId: runId } },
      });
    }
    return { kind: "wait", afterMs: MIGRATION_POLL_MS, message: `Running ${phase} migrations` };
  }
  const progress = await buildProgress(known.id, []);
  if (progress.kind === "running")
    return { kind: "wait", afterMs: MIGRATION_POLL_MS, message: `Running ${phase} migrations` };
  if (progress.kind === "failed")
    return { kind: "fail", message: `The ${phase} migrations failed. ${progress.message}` };
  return { kind: "done", message: `${phase === "expand" ? "Expand" : "Contract"} migrations ran` };
}

/** The expand step: the migrations the plan lists as new for this release. */
export async function expandStep({ release }: StepContext): Promise<StepOutcome> {
  const engine = engineStateOf(release.planInput);
  if (!engine) return { kind: "fail", message: "The release has no build record." };
  const planned = new Set(
    (release.plan?.migrations ?? []).filter((m) => m.phase === "expand").map((m) => m.name),
  );
  const migrations = engine.migrations.filter((m) => m.phase === "expand" && planned.has(m.name));
  return runMigrations(release, "expand", migrations);
}

/**
 * The secrets a hosting migration run needs, for CI's dispatch to send with
 * it (`secrets` on `POST /v1/runs`, as Terraform runs send theirs). Null for
 * a run that is not a hosting migration.
 */
export async function hostingDispatchSecrets(run: {
  dedupeKey: string;
}): Promise<Record<string, string> | null> {
  const m = /^hosting-migrate:(expand|contract):(.+)$/.exec(run.dedupeKey);
  if (!m) return null;
  const [release] = await db
    .select()
    .from(hostingReleases)
    .where(eq(hostingReleases.id, m[2]!))
    .limit(1);
  if (!release) return {};
  const engine = engineStateOf(release.planInput);
  const scope = await releaseScope(release);
  if (!engine || !scope) return {};
  const secrets: Record<string, string> = {};
  for (const migration of engine.migrations.filter((x) => x.phase === m[1])) {
    const env = await serviceEnvironment(release, scope.environment, migration.serviceId);
    for (const [name, value] of Object.entries(env))
      if (SECRET_NAME.test(name)) secrets[name] = value;
  }
  return secrets;
}
