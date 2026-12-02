/**
 * Hosting's deploy target in a connected Cloudflare account: Workers
 * (`manifest.deployTarget`, plugin-base `deploy-target.ts`).
 *
 * Each hosted service is one Worker script, named from the deterministic
 * deploy name and the placement region, and each release is one Worker
 * version of it, uploaded with Workers Versions without being deployed. The
 * version carries the release id in its `workers/tag` annotation, so a
 * repeated deploy finds what the first made, and a version alias derived from
 * the release id, so every release has its own preview URL
 * (`<alias>-<script>.<subdomain>.workers.dev`): the router calls a release
 * there, which is how two releases serve at once. Promoting deploys one
 * version to 100% of the script's own workers.dev and route traffic, for
 * clients that bypass the router.
 *
 * Workers versions cannot be deleted (there is no such endpoint; Cloudflare
 * keeps the newest 100 and anything deployed), so pruning does nothing, and
 * teardown deletes the script with every version.
 *
 * Everything Cloudflare is reached through {@link WorkersDeployCalls}, so tests
 * run on a fake with no network; `liveWorkersDeployCalls` binds it to a
 * connection's token. Every path below is from the Cloudflare API reference
 * (https://developers.cloudflare.com/api/resources/workers/, read 2026-12-02)
 * and checked against what Wrangler 4 sends.
 */
import {
  DEPLOY_ENVIRONMENT_TAG,
  DEPLOY_PROJECT_TAG,
  DEPLOY_RELEASE_TAG,
  DEPLOY_TAG,
  bytesToBase64,
  type DeployInvokeDetails,
  type DeployPreflightResult,
  type DeploySpec,
  type DeployTaggedVersion,
  type DeployTargetDeclaration,
  type DeployTargetKindDeclaration,
  type DeployedVersion,
  type RegionOption,
} from "@infrawrench/plugin-base";

import { cfFetch, type CloudflareApi } from "./clients/shared.js";
import { readTarGz, sha256Hex, sha256Text } from "./deploy-archive.js";
import { WORKERS_REGIONS } from "./deploy-regions.js";

// ---------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------

export const WORKERS_TARGET = "workers";

/**
 * The Workers target. Its `regions` are placement hints (`deploy-regions.ts`),
 * so a hosting location resolves to the hint nearest it.
 *
 * Limits, from https://developers.cloudflare.com/workers/platform/limits/
 * (read 2026-12-02):
 * - WebSockets and streamed responses both pass through a Worker.
 * - A request body is capped by the plan of the zone it arrives on: 100 MB on
 *   Free and Pro (workers.dev is that), 200 MB on Business, 500 MB on
 *   Enterprise by default. The router forwards to workers.dev, so 100 MB.
 * - Duration has no limit while the client stays connected. CPU time is the
 *   limit that bites, and the declaration has no field for it: 10 ms per
 *   request on the Free plan; 30 s by default and up to 5 minutes on Paid.
 *   Subrequests: 50 per request on Free, 10,000 on Paid.
 * - Memory is 128 MB per isolate, so there is nothing to choose.
 */
const WORKERS_TARGET_DECLARATION: DeployTargetKindDeclaration = {
  id: WORKERS_TARGET,
  label: "Cloudflare Workers",
  accepts: ["worker-bundle"],
  invoke: "http",
  limits: {
    websockets: true,
    streaming: true,
    maxRequestBodyBytes: 100_000_000,
    maxDurationSeconds: null,
  },
  typicalDeploySeconds: 20,
  regions: WORKERS_REGIONS,
};

/** A token creator link with what a deploy needs pre-filled. */
const DEPLOY_TOKEN_URL = `https://dash.cloudflare.com/profile/api-tokens?${new URLSearchParams({
  permissionGroupKeys: JSON.stringify([
    { key: "account_settings", type: "read" },
    { key: "workers_scripts", type: "edit" },
  ]),
  accountId: "*",
  zoneId: "all",
  name: "Infrawrench Hosting",
}).toString()}`;

export const CLOUDFLARE_DEPLOY_TARGET = {
  targets: [WORKERS_TARGET_DECLARATION],
  helpLink: {
    label: "Create a token with Workers Scripts: Edit",
    url: DEPLOY_TOKEN_URL,
  },
} satisfies DeployTargetDeclaration;

// ---------------------------------------------------------------------------
// What a deploy calls Cloudflare through
// ---------------------------------------------------------------------------

export type WorkersMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A refused Cloudflare API call: the HTTP status and the envelope's error codes. */
export class WorkersApiError extends Error {
  readonly status: number;
  readonly codes: readonly number[];
  constructor(status: number, codes: readonly number[], message: string) {
    super(message);
    this.name = "WorkersApiError";
    this.status = status;
    this.codes = codes;
  }
}

