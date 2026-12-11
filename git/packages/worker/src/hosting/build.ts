/**
 * Ephemeral container builder for Ombud Hosting deployments.
 *
 * Runs inside an isolated Cloudflare Container (`ChatSandboxDO`, Node.js 24 on
 * Debian Trixie) keyed by `hosting-build-<deploymentId>` and always destroyed
 * in `finally`:
 * 1. Unpacks the repository archive at `commitSha` into `/workspace`.
 * 2. Installs dependencies and runs the build command from `.infrawrench/deploy.yml`.
 * 3. Runs pre-deploy database migrations (when configured) with `DATABASE_URL`
 *    passed via `exec` environment variables rather than shell interpolation.
 * 4. Packs the real built Cloudflare Worker modules and/or static assets into
 *    `/tmp/ombud-artifact.json` (zero Cloudflare/Neon/AWS API credentials ever
 *    enter the build container).
 */
import type { DurableObjectNamespace } from "@cloudflare/workers-types/index";
import type { DeployConfig } from "@infrawrench/git-hosting";
import type {
  WorkerDurableObjectBinding,
  WorkerDurableObjectMigration,
  WorkerModulePart,
  WorkerStaticAssetFile,
  WorkerStaticAssetsInput,
} from "@infrawrench/server-core/hosting/provider-clients";
import type { ChatSandboxDO } from "../chat/sandbox-do";
import type { Env } from "../env";
import { repoClient } from "../repo/do/client";
import { maskSecrets } from "../review/masking";

type BuildSandboxStub = Pick<ChatSandboxDO, "prepare" | "run" | "writeFile" | "readFile" | "stop">;

export interface BuiltHostingArtifact {
  readonly mainModule?: string | undefined;
  readonly compatibilityDate?: string | undefined;
  readonly compatibilityFlags?: readonly string[] | undefined;
  readonly modules: ReadonlyArray<WorkerModulePart>;
  readonly assets?: WorkerStaticAssetsInput | undefined;
  readonly durableObjects?: ReadonlyArray<WorkerDurableObjectBinding> | undefined;
  readonly migrations?: ReadonlyArray<WorkerDurableObjectMigration> | undefined;
  readonly summary: string;
}

export interface HostingBuildOutcome {
  readonly artifact: BuiltHostingArtifact;
  readonly logs: readonly string[];
  readonly migrationStatus: "none" | "succeeded";
  readonly migrationLog: string | null;
}

const BUILD_DEADLINE_MS = 12 * 60_000;
const BUILD_IDLE_MS = 5 * 60_000;
const BUILD_OUTPUT_CHARS = 24_000;
const INSTALL_TIMEOUT_S = 300;
const BUILD_TIMEOUT_S = 300;
const MIGRATE_TIMEOUT_S = 180;
const PACK_TIMEOUT_S = 180;
const PACK_SCRIPT_PATH = "/tmp/ombud-pack.mjs";
const ARTIFACT_JSON_PATH = "/tmp/ombud-artifact.json";

function redactSecrets(text: string, secretValues: readonly string[]): string {
  let out = text;
  for (const secret of secretValues) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return maskSecrets(out);
}

/**
 * Self-contained Node.js script executed inside the build container AFTER the
 * app's install & build steps finish. Discovers `@cloudflare/vite-plugin`
 * redirected configs (`dist/server/wrangler.json`), root `wrangler.*`, explicit
 * `workerEntry`, or static output directories, bundles Worker code when needed,
 * and writes `/tmp/ombud-artifact.json`.
 */
