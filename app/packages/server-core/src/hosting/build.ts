/**
 * The build step: one Infrawrench CI run per release, one job per service,
 * generated here and sent with the run (`ci_runs.pipeline_text`, the way
 * Terraform runs are). Each job runs in a Linux machine (`platform: linux`,
 * which has Docker), detects what the service is and keeps one artifact as a
 * `downloads:` file:
 *
 * - a Wrangler config (`wrangler.toml`, `.json`, `.jsonc`): `worker-bundle`,
 *   a `.tar.gz` of `wrangler deploy --dry-run --outdir` plus `iw-worker.json`
 *   (main module, compatibility date and flags, and whether the assets are a
 *   single-page app: `assets.not_found_handling`) and the assets directory;
 * - `shape: static`, or a build that leaves a static output directory and
 *   no server: `static-assets`, a `.tar.gz` of the output;
 * - a Dockerfile: `container-image`, `docker save` of the built image;
 * - otherwise a Node or Python app: a `zip` of the built directory when every
 *   placement in a connected account takes only zips (Lambda), else an
 *   image from a generated Dockerfile.
 *
 * The artifact's name says its kind (`.iw-out/<service>.<kind>.<ext>`), so
 * nothing reads a text file the runner may mask. Records keep the runner's
 * download key and digest; a link is signed only when something fetches it
 * (`signedArtifactUrl`, 15 minutes).
 *
 * The run is an ordinary CI run of the repository (it shows on the CI page
 * and is billed as CI), with the task cache off, so every release builds.
 */
import { eq } from "drizzle-orm";
import type { HostingArtifactKind } from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { ciRuns } from "../db/ci-schema.js";
import type { HostingReleaseArtifact } from "../db/hosting-schema.js";
import { downloadLink, type ProxyDownload } from "../ci/downloads.js";
import { HOSTING_BUILD_RUN_PREFIX } from "../ci/hosting-runs.js";
import { proxyJson, type ProxyRun } from "../ci/proxy.js";
import { GIT_SOURCE_INSTALLATION_ID, gitOwnerKey } from "../ci/source.js";
import type { DesiredService } from "./desired.js";
import type { HostingSource } from "./source.js";

/** Where each job leaves its artifact, relative to the clone. */
export const BUILD_OUT_DIR = ".iw-out";

const EXTENSIONS: Record<HostingArtifactKind, string> = {
  "worker-bundle": "tar.gz",
  "static-assets": "tar.gz",
  "container-image": "tar",
  zip: "zip",
};

/** The artifact's path for one service and kind. */
export const artifactPath = (service: string, kind: HostingArtifactKind): string =>
  `${BUILD_OUT_DIR}/${service}.${kind}.${EXTENSIONS[kind]}`;

/** The service and kind an artifact path names, or null. */
export function parseArtifactPath(
  path: string,
): { service: string; kind: HostingArtifactKind } | null {
  const m =
    /^(?:\.\/)?\.iw-out\/([a-z0-9-]+)\.(worker-bundle|static-assets|container-image|zip)\.(?:tar\.gz|tar|zip)$/.exec(
      path,
    );
  if (!m) return null;
  const kind = m[2] as HostingArtifactKind;
  if (!path.endsWith(`.${EXTENSIONS[kind]}`)) return null;
  return { service: m[1]!, kind };
}

/** What a job needs to know beyond the service: what its placements accept. */
export interface BuildJobInput {
  service: DesiredService;
  /** True when every placement in a connected account takes `zip` and none takes images. */
  preferZip: boolean;
}

/**
 * Why a value cannot go into a generated pipeline: the runner reads
 * `${{ ... }}` in job fields, and a control character has no place in one.
 */
export function pipelineValueProblem(value: string): string | null {
  if (value.includes("${{")) return "contains ${{, which the runner would read as an expression";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) return "contains a control character";
  return null;
}

/** A YAML scalar for any string: JSON's quoting is valid YAML. */
const q = (value: string): string => JSON.stringify(value);