export interface WorkersDeployCalls {
  /** The connection's Cloudflare account id. */
  accountId(): Promise<string>;
  /**
   * The v4 API at `https://api.cloudflare.com/client/v4${path}`, answering the
   * envelope's `result`. A `FormData` body goes as multipart. `bearer`
   * replaces the connection's token (an assets upload session's JWT).
   * Throws {@link WorkersApiError} for a failed envelope or status.
   */
  api<T>(
    method: WorkersMethod,
    path: string,
    body?: object | FormData,
    bearer?: string,
  ): Promise<T>;
  /** GET a URL that carries its own authority (the build artifact). */
  download(url: string): Promise<Uint8Array>;
  /** The status a plain GET of `url` answers (a health check). Throws when nothing answers. */
  probe(url: string): Promise<number>;
  /** Waits between polls; a test passes one that does not. */
  sleep?(ms: number): Promise<void>;
}

const API_BASE = "https://api.cloudflare.com/client/v4";

interface Envelope {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: unknown;
}

/**
 * {@link WorkersDeployCalls} bound to one connection. Raw v4 calls through the
 * host's HTTP service rather than the SDK: an assets upload authenticates with
 * the upload session's JWT, which the SDK client cannot send, and one
 * transport for every step keeps the requests exactly what the API reference
 * documents.
 */