export const PACK_SCRIPT = `
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";

const WORKSPACE = process.cwd();
const OUT_JSON = process.argv[2] || "/tmp/ombud-artifact.json";
const CFG = JSON.parse(process.env.OMBUD_PACK_CONFIG || "{}");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".map": "application/json",
};

const MODULE_MIME = {
  ".js": "application/javascript+module",
  ".mjs": "application/javascript+module",
  ".cjs": "application/javascript",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".txt": "text/plain",
  ".html": "text/plain",
};

function parseJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\\n") i++;
      out += "\\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 1;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\\s*[}\\]])/g, "$1"));
}

function stripTomlComment(line) {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inDouble) {
      if (c === "\\\\") i++;
      else if (c === '"') inDouble = false;
    } else if (inSingle) {
      if (c === "'") inSingle = false;
    } else if (c === '"') inDouble = true;
    else if (c === "'") inSingle = true;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

function splitTopLevel(input, delimiter) {
  const parts = [];
  let current = "";
  let depthBracket = 0;
  let depthBrace = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (inDouble) {
      current += c;
      if (c === "\\\\") current += input[++i] ?? "";
      else if (c === '"') inDouble = false;
    } else if (inSingle) {
      current += c;
      if (c === "'") inSingle = false;
    } else if (c === '"') { inDouble = true; current += c; }
    else if (c === "'") { inSingle = true; current += c; }
    else if (c === "[") { depthBracket++; current += c; }
    else if (c === "]") { depthBracket = Math.max(0, depthBracket - 1); current += c; }
    else if (c === "{") { depthBrace++; current += c; }
    else if (c === "}") { depthBrace = Math.max(0, depthBrace - 1); current += c; }
    else if (c === delimiter && depthBracket === 0 && depthBrace === 0) {
      parts.push(current);
      current = "";
    } else {
      current += c;
    }
  }
  if (current.trim().length > 0) parts.push(current);
  return parts;
}

function parseTomlValue(raw) {
  const v = raw.trim();
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\\d+(\\.\\d+)?$/.test(v)) return Number(v);
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1);
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ",").map((s) => s.trim()).filter(Boolean).map(parseTomlValue);
  }
  if (v.startsWith("{") && v.endsWith("}")) {
    const inner = v.slice(1, -1).trim();
    const obj = {};
    if (!inner) return obj;
    for (const entry of splitTopLevel(inner, ",")) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim().replace(/^["']|["']$/g, "");
      const val = trimmed.slice(eq + 1).trim();
      if (key) obj[key] = parseTomlValue(val);
    }
    return obj;
  }
  return v;
}

function bracketBalance(line) {
  let delta = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inDouble) {
      if (c === "\\\\") i++;
      else if (c === '"') inDouble = false;
    } else if (inSingle) {
      if (c === "'") inSingle = false;
    } else if (c === '"') inDouble = true;
    else if (c === "'") inSingle = true;
    else if (c === "[" || c === "{") delta++;
    else if (c === "]" || c === "}") delta--;
  }
  return delta;
}

function navigateTable(root, pathParts, isArrayTable) {
  let cur = root;
  for (let i = 0; i < pathParts.length; i++) {
    const part = pathParts[i];
    const isLast = i === pathParts.length - 1;
    if (isLast && isArrayTable) {
      const arr = Array.isArray(cur[part]) ? cur[part] : (cur[part] = []);
      const next = {};
      arr.push(next);
      return next;
    }
    const existing = cur[part];
    if (Array.isArray(existing)) {
      const last = existing[existing.length - 1];
      if (typeof last === "object" && last !== null && !Array.isArray(last)) {
        cur = last;
      } else {
        const next = {};
        existing.push(next);
        cur = next;
      }
    } else if (typeof existing === "object" && existing !== null) {
      cur = existing;
    } else {
      const next = {};
      cur[part] = next;
      cur = next;
    }
  }
  return cur;
}

function parseSimpleToml(text) {
  const out = {};
  let section = out;
  const rawLines = text.split(/\\r?\\n/);
  for (let i = 0; i < rawLines.length; i++) {
    const line = stripTomlComment(rawLines[i]).trim();
    if (!line) continue;
    const arrSec = line.match(/^\\[\\[([a-zA-Z0-9_."'-]+)\\]\\]$/);
    if (arrSec) {
      const parts = arrSec[1].split(".").map((p) => p.trim().replace(/^["']|["']$/g, ""));
      section = navigateTable(out, parts, true);
      continue;
    }
    const sec = line.match(/^\\[([a-zA-Z0-9_."'-]+)\\]$/);
    if (sec) {
      const parts = sec[1].split(".").map((p) => p.trim().replace(/^["']|["']$/g, ""));
      section = navigateTable(out, parts, false);
      continue;
    }
    const kv = line.match(/^([a-zA-Z0-9_-]+)\\s*=\\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    let valStr = kv[2].trim();
    let balance = bracketBalance(valStr);
    while (balance > 0 && i + 1 < rawLines.length) {
      i++;
      const next = stripTomlComment(rawLines[i]).trim();
      if (!next) continue;
      valStr += " " + next;
      balance += bracketBalance(next);
    }
    section[key] = parseTomlValue(valStr);
  }
  return out;
}

function extractWranglerDurableObjects(data) {
  const raw = data?.durable_objects?.bindings;
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const className = typeof item.class_name === "string" ? item.class_name.trim() : "";
    if (!name || !className) continue;
    const binding = { name, className };
    if (typeof item.script_name === "string" && item.script_name.trim()) {
      binding.scriptName = item.script_name.trim();
    }
    if (typeof item.dispatch_namespace === "string" && item.dispatch_namespace.trim()) {
      binding.dispatchNamespace = item.dispatch_namespace.trim();
    }
    if (typeof item.namespace_id === "string" && item.namespace_id.trim()) {
      binding.namespaceId = item.namespace_id.trim();
    }
    if (typeof item.environment === "string" && item.environment.trim()) {
      binding.environment = item.environment.trim();
    }
    out.push(binding);
  }
  return out;
}

function extractWranglerMigrations(data) {
  const raw = data?.migrations;
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const tag = typeof item.tag === "string" ? item.tag.trim() : "";
    if (!tag) continue;
    const mig = { tag };
    const cleanStrings = (arr) =>
      Array.isArray(arr) ? arr.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()) : [];
    const newClasses = cleanStrings(item.new_classes);
    const newSqliteClasses = cleanStrings(item.new_sqlite_classes);
    const deletedClasses = cleanStrings(item.deleted_classes);
    if (newClasses.length > 0) mig.newClasses = newClasses;
    if (newSqliteClasses.length > 0) mig.newSqliteClasses = newSqliteClasses;
    if (deletedClasses.length > 0) mig.deletedClasses = deletedClasses;
    if (Array.isArray(item.renamed_classes)) {
      const renamed = item.renamed_classes
        .filter((r) => r && typeof r.from === "string" && typeof r.to === "string")
        .map((r) => ({ from: r.from.trim(), to: r.to.trim() }))
        .filter((r) => r.from && r.to);
      if (renamed.length > 0) mig.renamedClasses = renamed;
    }
    if (Array.isArray(item.transferred_classes)) {
      const transferred = item.transferred_classes
        .filter((t) => t && typeof t.from === "string" && typeof t.to === "string" && typeof (t.from_script ?? t.fromScript) === "string")
        .map((t) => ({ from: t.from.trim(), fromScript: (t.from_script ?? t.fromScript).trim(), to: t.to.trim() }))
        .filter((t) => t.from && t.fromScript && t.to);
      if (transferred.length > 0) mig.transferredClasses = transferred;
    }
    out.push(mig);
  }
  return out;
}

function readWranglerConfig(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = filePath.endsWith(".toml") ? parseSimpleToml(raw) : parseJsonc(raw);
    return { path: filePath, dir: dirname(filePath), data: parsed };
  } catch {
    return null;
  }
}

function walkFiles(dir, skipNames = new Set()) {
  const results = [];
  if (!existsSync(dir)) return results;
  function visit(current) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (skipNames.has(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) results.push(full);
    }
  }
  visit(dir);
  return results;
}

function collectModulesFromDir(dir, preferredMain) {
  const skip = new Set(["wrangler.json", "wrangler.jsonc", "wrangler.toml", ".wrangler", "node_modules", ".git"]);
  const files = walkFiles(dir, skip).filter((f) => !f.endsWith(".map"));
  const modules = [];
  for (const f of files) {
    const rel = relative(dir, f).split("\\\\").join("/");
    const ext = extname(f).toLowerCase();
    const contentType = MODULE_MIME[ext] || "application/octet-stream";
    modules.push({
      name: rel,
      contentBase64: readFileSync(f).toString("base64"),
      contentType,
    });
  }
  const normalizedPreferred = preferredMain ? preferredMain.replace(/^\\.\\//, "").split("\\\\").join("/") : null;
  let mainModule = normalizedPreferred && modules.some((m) => m.name === normalizedPreferred)
    ? normalizedPreferred
    : modules.find((m) => m.name === "index.js" || m.name === "index.mjs")?.name
      ?? modules.find((m) => m.name.endsWith(".js") || m.name.endsWith(".mjs"))?.name;
  return { modules, mainModule };
}

function collectStaticAssets(dir, assetCfg) {
  const skip = new Set(["wrangler.json", "wrangler.jsonc", "wrangler.toml", ".wrangler", "node_modules", ".git", ".DS_Store"]);
  const files = walkFiles(dir, skip);
  if (files.length === 0) return undefined;
  const collected = [];
  let totalBytes = 0;
  for (const f of files) {
    const st = statSync(f);
    if (st.size > 20 * 1024 * 1024) {
      throw new Error(\`Static asset \${relative(dir, f)} exceeds 20 MiB\`);
    }
    totalBytes += st.size;
    if (totalBytes > 24 * 1024 * 1024) {
      throw new Error("Total static assets exceed 24 MiB packaging budget");
    }
    const rel = "/" + relative(dir, f).split("\\\\").join("/");
    const ext = extname(f).toLowerCase();
    collected.push({
      path: rel,
      contentBase64: readFileSync(f).toString("base64"),
      size: st.size,
      contentType: MIME[ext] || "application/octet-stream",
    });
  }
  return {
    files: collected,
    ...(assetCfg?.binding ? { binding: assetCfg.binding } : {}),
    ...(assetCfg?.not_found_handling ? { notFoundHandling: assetCfg.not_found_handling } : {}),
    ...(assetCfg?.html_handling ? { htmlHandling: assetCfg.html_handling } : {}),
    ...(assetCfg?.run_worker_first !== undefined ? { runWorkerFirst: assetCfg.run_worker_first } : {}),
  };
}

function findLocalBin(name) {
  const candidate = join(WORKSPACE, "node_modules", ".bin", name);
  return existsSync(candidate) ? candidate : null;
}

function runWranglerDryRun(configPath, outDir) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const wranglerBin = findLocalBin("wrangler");
  const args = ["deploy", "--dry-run", "--outdir", outDir, ...(configPath ? ["--config", configPath] : [])];
  const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.CLOUDFLARE_ACCOUNT_ID;
  if (wranglerBin) {
    execFileSync(wranglerBin, args, { cwd: WORKSPACE, env, stdio: "inherit" });
  } else {
    execFileSync("npx", ["--yes", "wrangler@4", ...args], { cwd: WORKSPACE, env, stdio: "inherit" });
  }
}

function runEsbuildBundle(entryFile, outDir) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, "index.js");
  const esbuildBin = findLocalBin("esbuild");
  const args = [
    entryFile,
    "--bundle",
    "--format=esm",
    "--platform=neutral",
    "--conditions=workerd,worker,browser",
    "--main-fields=module,main",
    "--external:node:*",
    "--external:cloudflare:*",
    \`--outfile=\${outFile}\`,
  ];
  if (esbuildBin) {
    execFileSync(esbuildBin, args, { cwd: WORKSPACE, stdio: "inherit" });
  } else {
    execFileSync("npx", ["--yes", "esbuild", ...args], { cwd: WORKSPACE, stdio: "inherit" });
  }
}

// 1. Discover redirected wrangler.json (TanStack Start / @cloudflare/vite-plugin / Nitro) or root wrangler.*
const redirectedCandidates = [
  join(WORKSPACE, "dist", "server", "wrangler.json"),
  join(WORKSPACE, ".output", "server", "wrangler.json"),
  join(WORKSPACE, "build", "server", "wrangler.json"),
  join(WORKSPACE, ".open-next", "wrangler.json"),
  join(WORKSPACE, "dist", "wrangler.json"),
];
const rootCandidates = [
  join(WORKSPACE, "wrangler.jsonc"),
  join(WORKSPACE, "wrangler.json"),
  join(WORKSPACE, "wrangler.toml"),
];

const redirectedWrangler = redirectedCandidates.map(readWranglerConfig).find(Boolean) || null;
const rootWrangler = rootCandidates.map(readWranglerConfig).find(Boolean) || null;
const activeWrangler = redirectedWrangler || rootWrangler;

const DEFAULT_COMPAT_DATE = "2026-11-20";
const compatDateCandidates = [
  DEFAULT_COMPAT_DATE,
  activeWrangler?.data?.compatibility_date,
  rootWrangler?.data?.compatibility_date,
  CFG.edge?.compatibilityDate,
].filter((d) => typeof d === "string" && /^\\d{4}-\\d{2}-\\d{2}$/.test(d));
const compatDate = compatDateCandidates.sort().at(-1) || DEFAULT_COMPAT_DATE;
const compatFlags = [
  ...new Set([
    "nodejs_compat",
    ...(Array.isArray(activeWrangler?.data?.compatibility_flags) ? activeWrangler.data.compatibility_flags : []),
    ...(Array.isArray(rootWrangler?.data?.compatibility_flags) ? rootWrangler.data.compatibility_flags : []),
    ...(Array.isArray(CFG.edge?.compatibilityFlags) ? CFG.edge.compatibilityFlags : []),
  ]),
];

// Resolve candidate Worker entry
let workerEntry = null;
if (activeWrangler?.data?.main) {
  const candidate = resolve(activeWrangler.dir, activeWrangler.data.main);
  if (existsSync(candidate)) workerEntry = candidate;
}
if (!workerEntry && CFG.build?.workerEntry) {
  const candidate = resolve(WORKSPACE, CFG.build.workerEntry);
  if (existsSync(candidate)) workerEntry = candidate;
}
if (!workerEntry && CFG.runtime !== "static") {
  for (const rel of [
    "dist/server/index.js",
    "dist/server/index.mjs",
    ".output/server/index.mjs",
    "dist/_worker.js/index.js",
    "dist/_worker.js",
    "dist/index.js",
    "src/index.ts",
    "src/index.js",
    "src/worker.ts",
    "src/worker.js",
  ]) {
    const candidate = join(WORKSPACE, rel);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      workerEntry = candidate;
      break;
    }
  }
}

// Resolve static assets directory + config
let assetsDir = null;
let assetsCfg = activeWrangler?.data?.assets || rootWrangler?.data?.assets || null;
if (assetsCfg?.directory) {
  const baseDir = activeWrangler?.data?.assets?.directory ? activeWrangler.dir : rootWrangler.dir;
  const candidate = resolve(baseDir, assetsCfg.directory);
  if (existsSync(candidate) && statSync(candidate).isDirectory()) {
    assetsDir = candidate;
  }
}
if (!assetsDir && !workerEntry) {
  for (const rel of [CFG.build?.output, "dist/client", "dist", "build", "out", "public", "."].filter(Boolean)) {
    const candidate = resolve(WORKSPACE, rel);
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      const hasFiles = readdirSync(candidate).some((n) => !n.startsWith(".") && n !== "node_modules");
      if (hasFiles && (rel !== "." || existsSync(join(candidate, "index.html")))) {
        assetsDir = candidate;
        assetsCfg = assetsCfg || { not_found_handling: "single-page-application" };
        break;
      }
    }
  }
}

let modules = [];
let mainModule = undefined;
const bundleOutDir = "/tmp/ombud-bundle";

if (workerEntry) {
  const isNoBundleRedirect = Boolean(redirectedWrangler?.data?.no_bundle);
  if (isNoBundleRedirect) {
    // @cloudflare/vite-plugin already emitted ready-to-upload ES modules in dist/server/
    const collected = collectModulesFromDir(
      redirectedWrangler.dir,
      relative(redirectedWrangler.dir, workerEntry),
    );
    modules = collected.modules;
    mainModule = collected.mainModule;
  } else {
    let bundled = false;
    // Prefer wrangler deploy --dry-run when a wrangler config exists and wrangler is installed
    if (activeWrangler && findLocalBin("wrangler")) {
      try {
        runWranglerDryRun(activeWrangler.path, bundleOutDir);
        const collected = collectModulesFromDir(bundleOutDir, basename(workerEntry).replace(/\\.tsx?$/, ".js"));
        if (collected.modules.length > 0) {
          modules = collected.modules;
          mainModule = collected.mainModule;
          bundled = true;
        }
      } catch (err) {
        console.warn("[ombud-pack] wrangler --dry-run failed, falling back to esbuild:", err?.message ?? err);
      }
    }
    if (!bundled) {
      runEsbuildBundle(workerEntry, bundleOutDir);
      const collected = collectModulesFromDir(bundleOutDir, "index.js");
      modules = collected.modules;
      mainModule = collected.mainModule;
    }
  }
}

const assets = assetsDir ? collectStaticAssets(assetsDir, assetsCfg) : undefined;

if (modules.length === 0 && (!assets || assets.files.length === 0)) {
  throw new Error(
    "Build completed but produced neither a Cloudflare Worker entry nor static assets. Check build.command, build.output, or wrangler.jsonc.",
  );
}

const wranglerDoBindings = (() => {
  const fromActive = extractWranglerDurableObjects(activeWrangler?.data);
  if (fromActive.length > 0) return fromActive;
  return extractWranglerDurableObjects(rootWrangler?.data);
})();
const wranglerDoMigrations = (() => {
  const fromActive = extractWranglerMigrations(activeWrangler?.data);
  if (fromActive.length > 0) return fromActive;
  return extractWranglerMigrations(rootWrangler?.data);
})();

// Merge Durable Object bindings (deploy.yml edge.durableObjects overrides wrangler on matching binding name)
const mergedDoMap = new Map();
for (const b of wranglerDoBindings) mergedDoMap.set(b.name, b);
if (Array.isArray(CFG.edge?.durableObjects)) {
  for (const b of CFG.edge.durableObjects) {
    if (!b || !b.binding || !b.className) continue;
    mergedDoMap.set(b.binding, {
      name: b.binding,
      className: b.className,
      ...(b.storage ? { storage: b.storage } : {}),
      ...(b.scriptName ? { scriptName: b.scriptName } : {}),
    });
  }
}
const durableObjects = [...mergedDoMap.values()];
const migrations =
  Array.isArray(CFG.edge?.migrations) && CFG.edge.migrations.length > 0
    ? CFG.edge.migrations
    : wranglerDoMigrations;

const summaryParts = [];
if (modules.length > 0) summaryParts.push(\`\${modules.length} Worker module(s) (main: \${mainModule})\`);
if (durableObjects.length > 0) summaryParts.push(\`\${durableObjects.length} Durable Object(s)\`);
if (assets) summaryParts.push(\`\${assets.files.length} static asset(s)\`);

const artifact = {
  ...(mainModule ? { mainModule } : {}),
  compatibilityDate: compatDate,
  compatibilityFlags: Array.isArray(compatFlags) ? compatFlags : ["nodejs_compat"],
  modules,
  ...(assets ? { assets } : {}),
  ...(durableObjects.length > 0 ? { durableObjects } : {}),
  ...(migrations.length > 0 ? { migrations } : {}),
  summary: summaryParts.join(" + "),
};

writeFileSync(OUT_JSON, JSON.stringify(artifact));
console.log("[ombud-pack] Packed " + artifact.summary);
`;