/**
 * The script every job runs. Fixed text: the service's settings reach it as
 * environment variables (`IW_*`), never spliced into the script.
 */
export const BUILD_SCRIPT = String.raw`set -euo pipefail
ROOT="$PWD"
OUT="$ROOT/.iw-out"
WORK="$ROOT/.iw-work"
mkdir -p "$OUT" "$WORK"
cd "$IW_PATH"

install_deps() {
  if [ -f pnpm-lock.yaml ]; then corepack enable >/dev/null 2>&1 || npm install -g pnpm; pnpm install --frozen-lockfile
  elif [ -f yarn.lock ]; then corepack enable >/dev/null 2>&1 || true; yarn install --frozen-lockfile
  elif [ -f bun.lock ] || [ -f bun.lockb ]; then npm install -g bun && bun install --frozen-lockfile
  elif [ -f package-lock.json ]; then npm ci
  elif [ -f package.json ]; then npm install
  fi
}
has_build_script() {
  [ -f package.json ] && node -e 'const p=require("./package.json");process.exit(p.scripts&&p.scripts.build?0:1)'
}
run_build() {
  if [ -n "$IW_COMMAND" ]; then bash -c "$IW_COMMAND"
  elif has_build_script; then npm run build
  fi
}
static_dir() {
  if [ -n "$IW_OUTPUT_DIR" ]; then echo "$IW_OUTPUT_DIR"; return; fi
  for d in dist build out public .output/public _site; do
    if [ -f "$d/index.html" ]; then echo "$d"; return; fi
  done
}
save_image() {
  docker build -f "$1" -t "iw-build-$IW_SERVICE" .
  docker save "iw-build-$IW_SERVICE" -o "$OUT/$IW_SERVICE.container-image.tar"
}

dockerfile="$IW_DOCKERFILE"
if [ -z "$dockerfile" ] && [ -f Dockerfile ]; then dockerfile=Dockerfile; fi

if [ "$IW_SHAPE" != "static" ] && { [ -f wrangler.toml ] || [ -f wrangler.json ] || [ -f wrangler.jsonc ]; }; then
  install_deps
  if [ -n "$IW_COMMAND" ]; then bash -c "$IW_COMMAND"; fi
  mkdir -p "$WORK/w/worker"
  npx --yes wrangler@4 deploy --dry-run --outdir "$WORK/w/worker"
  node - "$WORK/w" <<'NODE'
const fs = require("fs"), path = require("path");
const out = process.argv[2];
const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
let cfg = {};
const json = read("wrangler.jsonc") ?? read("wrangler.json");
if (json !== null) {
  cfg = JSON.parse(json.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s ?? "").replace(/,(\s*[}\]])/g, "$1"));
} else {
  const toml = read("wrangler.toml") ?? "";
  const top = toml.split(/^\[/m)[0];
  const str = (k) => { const m = new RegExp("^" + k + "\\s*=\\s*\"([^\"]*)\"", "m").exec(top); return m ? m[1] : undefined; };
  const flags = /^compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(top);
  const assets = /^\[assets\][^\[]*?directory\s*=\s*"([^"]*)"/m.exec(toml);
  const notFound = /^\[assets\][^\[]*?not_found_handling\s*=\s*"([^"]*)"/m.exec(toml);
  cfg = { main: str("main"), compatibility_date: str("compatibility_date"),
    compatibility_flags: flags ? flags[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean) : [],
    assets: assets ? { directory: assets[1], not_found_handling: notFound ? notFound[1] : undefined } : undefined };
}
const files = fs.readdirSync(path.join(out, "worker"), { recursive: true }).map(String)
  .filter((f) => fs.statSync(path.join(out, "worker", f)).isFile());
const base = cfg.main ? path.basename(cfg.main).replace(/\.[cm]?[jt]sx?$/, "") : "index";
const main = files.find((f) => f === base + ".js" || f === base + ".mjs") ?? files.find((f) => /\.m?js$/.test(f));
if (!main) { console.error("wrangler produced no JavaScript module"); process.exit(1); }
fs.writeFileSync(path.join(out, "iw-worker.json"), JSON.stringify({
  main_module: main,
  compatibility_date: cfg.compatibility_date ?? new Date().toISOString().slice(0, 10),
  compatibility_flags: cfg.compatibility_flags ?? [],
  assets_spa: Boolean(cfg.assets && cfg.assets.not_found_handling === "single-page-application"),
}));
if (cfg.assets && cfg.assets.directory) fs.cpSync(cfg.assets.directory, path.join(out, "assets"), { recursive: true });
NODE
  tar -czf "$OUT/$IW_SERVICE.worker-bundle.tar.gz" -C "$WORK/w" .
elif [ "$IW_SHAPE" != "static" ] && [ -n "$dockerfile" ] && [ -f "$dockerfile" ]; then
  save_image "$dockerfile"
else
  install_deps
  run_build
  dir="$(static_dir)"
  if [ "$IW_SHAPE" = "static" ] || { [ -n "$dir" ] && [ -z "$IW_START" ] && ! [ -f requirements.txt ] && ! [ -f pyproject.toml ] && ! node -e 'const p=require("./package.json");process.exit(p.scripts&&p.scripts.start?0:1)' 2>/dev/null; }; then
    if [ -z "$dir" ] || ! [ -d "$dir" ]; then echo "No static output directory found; set outputDir." >&2; exit 1; fi
    tar -czf "$OUT/$IW_SERVICE.static-assets.tar.gz" -C "$dir" .
  elif [ "$IW_PREFER_ZIP" = "1" ]; then
    zip -qr "$OUT/$IW_SERVICE.zip.zip" . -x '.git/*' '.iw-out/*' '.iw-work/*'
  else
    if [ -f package.json ]; then
      start="$IW_START"; [ -n "$start" ] || start="npm start"
      printf 'FROM node:24-slim\nWORKDIR /app\nCOPY . .\nENV NODE_ENV=production PORT=%s\nCMD ["sh", "-c", %s]\n' "$IW_PORT" "$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$start")" > "$WORK/Dockerfile.generated"
    elif [ -f requirements.txt ] || [ -f pyproject.toml ]; then
      if [ -z "$IW_START" ]; then echo "A Python service needs a start command (start:)." >&2; exit 1; fi
      printf 'FROM python:3.13-slim\nWORKDIR /app\nCOPY . .\nRUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; else pip install --no-cache-dir .; fi\nENV PORT=%s\nCMD ["sh", "-c", %s]\n' "$IW_PORT" "$(printf '%s' "$IW_START" | python3 -c 'import json,sys;sys.stdout.write(json.dumps(sys.stdin.read()))')" > "$WORK/Dockerfile.generated"
    else
      echo "Nothing to build: no Wrangler config, Dockerfile, package.json or Python project in $IW_PATH." >&2
      exit 1
    fi
    save_image "$WORK/Dockerfile.generated"
  fi
fi
`;