export function liveWorkersDeployCalls(api: CloudflareApi): WorkersDeployCalls {
  return {
    accountId: () => api.getAccountId(),
    api: async <T>(
      method: WorkersMethod,
      path: string,
      body?: object | FormData,
      bearer?: string,
    ) => {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${bearer ?? api.apiToken}`,
      };
      let payload: BodyInit | undefined;
      if (body instanceof FormData) payload = body;
      else if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const res = await cfFetch(api, `${API_BASE}${path}`, {
        method,
        headers,
        ...(payload !== undefined ? { body: payload } : {}),
      });
      const text = await res.text();
      let envelope: Envelope | null = null;
      try {
        envelope = text ? (JSON.parse(text) as Envelope) : null;
      } catch {
        envelope = null;
      }
      if (!res.ok || envelope?.success === false) {
        const errors = envelope?.errors ?? [];
        const codes = errors.flatMap((e) => (typeof e.code === "number" ? [e.code] : []));
        const detail =
          errors.map((e) => `${e.message ?? "error"}${e.code ? ` (${e.code})` : ""}`).join("; ") ||
          text.slice(0, 200) ||
          res.statusText;
        throw new WorkersApiError(
          res.status,
          codes,
          `Cloudflare refused ${method} ${path.split("?")[0]}: ${res.status} ${detail}`,
        );
      }
      return (envelope?.result ?? null) as T;
    },
    download: async (url: string) => {
      // The build artifact is the host's own short-lived URL, not Cloudflare's.
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Downloading the artifact failed: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    probe: async (url: string) => {
      const res = await fetch(url, {
        redirect: "manual",
        headers: { "user-agent": "infrawrench-hosting-health" },
      });
      await res.body?.cancel();
      return res.status;
    },
  };
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/**
 * A version preview URL's first label is `<alias>-<script>`, and a DNS label
 * is at most 63 characters, so with an 11-character alias a script name has 51.
 * https://developers.cloudflare.com/workers/configuration/previews/
 */
const MAX_SCRIPT_NAME = 51;

/**
 * The script for a deploy name in a region: lowercase letters, digits and
 * dashes (it becomes a workers.dev hostname), the region in the name so one
 * service placed near two regions is two scripts. A name that does not fit is
 * shortened deterministically, with a hash of the whole name.
 */
export async function workersScriptName(name: string, region: string): Promise<string> {
  const wanted = `${name}-${region.replace(/:/g, "-")}`;
  const clean = wanted
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (clean === wanted && clean.length <= MAX_SCRIPT_NAME) return clean;
  const hash = (await sha256Text(`${name}\n${region}`)).slice(0, 8);
  return `${clean.slice(0, MAX_SCRIPT_NAME - 9).replace(/-+$/, "")}-${hash}`;
}

/**
 * The version alias for a release: a letter, then ten hex digits of the
 * release id's hash (aliases are lowercase letters, digits and dashes,
 * starting with a letter).
 */
export async function workersAlias(releaseId: string): Promise<string> {
  return `r${(await sha256Text(releaseId)).slice(0, 10)}`;
}

/** `workers/tag` holds at most 100 bytes; a release id that does not fit is hashed. */
async function releaseTag(releaseId: string): Promise<string> {
  return new TextEncoder().encode(releaseId).length <= 100 && /^[\w.:-]+$/.test(releaseId)
    ? releaseId
    : `sha256-${await sha256Text(releaseId)}`;
}

const RELEASE_MARK = "release:";
const releaseMessage = (releaseId: string) => `Infrawrench Hosting ${RELEASE_MARK}${releaseId}`;
const releaseOf = (message: string | undefined) =>
  message?.includes(RELEASE_MARK)
    ? message.slice(message.indexOf(RELEASE_MARK) + RELEASE_MARK.length)
    : null;

/**
 * Script tags are plain strings (at most 8 per script, no `,`, `&` or `:`),
 * so each hosting tag is `<prefix><value>`.
 * https://developers.cloudflare.com/workers/configuration/tags/
 */
const TAG_PREFIXES: Readonly<Record<string, string>> = {
  [DEPLOY_TAG]: "iwh-org-",
  [DEPLOY_PROJECT_TAG]: "iwh-project-",
  [DEPLOY_ENVIRONMENT_TAG]: "iwh-env-",
};
const REGION_TAG_PREFIX = "iwh-region-";
const OUR_TAG = /^iwh-/;
const tagSafe = (value: string) => value.replace(/[,&:\s]/g, "-");

function scriptTags(spec: DeploySpec): string[] {
  const tags: string[] = [];
  for (const [key, prefix] of Object.entries(TAG_PREFIXES)) {
    const value = spec.tags[key];
    if (value) tags.push(`${prefix}${tagSafe(value)}`);
  }
  tags.push(`${REGION_TAG_PREFIX}${tagSafe(spec.region)}`);
  return tags;
}

/** The hosting tags back as `DEPLOY_*` keys, and the region. */
function readScriptTags(tags: readonly string[]): {
  tags: Record<string, string>;
  region: string | null;
} {
  const out: Record<string, string> = {};
  let region: string | null = null;
  for (const tag of tags) {
    for (const [key, prefix] of Object.entries(TAG_PREFIXES)) {
      if (tag.startsWith(prefix)) out[key] = tag.slice(prefix.length);
    }
    if (tag.startsWith(REGION_TAG_PREFIX)) {
      const safe = tag.slice(REGION_TAG_PREFIX.length);
      region = WORKERS_REGIONS.find((r) => tagSafe(r.id) === safe)?.id ?? null;
    }
  }
  return { tags: out, region };
}

// ---------------------------------------------------------------------------
// Small reads
// ---------------------------------------------------------------------------

const enc = encodeURIComponent;
const scriptPath = (account: string, script: string) =>
  `/accounts/${enc(account)}/workers/scripts/${enc(script)}`;

const isMissing = (err: unknown) => err instanceof WorkersApiError && err.status === 404;
const isRefused = (err: unknown) =>
  err instanceof WorkersApiError &&
  (err.status === 401 || err.status === 403 || err.codes.includes(10000));

const pause = (calls: WorkersDeployCalls, ms: number) =>
  calls.sleep ? calls.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms));

/** A script's settings, or null when there is no such script. */
async function scriptSettings(
  calls: WorkersDeployCalls,
  account: string,
  script: string,
): Promise<{ tags: string[] } | null> {
  try {
    // GET /accounts/{account_id}/workers/scripts/{script_name}/script-settings: the
    // script's own settings, tags included. (`/settings` is per version, and
    // writing it makes a new version.)
    const settings = await calls.api<{ tags?: string[] | null }>(
      "GET",
      `${scriptPath(account, script)}/script-settings`,
    );
    return { tags: settings?.tags ?? [] };
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/** The account's workers.dev subdomain, or null when it has not chosen one. */
async function accountSubdomain(
  calls: WorkersDeployCalls,
  account: string,
): Promise<string | null> {
  try {
    // GET /accounts/{account_id}/workers/subdomain -> { subdomain }
    const answer = await calls.api<{ subdomain?: string }>(
      "GET",
      `/accounts/${enc(account)}/workers/subdomain`,
    );
    return answer?.subdomain || null;
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

interface VersionItem {
  id: string;
  number?: number;
  metadata?: { created_on?: string; hasPreview?: boolean; has_preview?: boolean };
  annotations?: Record<string, string>;
}

/**
 * The newest versions of a script, newest first.
 * GET /accounts/{account_id}/workers/scripts/{script_name}/versions -> { items }
 */
async function listVersions(
  calls: WorkersDeployCalls,
  account: string,
  script: string,
): Promise<VersionItem[]> {
  const answer = await calls.api<{ items?: VersionItem[] }>(
    "GET",
    `${scriptPath(account, script)}/versions?page=1&per_page=100`,
  );
  return answer?.items ?? [];
}

/** One version, with its annotations and preview flag. */
async function getVersion(
  calls: WorkersDeployCalls,
  account: string,
  script: string,
  id: string,
): Promise<VersionItem> {
  return calls.api<VersionItem>("GET", `${scriptPath(account, script)}/versions/${enc(id)}`);
}

const hasPreview = (v: VersionItem) => v.metadata?.hasPreview ?? v.metadata?.has_preview;

/**
 * The version an earlier deploy of `releaseId` uploaded, or null. The list's
 * items carry their annotations; when Cloudflare leaves them off, the newest
 * few are read one by one, which is where a repeated deploy's version is.
 */
async function findReleaseVersion(
  calls: WorkersDeployCalls,
  account: string,
  script: string,
  tag: string,
): Promise<VersionItem | null> {
  const items = await listVersions(calls, account, script);
  const listed = items.find((v) => v.annotations?.["workers/tag"] === tag);
  if (listed) return getVersion(calls, account, script, listed.id);
  if (items.some((v) => v.annotations)) return null;
  for (const item of items.slice(0, 10)) {
    const version = await getVersion(calls, account, script, item.id);
    if (version.annotations?.["workers/tag"] === tag) return version;
  }
  return null;
}

interface Deployment {
  id?: string;
  created_on?: string;
  versions?: { version_id: string; percentage: number }[];
}

/**
 * The script's current deployment, or null.
 * GET /accounts/{account_id}/workers/scripts/{script_name}/deployments -> { deployments }
 */
async function latestDeployment(
  calls: WorkersDeployCalls,
  account: string,
  script: string,
): Promise<Deployment | null> {
  const answer = await calls.api<{ deployments?: Deployment[] }>(
    "GET",
    `${scriptPath(account, script)}/deployments`,
  );
  let latest: Deployment | null = null;
  for (const d of answer?.deployments ?? []) {
    if (!latest || (d.created_on ?? "") > (latest.created_on ?? "")) latest = d;
  }
  return latest;
}

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

const WRITE_PERMISSION = {
  permission: "Workers Scripts Write",
  label: "Account · Workers Scripts: Edit, to upload and deploy the service's Worker",
};
const ACCOUNT_PERMISSION = {
  permission: "Account Settings Read",
  label: "Account · Account Settings: Read, to find the account the Worker goes in",
};

/**
 * Whether the connection can host services on Workers, with no writes: the
 * account resolves, it has a workers.dev subdomain (every version's preview
 * URL is on it), and the token may read its Workers. Cloudflare does not say
 * which permission groups a token holds, so write access is only known from
 * the first deploy; a read refusal names the permission that covers both.
 */
export async function workersPreflight(
  calls: WorkersDeployCalls,
  target: string,
  region?: string,
): Promise<DeployPreflightResult> {
  const result: DeployPreflightResult = { ok: true, missing: [], problems: [], enabledRegions: [] };
  if (target !== WORKERS_TARGET) {
    return { ...result, ok: false, problems: [`Cloudflare has no deploy target "${target}".`] };
  }
  if (region && !WORKERS_REGIONS.some((r) => r.id === region)) {
    result.problems.push(`"${region}" is not a Workers placement region.`);
  }
  let account: string;
  try {
    account = await calls.accountId();
  } catch {
    return {
      ...result,
      ok: false,
      missing: [ACCOUNT_PERMISSION],
      problems: result.problems,
    };
  }
  try {
    await calls.api("GET", `/accounts/${enc(account)}/workers/scripts`);
  } catch (err) {
    if (!isRefused(err)) throw err;
    result.missing.push(WRITE_PERMISSION);
  }
  if (result.missing.length === 0) {
    try {
      if ((await accountSubdomain(calls, account)) === null) {
        result.problems.push(
          "This Cloudflare account has no workers.dev subdomain yet. Open Workers & Pages in the Cloudflare dashboard once to choose one; every release is reached on it.",
        );
      }
    } catch (err) {
      if (!isRefused(err)) throw err;
      result.missing.push(WRITE_PERMISSION);
    }
  }
  result.ok = result.missing.length === 0 && result.problems.length === 0;
  return result;
}

// ---------------------------------------------------------------------------
// Reading the build
// ---------------------------------------------------------------------------

/** What a worker bundle's `iw-worker.json` says (server-core `hosting/build.ts`). */
interface WorkerMeta {
  main_module: string;
  compatibility_date: string;
  compatibility_flags: string[];
  /** `not_found_handling = "single-page-application"` in the app's own config. */
  assets_spa: boolean;
  /** The binding the app reads its assets through; `ASSETS` when the build does not say. */
  assets_binding: string | null;
  html_handling: string | null;
}

interface WorkerModule {
  name: string;
  type: string;
  content: Uint8Array;
}

interface AssetFile {
  /** With a leading slash, as the upload manifest keys it. */
  path: string;
  content: Uint8Array;
}

interface Bundle {
  meta: WorkerMeta;
  modules: WorkerModule[];
  assets: AssetFile[];
}

/**
 * The content type of each module part, from Wrangler's upload form
 * (the Workers Script Upload API's multipart parts).
 * https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/
 */
function moduleContentType(name: string): string {
  if (/\.m?js$/.test(name)) return "application/javascript+module";
  if (name.endsWith(".cjs")) return "application/javascript";
  if (name.endsWith(".wasm")) return "application/wasm";
  if (name.endsWith(".map")) return "application/source-map";
  if (/\.(txt|html|sql|md)$/.test(name)) return "text/plain";
  return "application/octet-stream";
}

/** Static assets: 25 MiB a file and 100,000 files a version on the Paid plan. */
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const MAX_ASSET_FILES = 100_000;
/** Environment variables: 128 on Paid (64 on Free), 5 KB each. */
const MAX_VARIABLES = 128;
const MAX_VARIABLE_BYTES = 5 * 1024;

const HTML_HANDLING = new Set([
  "auto-trailing-slash",
  "force-trailing-slash",
  "drop-trailing-slash",
  "none",
]);

async function downloadArtifact(calls: WorkersDeployCalls, spec: DeploySpec): Promise<Uint8Array> {
  const bytes = await calls.download(spec.artifact.url);
  if (bytes.length !== spec.artifact.sizeBytes) {
    throw new Error(
      `The artifact is ${bytes.length} bytes, not the ${spec.artifact.sizeBytes} the build recorded`,
    );
  }
  if ((await sha256Hex(bytes)) !== spec.artifact.sha256.replace(/^sha256:/, "").toLowerCase()) {
    throw new Error("The artifact does not match the build's SHA-256");
  }
  return bytes;
}

/** Read and check a worker bundle, before anything is written. */
export async function readWorkerBundle(bytes: Uint8Array): Promise<Bundle> {
  const files = await readTarGz(bytes);
  const metaFile = files.get("iw-worker.json");
  if (!metaFile) throw new Error("The Workers build has no iw-worker.json");
  const raw = JSON.parse(new TextDecoder().decode(metaFile)) as Record<string, unknown>;
  const str = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : null);
  const meta: WorkerMeta = {
    main_module: str("main_module") ?? "index.js",
    compatibility_date: str("compatibility_date") ?? "2026-11-01",
    compatibility_flags: Array.isArray(raw["compatibility_flags"])
      ? raw["compatibility_flags"].filter((f): f is string => typeof f === "string")
      : [],
    assets_spa: raw["assets_spa"] === true,
    assets_binding: str("assets_binding"),
    html_handling: str("html_handling"),
  };
  const modules: WorkerModule[] = [];
  const assets: AssetFile[] = [];
  for (const [path, content] of files) {
    if (path.startsWith("worker/") && path.length > "worker/".length) {
      const name = path.slice("worker/".length);
      modules.push({ name, type: moduleContentType(name), content });
    } else if (path.startsWith("assets/") && path.length > "assets/".length) {
      if (content.length > MAX_ASSET_BYTES) {
        throw new Error(`${path} is over the 25 MiB Workers allow for one static asset`);
      }
      assets.push({ path: `/${path.slice("assets/".length)}`, content });
    }
  }
  if (!modules.some((m) => m.name === meta.main_module)) {
    throw new Error(`The Workers build has no ${meta.main_module}, which iw-worker.json names`);
  }
  if (assets.length > MAX_ASSET_FILES) {
    throw new Error(`The build has ${assets.length} static assets; Workers take at most 100,000`);
  }
  return { meta, modules, assets };
}

/**
 * The service's variables as bindings. Every one is `secret_text`: the host
 * resolves secrets and plain values into one map, so which were secret is no
 * longer known here, and a secret must never show as plain text in the
 * dashboard.
 */
export function workersBindings(
  spec: DeploySpec,
  assetsBinding: string | null,
): { type: string; name: string; text?: string }[] {
  const entries = Object.entries(spec.env);
  if (entries.length > MAX_VARIABLES) {
    throw new Error(`The service has ${entries.length} variables; a Worker takes at most 128`);
  }
  const bindings: { type: string; name: string; text?: string }[] = [];
  for (const [name, text] of entries) {
    if (name === assetsBinding) {
      throw new Error(`${name} is the Worker's static assets binding; rename the variable`);
    }
    if (new TextEncoder().encode(text).length > MAX_VARIABLE_BYTES) {
      throw new Error(`${name} is over the 5 KB a Worker variable can hold`);
    }
    bindings.push({ type: "secret_text", name, text });
  }
  if (assetsBinding) bindings.push({ type: "assets", name: assetsBinding });
  return bindings;
}

// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------

/** A Worker answering 503 until a release is promoted: the script's first upload. */
const PLACEHOLDER_MODULE = "iw-placeholder.mjs";
const PLACEHOLDER_SOURCE = `export default {
  fetch() {
    return new Response("Infrawrench Hosting: no release is promoted yet", { status: 503 });
  },
};
`;

function moduleForm(metadata: object, modules: readonly WorkerModule[]): FormData {
  const form = new FormData();
  form.set("metadata", JSON.stringify(metadata));
  for (const m of modules) {
    form.set(m.name, new File([m.content as BlobPart], m.name, { type: m.type }), m.name);
  }
  return form;
}

/**
 * Create the script. The Script Upload API is the only call that creates a
 * Worker, and it deploys what it uploads at once, so the first upload is a
 * placeholder and every release goes in as a version after it.
 * PUT /accounts/{account_id}/workers/scripts/{script_name}
 */
async function createScript(
  calls: WorkersDeployCalls,
  account: string,
  script: string,
  tags: readonly string[],
): Promise<void> {
  await calls.api(
    "PUT",
    scriptPath(account, script),
    moduleForm({ main_module: PLACEHOLDER_MODULE, compatibility_date: "2026-11-01", tags }, [
      {
        name: PLACEHOLDER_MODULE,
        type: "application/javascript+module",
        content: new TextEncoder().encode(PLACEHOLDER_SOURCE),
      },
    ]),
  );
}