function sandboxStubOf(namespace: DurableObjectNamespace, name: string): BuildSandboxStub {
  return namespace.get(namespace.idFromName(name)) as unknown as BuildSandboxStub;
}

/**
 * Resolve the effective Durable Object bindings and migrations for a deployment
 * by combining build-time wrangler discovery (`artifact`) with `.infrawrench/deploy.yml`
 * (`config.edge`).
 */
export function resolveDeploymentDurableObjects(
  config: DeployConfig,
  artifact?: Pick<BuiltHostingArtifact, "durableObjects" | "migrations"> | null,
): {
  readonly durableObjectBindings: ReadonlyArray<WorkerDurableObjectBinding>;
  readonly durableObjectMigrations: ReadonlyArray<WorkerDurableObjectMigration>;
  readonly hasLocalDurableObjects: boolean;
} {
  const byBinding = new Map<string, WorkerDurableObjectBinding>();
  for (const b of artifact?.durableObjects ?? []) {
    byBinding.set(b.name, b);
  }
  for (const b of config.edge?.durableObjects ?? []) {
    const prev = byBinding.get(b.binding);
    byBinding.set(b.binding, {
      ...(prev ?? {}),
      name: b.binding,
      className: b.className,
      ...(b.storage !== undefined ? { storage: b.storage } : {}),
      ...(b.scriptName !== undefined ? { scriptName: b.scriptName } : {}),
    });
  }
  const durableObjectBindings = [...byBinding.values()];
  const durableObjectMigrations =
    config.edge?.migrations && config.edge.migrations.length > 0
      ? config.edge.migrations
      : (artifact?.migrations ?? []);
  const hasLocalDurableObjects =
    durableObjectBindings.some((b) => !b.scriptName && !b.namespaceId) ||
    durableObjectMigrations.length > 0;
  return { durableObjectBindings, durableObjectMigrations, hasLocalDurableObjects };
}