/** The pipeline for one release's build: a job per service. */
export function hostingBuildPipeline(input: {
  releaseId: string;
  releaseNumber: number;
  jobs: readonly BuildJobInput[];
}): { yaml: string; problems: string[] } {
  const problems: string[] = [];
  const lines = [
    `name: ${q(`Hosting release ${input.releaseNumber}`)}`,
    "on:",
    "  manual: {}",
    "jobs:",
  ];
  for (const { service, preferZip } of input.jobs) {
    const env: Record<string, string> = {
      IW_SERVICE: service.name,
      IW_PATH: service.build.path || ".",
      IW_SHAPE: service.shape,
      IW_COMMAND: service.build.command ?? "",
      IW_OUTPUT_DIR: service.build.outputDir ?? "",
      IW_DOCKERFILE: service.build.dockerfile ?? "",
      IW_START: service.build.start ?? "",
      IW_PORT: String(service.port ?? 8080),
      IW_PREFER_ZIP: preferZip ? "1" : "0",
    };
    for (const [key, value] of Object.entries(env)) {
      const problem = pipelineValueProblem(value);
      if (problem) problems.push(`${service.name}: ${key.slice(3).toLowerCase()} ${problem}`);
    }
    if (env["IW_PATH"]!.split("/").includes("..")) {
      problems.push(`${service.name}: the build path leaves the repository`);
    }
    // Quoted: a service may be called `null`, `true` or `1e3`, which YAML
    // would read as something other than a job id.
    lines.push(`  ${q(service.name)}:`);
    lines.push(`    name: ${q(`build ${service.name}`)}`);
    lines.push("    platform: linux");
    lines.push("    timeout: 30m");
    lines.push("    env:");
    for (const [key, value] of Object.entries(env)) lines.push(`      ${key}: ${q(value)}`);
    lines.push("    run: |");
    for (const line of BUILD_SCRIPT.split("\n")) lines.push(line ? `      ${line}` : "");
    lines.push("    downloads:");
    lines.push(`      paths: [${q(`${BUILD_OUT_DIR}/`)}]`);
    lines.push("      retention: 30d");
  }
  return { yaml: `${lines.join("\n")}\n`, problems };
}