/**
 * Turn the script's workers.dev route and its preview URLs on: the router
 * reaches every release on its preview URL.
 * GET|POST /accounts/{account_id}/workers/scripts/{script_name}/subdomain
 */
async function ensurePreviews(
  calls: WorkersDeployCalls,
  account: string,
  script: string,
): Promise<void> {
  const path = `${scriptPath(account, script)}/subdomain`;
  const state = await calls.api<{ enabled?: boolean; previews_enabled?: boolean }>("GET", path);
  if (state?.enabled && state?.previews_enabled) return;
  await calls.api("POST", path, { enabled: true, previews_enabled: true });
}

/** A file's content type for the asset store; `application/null` when none is known, as Wrangler sends. */
const ASSET_TYPES: Readonly<Record<string, string>> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "application/javascript",
  mjs: "application/javascript",
  json: "application/json",
  map: "application/json",
  webmanifest: "application/manifest+json",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  pdf: "application/pdf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};

const extensionOf = (path: string) => {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : "";
};

/**
 * Upload a version's static assets and answer the completion token its
 * metadata carries. Cloudflare answers the files it does not already hold, in
 * buckets; an asset it holds is never sent again.
 * https://developers.cloudflare.com/workers/static-assets/direct-upload/
 */
export async function uploadAssets(
  calls: WorkersDeployCalls,
  account: string,
  script: string,
  assets: readonly AssetFile[],
): Promise<string> {
  const byHash = new Map<string, { base64: string; type: string }>();
  const manifest: Record<string, { hash: string; size: number }> = {};
  for (const file of assets) {
    const base64 = bytesToBase64(file.content);
    const extension = extensionOf(file.path);
    // The documented hash: SHA-256 of the base64 content and the extension, 32 hex digits.
    const hash = (await sha256Text(base64 + extension)).slice(0, 32);
    manifest[file.path] = { hash, size: file.content.length };
    byHash.set(hash, { base64, type: ASSET_TYPES[extension.toLowerCase()] ?? "application/null" });
  }
  const session = await calls.api<{ jwt?: string; buckets?: string[][] }>(
    "POST",
    `${scriptPath(account, script)}/assets-upload-session`,
    { manifest },
  );
  if (!session?.jwt) throw new Error("Cloudflare started no assets upload session");
  let completion: string | null = null;
  for (const bucket of session.buckets ?? []) {
    const form = new FormData();
    for (const hash of bucket) {
      const file = byHash.get(hash);
      if (!file)
        throw new Error(`Cloudflare asked for an asset this build does not have (${hash})`);
      form.set(hash, new File([file.base64], hash, { type: file.type }), hash);
    }
    const answer = await calls.api<{ jwt?: string } | null>(
      "POST",
      `/accounts/${enc(account)}/workers/assets/upload?base64=true`,
      form,
      session.jwt,
    );
    if (answer?.jwt) completion = answer.jwt;
  }
  // With nothing to send, the session's own token completes it.
  if ((session.buckets ?? []).length === 0) return session.jwt;
  if (!completion) throw new Error("Cloudflare did not complete the assets upload");
  return completion;
}