/**
 * Wrap a hybrid deployment's main module with a tiny `nativeRoutes` check so
 * requests matching native Node routes return `x-ombud-fallback: lambda` for
 * the hosting router to invoke AWS Lambda SnapStart.
 *
 * Re-exports all named exports (`export * from ...`) so Durable Object classes
 * and Worker Entrypoints exported by the user module remain visible to workerd.
 */
export function wrapArtifactWithNativeRoutes(
  artifact: BuiltHostingArtifact,
  shortId: string,
  nativeRoutes: readonly string[],
): BuiltHostingArtifact {
  if (nativeRoutes.length === 0 || artifact.modules.length === 0 || !artifact.mainModule) {
    return artifact;
  }
  const origMain = artifact.mainModule;
  const wrapperName =
    origMain === "__ombud_entry.js" ? "__ombud_router_entry.js" : "__ombud_entry.js";
  const importPath = origMain.startsWith("./") ? origMain : `./${origMain}`;
  const wrapperSource = [
    `import app from ${JSON.stringify(importPath)};`,
    `export * from ${JSON.stringify(importPath)};`,
    `const NATIVE_ROUTES = ${JSON.stringify(nativeRoutes)};`,
    `export default {`,
    `  async fetch(request, env, ctx) {`,
    `    const url = new URL(request.url);`,
    `    for (const pattern of NATIVE_ROUTES) {`,
    `      const prefix = pattern.endsWith("/*") ? pattern.slice(0, -1) : pattern;`,
    `      if (url.pathname === pattern || (pattern.endsWith("/*") && url.pathname.startsWith(prefix))) {`,
    `        return new Response("Fallback to AWS Lambda SnapStart", {`,
    `          status: 501,`,
    `          headers: { "x-ombud-fallback": "lambda", "x-ombud-deployment-id": ${JSON.stringify(shortId)} },`,
    `        });`,
    `      }`,
    `    }`,
    `    return app.fetch(request, env, ctx);`,
    `  },`,
    `};`,
    ``,
  ].join("\n");

  const wrapperBytes = new TextEncoder().encode(wrapperSource);
  let binary = "";
  for (const b of wrapperBytes) binary += String.fromCharCode(b);
  const wrapperBase64 = btoa(binary);

  return {
    ...artifact,
    mainModule: wrapperName,
    modules: [
      {
        name: wrapperName,
        contentBase64: wrapperBase64,
        contentType: "application/javascript+module",
      },
      ...artifact.modules,
    ],
  };
}