/** The `ci_runs` row of a release's build. */
export function hostingBuildRun(input: {
  organizationId: string;
  releaseId: string;
  source: HostingSource;
  branch: string;
  sha: string;
  pipelineText: string;
  startedByUserId: string | null;
}): typeof ciRuns.$inferInsert {
  return {
    id: crypto.randomUUID(),
    organizationId: input.organizationId,
    installationId: GIT_SOURCE_INSTALLATION_ID,
    gitRepositoryId: input.source.gitRepositoryId,
    repoFullName: input.source.repoFullName,
    ownerKey: gitOwnerKey(input.source.namespaceSlug),
    repoKey: input.source.name.toLowerCase(),
    event: "manual",
    pipelineText: input.pipelineText,
    startedByUserId: input.startedByUserId,
    branch: input.branch,
    headRef: input.branch,
    defaultBranch: input.source.defaultBranch,
    sha: input.sha,
    baseSha: null,
    fromFork: false,
    noTaskCache: true,
    status: "queued",
    dedupeKey: hostingBuildDedupeKey(input.releaseId),
  };
}

/** Marks a CI run as a hosting build: CI posts nothing on the commit for it (`ci/hosting-runs.ts`). */
export const hostingBuildDedupeKey = (releaseId: string): string =>
  `${HOSTING_BUILD_RUN_PREFIX}${releaseId}`;

/**
 * Record the build run (once per release: the dedupe key) and send it.
 * Returns the run's id. A second call for the same release finds the first.
 */