// ---------------------------------------------------------------------------
// The handle
// ---------------------------------------------------------------------------

const versionHandle = (input: {
  account: string;
  script: string;
  subdomain: string;
  alias: string;
  region: string;
  releaseId: string | null;
  version: VersionItem;
}): DeployedVersion => ({
  id: `${input.account}/${input.script}`,
  version: input.version.id,
  region: input.region,
  label: `workers ${input.script}${input.version.number ? ` v${input.version.number}` : ""}`,
  data: {
    accountId: input.account,
    script: input.script,
    subdomain: input.subdomain,
    alias: input.alias,
    ...(input.releaseId ? { releaseId: input.releaseId } : {}),
    ...(input.version.number ? { number: String(input.version.number) } : {}),
  },
});

const handleField = (version: DeployedVersion, key: string): string => {
  const value = version.data?.[key];
  if (!value) throw new Error(`${version.label} has no ${key}; it was not deployed by this plugin`);
  return value;
};

const previewOrigin = (alias: string, script: string, subdomain: string) =>
  `https://${alias}-${script}.${subdomain}.workers.dev`;

const NO_PREVIEW =
  "Cloudflare made no preview URL for this version (Workers that define a Durable Object get none), and the router reaches each release on its preview URL. Host the Durable Object in a Worker of its own and bind to it.";

// ---------------------------------------------------------------------------
// Deploy
// ---------------------------------------------------------------------------

async function healthCheck(calls: WorkersDeployCalls, origin: string, path: string): Promise<void> {
  // A new preview URL can take a few seconds to answer everywhere.
  let status = 0;
  let failure = "";
  for (let attempt = 0; attempt < 10; attempt++) {
    if (attempt > 0) await pause(calls, 3000);
    try {
      status = await calls.probe(`${origin}${path.startsWith("/") ? path : `/${path}`}`);
      failure = "";
    } catch (err) {
      status = 0;
      failure = err instanceof Error ? err.message : String(err);
    }
    if (status >= 200 && status < 300) return;
  }
  throw new Error(
    `The new version did not pass its health check on ${path}: ${failure || `status ${status}`}`,
  );
}

/**
 * Upload one release's build as a new Worker version, without deploying it.
 * Idempotent: a version whose `workers/tag` names `spec.releaseId` is returned
 * as it is, with nothing written. Refuses a script Infrawrench Hosting did not
 * make, or one another organization's hosting made.
 */