/**
 * Build the repository at `commitSha` inside an ephemeral Cloudflare Container,
 * run optional pre-deploy migrations, and return the real deployable Worker
 * modules and/or static assets.
 */
export async function buildHostingDeploymentInContainer(params: {
  readonly env: Env;
  readonly repositoryId: string;
  readonly deploymentId: string;
  readonly shortId: string;
  readonly branchName: string;
  readonly commitSha: string;
  readonly isProduction: boolean;
  readonly config: DeployConfig;
  readonly databaseUrl?: string | undefined;
  readonly runMigrations: boolean;
  readonly migrationCmd?: string | undefined;
  readonly migrationLockTimeoutSeconds?: number | undefined;
  readonly onStage?: (stage: "building" | "migrating") => Promise<void>;
}): Promise<HostingBuildOutcome> {
  if (!params.env.CHAT_SANDBOX) {
    throw new Error("Hosting build containers (CHAT_SANDBOX) are not configured on this server.");
  }

  const archiveRes = await repoClient(params.env, params.repositoryId).archive(
    params.commitSha,
    "repo",
  );
  if (!archiveRes.ok || !archiveRes.body) {
    throw new Error(`Could not read commit archive for ${params.commitSha.slice(0, 12)}.`);
  }

  const sandbox = sandboxStubOf(params.env.CHAT_SANDBOX, `hosting-build-${params.deploymentId}`);
  const logs: string[] = [];
  const secretsToRedact = params.databaseUrl ? [params.databaseUrl] : [];
  let migrationStatus: "none" | "succeeded" = "none";
  let migrationLog: string | null = null;

  try {
    const prepared = await sandbox.prepare(archiveRes.body as never, {
      deadline: Date.now() + BUILD_DEADLINE_MS,
      idleMs: BUILD_IDLE_MS,
      instance: "standard-1",
    });
    if (!prepared.ok) {
      throw new Error(`Build container failed to start: ${prepared.message}`);
    }
    logs.push(`Unpacked ${params.commitSha.slice(0, 12)} into ephemeral build container.`);

    const buildEnv: Record<string, string> = {
      CI: "1",
      COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      NODE_ENV: "production",
      OMBUD_DEPLOYMENT_ID: params.shortId,
      OMBUD_BRANCH: params.branchName,
      OMBUD_ENVIRONMENT: params.isProduction ? "production" : "preview",
      ...(params.config.build.env ?? {}),
    };

    // 1. Install dependencies (enable corepack so pnpm/yarn work out of the box)
    const installCmd =
      params.config.build.install ??
      "if [ -f pnpm-lock.yaml ]; then corepack enable >/dev/null 2>&1 || true; pnpm install --frozen-lockfile; elif [ -f yarn.lock ]; then corepack enable >/dev/null 2>&1 || true; yarn install --frozen-lockfile; elif [ -f package-lock.json ]; then npm ci; elif [ -f package.json ]; then npm install; fi";

    if (params.onStage) await params.onStage("building");

    const installRes = await sandbox.run(
      `corepack enable >/dev/null 2>&1 || true; ${installCmd}`,
      INSTALL_TIMEOUT_S,
      BUILD_OUTPUT_CHARS,
      undefined,
      buildEnv,
    );
    if (installRes.exitCode !== 0) {
      const tail = redactSecrets(installRes.output, secretsToRedact).slice(-2000);
      throw new Error(`Install failed (exit ${installRes.exitCode}):\n${tail}`);
    }
    logs.push("Installed dependencies.");

    // 2. Build the application
    if (params.config.build.command && params.config.build.command.trim() !== "") {
      const buildRes = await sandbox.run(
        params.config.build.command,
        BUILD_TIMEOUT_S,
        BUILD_OUTPUT_CHARS,
        undefined,
        buildEnv,
      );
      if (buildRes.exitCode !== 0) {
        const tail = redactSecrets(buildRes.output, secretsToRedact).slice(-2500);
        throw new Error(`Build command failed (exit ${buildRes.exitCode}):\n${tail}`);
      }
      logs.push(`Build succeeded (${params.config.build.command}).`);
    }

    // 3. Pre-deploy database migrations (when configured and DATABASE_URL is available)
    if (params.runMigrations && params.migrationCmd && params.databaseUrl) {
      if (params.onStage) await params.onStage("migrating");
      const lockTimeoutSec = params.migrationLockTimeoutSeconds ?? 60;
      const migrateEnv: Record<string, string> = {
        ...buildEnv,
        DATABASE_URL: params.databaseUrl,
        PGOPTIONS: `-c lock_timeout=${lockTimeoutSec * 1000}`,
        OMBUD_MIGRATION_LOCK_TIMEOUT: String(lockTimeoutSec),
      };
      const migrateRes = await sandbox.run(
        params.migrationCmd,
        MIGRATE_TIMEOUT_S,
        BUILD_OUTPUT_CHARS,
        undefined,
        migrateEnv,
      );
      const maskedOut = redactSecrets(migrateRes.output, secretsToRedact).slice(-2000);
      if (migrateRes.exitCode !== 0) {
        throw new Error(`Pre-deploy migration failed (exit ${migrateRes.exitCode}):\n${maskedOut}`);
      }
      migrationStatus = "succeeded";
      migrationLog =
        `[pre-deploy] Ran "${params.migrationCmd}" (lock_timeout=${lockTimeoutSec}s).\n${maskedOut}`.trim();
      logs.push(`Pre-deploy migration succeeded (${params.migrationCmd}).`);
    }

    // 4. Pack real built Cloudflare Worker modules and/or static assets
    const wrotePack = await sandbox.writeFile(PACK_SCRIPT_PATH, PACK_SCRIPT);
    if (!wrotePack.ok) {
      throw new Error(`Failed to stage artifact packer: ${wrotePack.message}`);
    }

    const packRes = await sandbox.run(
      `node ${PACK_SCRIPT_PATH} ${ARTIFACT_JSON_PATH}`,
      PACK_TIMEOUT_S,
      BUILD_OUTPUT_CHARS,
      undefined,
      {
        OMBUD_PACK_CONFIG: JSON.stringify(params.config),
      },
    );
    if (packRes.exitCode !== 0) {
      const tail = redactSecrets(packRes.output, secretsToRedact).slice(-2500);
      throw new Error(`Packaging build artifacts failed (exit ${packRes.exitCode}):\n${tail}`);
    }

    const rawArtifact = await sandbox.readFile(ARTIFACT_JSON_PATH);
    if (!rawArtifact.ok || !rawArtifact.text) {
      throw new Error(`Could not read packed build artifact: ${rawArtifact.message ?? "empty"}`);
    }

    const parsed = JSON.parse(rawArtifact.text) as BuiltHostingArtifact;
    logs.push(`Packed build output: ${parsed.summary}.`);

    return {
      artifact: parsed,
      logs,
      migrationStatus,
      migrationLog,
    };
  } finally {
    await sandbox.stop().catch(() => undefined);
  }
}