export async function startBuildRun(row: typeof ciRuns.$inferInsert): Promise<string> {
  const [inserted] = await db
    .insert(ciRuns)
    .values(row)
    .onConflictDoNothing()
    .returning({ id: ciRuns.id });
  if (inserted) {
    const { dispatchRun } = await import("../ci/runs.js");
    // A runner pool that is busy or unreachable leaves the run queued for
    // the CI pass's next attempt, as any run.
    await dispatchRun(inserted.id).catch((err: unknown) => {
      console.error(
        `[hosting] build run ${inserted.id} not dispatched yet: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    return inserted.id;
  }
  const [known] = await db
    .select({ id: ciRuns.id })
    .from(ciRuns)
    .where(eq(ciRuns.dedupeKey, row.dedupeKey))
    .limit(1);
  if (!known) throw new Error("hosting: the build run was neither recorded nor found");
  return known.id;
}

export type BuildProgress =
  | { kind: "running"; status: string }
  | { kind: "passed"; artifacts: HostingReleaseArtifact[]; missing: string[] }
  | { kind: "failed"; message: string };

/** Artifacts from a finished run's report: one per service, by its path. */
export function artifactsFromReport(
  run: ProxyRun,
  services: readonly { id: string; name: string }[],
): { artifacts: HostingReleaseArtifact[]; missing: string[] } {
  const byName = new Map(services.map((s) => [s.name, s]));
  const artifacts: HostingReleaseArtifact[] = [];
  const seen = new Set<string>();
  const downloads: ProxyDownload[] = (run.result?.pipelines ?? [])
    .flatMap((p) => p.report?.jobs ?? [])
    .flatMap((j) => (Array.isArray(j.downloads) ? (j.downloads as ProxyDownload[]) : []));
  for (const download of downloads) {
    const parsed = typeof download.path === "string" ? parseArtifactPath(download.path) : null;
    if (!parsed || typeof download.key !== "string") continue;
    const service = byName.get(parsed.service);
    if (!service || seen.has(service.id)) continue;
    seen.add(service.id);
    artifacts.push({
      serviceId: service.id,
      kind: parsed.kind,
      key: download.key,
      sha256: typeof download.sha256 === "string" ? download.sha256 : "",
      sizeBytes: typeof download.size === "number" ? download.size : 0,
    });
  }
  const missing = services.filter((s) => !seen.has(s.id)).map((s) => s.name);
  return { artifacts, missing };
}

const RUNNING = new Set(["queued", "pending", "running", "awaiting_approval"]);

/** Where the build run is, and its artifacts once it passed. */
export async function buildProgress(
  runId: string,
  services: readonly { id: string; name: string }[],
): Promise<BuildProgress> {
  const [row] = await db.select().from(ciRuns).where(eq(ciRuns.id, runId)).limit(1);
  if (!row) return { kind: "failed", message: "The build run is gone." };
  if (RUNNING.has(row.status)) return { kind: "running", status: row.status };
  if (row.status !== "passed") {
    const reason = row.statusReason ? `: ${row.statusReason}` : "";
    return { kind: "failed", message: `The build ${row.status}${reason}. See the CI run.` };
  }
  if (!row.proxyRunId) return { kind: "failed", message: "The build passed without a report." };
  const run = await proxyJson<ProxyRun>(
    `/v1/runs/${encodeURIComponent(row.proxyRunId)}?owner=${encodeURIComponent(row.ownerKey)}`,
  );
  return { kind: "passed", ...artifactsFromReport(run, services) };
}

/**
 * A short-lived link to an artifact (15 minutes), from its download key
 * `artifacts/<owner>/<repo-id>/<run-id>/<object>`.
 */
export function signedArtifactUrl(
  artifact: Pick<HostingReleaseArtifact, "key" | "kind" | "serviceId">,
): {
  url: string;
  expiresAt: string;
} {
  const parts = artifact.key.split("/");
  if (parts.length !== 5 || parts[0] !== "artifacts") {
    throw new Error(`hosting: artifact key of ${artifact.serviceId} is not a CI download key`);
  }
  const [, owner, repoId, run] = parts as [string, string, string, string, string];
  return downloadLink(owner, repoId, run, {
    key: artifact.key,
    path: `${artifact.serviceId}.${artifact.kind}.${EXTENSIONS[artifact.kind]}`,
  });
}

/** Fetch an artifact's bytes (Workers bundles and static files, which the engine unpacks). */
export async function fetchArtifact(
  artifact: HostingReleaseArtifact,
  fetcher: typeof fetch = fetch,
  maxBytes = 256 * 1024 * 1024,
): Promise<Uint8Array> {
  const { url } = signedArtifactUrl(artifact);
  const res = await fetcher(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!res.ok)
    throw new Error(`The build artifact of ${artifact.serviceId} answered ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > maxBytes)
    throw new Error(`The build artifact of ${artifact.serviceId} is too large`);
  if (artifact.sha256) {
    const digest = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
    if (digest !== artifact.sha256.toLowerCase()) {
      throw new Error(`The build artifact of ${artifact.serviceId} does not match its digest`);
    }
  }
  return bytes;
}