export async function workersDeployVersion(
  calls: WorkersDeployCalls,
  spec: DeploySpec,
): Promise<DeployedVersion> {
  if (spec.target !== WORKERS_TARGET) {
    throw new Error(`Cloudflare has no deploy target "${spec.target}"`);
  }
  if (spec.artifact.kind !== "worker-bundle") {
    throw new Error(`Workers take a worker bundle, not a ${spec.artifact.kind}`);
  }
  if (!WORKERS_REGIONS.some((r) => r.id === spec.region)) {
    throw new Error(`"${spec.region}" is not a Workers placement region`);
  }
  const organization = spec.tags[DEPLOY_TAG];
  if (!organization) throw new Error(`A hosted deploy carries the ${DEPLOY_TAG} tag`);

  const account = await calls.accountId();
  const script = await workersScriptName(spec.name, spec.region);
  const alias = await workersAlias(spec.releaseId);
  const tag = await releaseTag(spec.releaseId);
  const wantTags = scriptTags(spec);

  const existing = await scriptSettings(calls, account, script);
  if (existing) {
    const orgTag = existing.tags.find((t) => t.startsWith(TAG_PREFIXES[DEPLOY_TAG]!));
    if (!orgTag) {
      throw new Error(
        `The Worker ${script} was not made by Infrawrench Hosting; it is left as it is`,
      );
    }
    if (orgTag !== `${TAG_PREFIXES[DEPLOY_TAG]}${tagSafe(organization)}`) {
      throw new Error(`The Worker ${script} belongs to another organization's hosting`);
    }
    const found = await findReleaseVersion(calls, account, script, tag);
    if (found) {
      if (hasPreview(found) === false) throw new Error(NO_PREVIEW);
      const subdomain = await accountSubdomain(calls, account);
      if (!subdomain) throw new Error("This Cloudflare account has no workers.dev subdomain");
      return versionHandle({
        account,
        script,
        subdomain,
        alias,
        region: spec.region,
        releaseId: spec.releaseId,
        version: found,
      });
    }
  }

  // Everything that can refuse the build is checked before the first write.
  const bundle = await readWorkerBundle(await downloadArtifact(calls, spec));
  const assetsBinding = bundle.assets.length > 0 ? (bundle.meta.assets_binding ?? "ASSETS") : null;
  const bindings = workersBindings(spec, assetsBinding);
  const subdomain = await accountSubdomain(calls, account);
  if (!subdomain) {
    throw new Error(
      "This Cloudflare account has no workers.dev subdomain yet. Open Workers & Pages in the Cloudflare dashboard once to choose one.",
    );
  }

  if (!existing) {
    await createScript(calls, account, script, wantTags);
  } else {
    // Keep tags someone added in the dashboard; replace only ours.
    const kept = existing.tags.filter((t) => !OUR_TAG.test(t));
    const tags = [...wantTags, ...kept].slice(0, 8);
    if (tags.join(",") !== existing.tags.join(",")) {
      // PATCH /accounts/{account_id}/workers/scripts/{script_name}/script-settings
      await calls.api("PATCH", `${scriptPath(account, script)}/script-settings`, { tags });
    }
  }
  await ensurePreviews(calls, account, script);

  const assetsJwt =
    bundle.assets.length > 0 ? await uploadAssets(calls, account, script, bundle.assets) : null;
  const htmlHandling =
    bundle.meta.html_handling && HTML_HANDLING.has(bundle.meta.html_handling)
      ? bundle.meta.html_handling
      : "auto-trailing-slash";

  // POST /accounts/{account_id}/workers/scripts/{script_name}/versions (multipart)
  // https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/versions/methods/create/
  const metadata = {
    main_module: bundle.meta.main_module,
    compatibility_date: bundle.meta.compatibility_date,
    compatibility_flags: bundle.meta.compatibility_flags,
    bindings,
    placement: { region: spec.region },
    annotations: {
      "workers/message": releaseMessage(spec.releaseId),
      "workers/tag": tag,
      "workers/alias": alias,
    },
    ...(assetsJwt
      ? {
          assets: {
            jwt: assetsJwt,
            config: {
              html_handling: htmlHandling,
              not_found_handling: bundle.meta.assets_spa ? "single-page-application" : "none",
            },
          },
        }
      : {}),
  };
  const uploaded = await calls.api<VersionItem>(
    "POST",
    `${scriptPath(account, script)}/versions`,
    moduleForm(metadata, bundle.modules),
  );
  if (!uploaded?.id) throw new Error(`Cloudflare uploaded ${script} without a version id`);
  if (hasPreview(uploaded) === false) throw new Error(NO_PREVIEW);

  if (spec.healthCheckPath) {
    await healthCheck(calls, previewOrigin(alias, script, subdomain), spec.healthCheckPath);
  }
  return versionHandle({
    account,
    script,
    subdomain,
    alias,
    region: spec.region,
    releaseId: spec.releaseId,
    version: uploaded,
  });
}

/**
 * The router calls a version on its alias preview URL, which serves that
 * version whatever is deployed, so every retained release stays reachable
 * beside the promoted one. Preview URLs are public, like the script's own
 * workers.dev URL: anyone who learns one reaches the app without the router.
 */
export function workersInvokeDetails(version: DeployedVersion): DeployInvokeDetails {
  return {
    protocol: "http",
    origin: previewOrigin(
      handleField(version, "alias"),
      handleField(version, "script"),
      handleField(version, "subdomain"),
    ),
    hostHeader: null,
  };
}

/**
 * Deploy `version` to 100% of the script's traffic, for its own workers.dev
 * URL and any routes the user gave it. Nothing is written when it already is.
 * POST /accounts/{account_id}/workers/scripts/{script_name}/deployments
 */
export async function workersPromote(
  calls: WorkersDeployCalls,
  version: DeployedVersion,
): Promise<void> {
  const account = handleField(version, "accountId");
  const script = handleField(version, "script");
  const current = await latestDeployment(calls, account, script);
  const served = current?.versions ?? [];
  if (
    served.length === 1 &&
    served[0]!.version_id === version.version &&
    served[0]!.percentage === 100
  ) {
    return;
  }
  const releaseId = version.data?.["releaseId"];
  await calls.api("POST", `${scriptPath(account, script)}/deployments`, {
    strategy: "percentage",
    versions: [{ version_id: version.version, percentage: 100 }],
    annotations: {
      "workers/message": releaseId
        ? `Infrawrench Hosting promoted ${RELEASE_MARK}${releaseId}`
        : "Infrawrench Hosting promoted",
    },
  });
}

/**
 * Nothing to remove: Workers versions cannot be deleted (the Versions API has
 * no delete, and Cloudflare keeps the newest 100 and anything deployed), so a
 * pruned release stays until it ages out, unserved by the router. This never
 * touches what a deployment references, and succeeds whether or not the
 * version is still there.
 */
export async function workersPrune(
  _calls: WorkersDeployCalls,
  _version: DeployedVersion,
): Promise<void> {}

/**
 * What hosting deployed in the account: for every script carrying the tag (in
 * `regions`, when given), the versions its current deployment serves. Only
 * those: versions cannot be deleted, so listing every retained one would have
 * the reaper "prune" the same hundred no-ops on every pass; the deployed ones
 * are what a script left behind by a failed teardown still serves.
 * GET /accounts/{account_id}/workers/scripts -> [{ id, tags }]
 */
export async function workersListTagged(
  calls: WorkersDeployCalls,
  tagKey: string,
  regions: readonly string[],
): Promise<DeployTaggedVersion[]> {
  const prefix = TAG_PREFIXES[tagKey];
  if (!prefix) return [];
  const account = await calls.accountId();
  const scripts =
    (await calls.api<{ id?: string; tags?: string[] | null }[]>(
      "GET",
      `/accounts/${enc(account)}/workers/scripts`,
    )) ?? [];
  const out: DeployTaggedVersion[] = [];
  let subdomain: string | null | undefined;
  for (const item of scripts) {
    const tags = item.tags ?? [];
    if (!item.id || !tags.some((t) => t.startsWith(prefix))) continue;
    const read = readScriptTags(tags);
    if (!read.region || (regions.length > 0 && !regions.includes(read.region))) continue;
    subdomain ??= await accountSubdomain(calls, account);
    const deployment = await latestDeployment(calls, account, item.id);
    for (const served of deployment?.versions ?? []) {
      const version = await getVersion(calls, account, item.id, served.version_id);
      const releaseId = releaseOf(version.annotations?.["workers/message"]);
      // The placeholder is not a release.
      if (!releaseId) continue;
      out.push({
        handle: versionHandle({
          account,
          script: item.id,
          subdomain: subdomain ?? "",
          alias: await workersAlias(releaseId),
          region: read.region,
          releaseId,
          version,
        }),
        tags: { ...read.tags, [DEPLOY_RELEASE_TAG]: releaseId },
        ...(version.metadata?.created_on ? { createdAt: version.metadata.created_on } : {}),
      });
    }
  }
  return out;
}

/**
 * Remove a service: delete its script, every version with it. Succeeds when
 * it is gone already; refuses a script hosting did not make. Not forced, so a
 * Worker of the user's that binds to this one stops the delete with
 * Cloudflare's own explanation rather than losing its binding.
 * DELETE /accounts/{account_id}/workers/scripts/{script_name}
 */
export async function workersTeardown(
  calls: WorkersDeployCalls,
  target: string,
  region: string,
  deployName: string,
): Promise<void> {
  if (target !== WORKERS_TARGET) throw new Error(`Cloudflare has no deploy target "${target}"`);
  const account = await calls.accountId();
  const script = await workersScriptName(deployName, region);
  const existing = await scriptSettings(calls, account, script);
  if (!existing) return;
  if (!existing.tags.some((t) => t.startsWith(TAG_PREFIXES[DEPLOY_TAG]!))) {
    throw new Error(
      `The Worker ${script} was not made by Infrawrench Hosting; it is left as it is`,
    );
  }
  try {
    await calls.api("DELETE", scriptPath(account, script));
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
}
