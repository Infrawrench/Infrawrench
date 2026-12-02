/**
 * Hosting's deploy target in a connected Google Cloud project: Cloud Run
 * (`manifest.deployTarget`, plugin-base `deploy-target.ts`).
 *
 * Each hosted service is one Cloud Run service, named from the deterministic
 * deploy name, and each release is one revision of it named from the release
 * id, so a repeated deploy finds what the first made. A release's image goes
 * to an Artifact Registry repository the plugin keeps in the region
 * (`iw-hosting`). A new revision gets no traffic, only a tag, which gives it a
 * URL of its own; promoting moves all traffic to it and keeps the other tags,
 * so two releases serve at once while a client still holds the old one.
 *
 * The service keeps Cloud Run's invoker check on. The router reaches a
 * revision's tagged URL with a Google ID token minted for one service
 * account per connection that holds `roles/run.invoker` on hosted services
 * and nothing else; the connection holds only "Service Account OpenID Connect
 * Identity Token Creator" on that account. Revisions run as a second
 * service account with no roles, never as the project's default one (which
 * usually holds Editor).
 *
 * **Verified against Google's Discovery documents and docs, 2026-12-02.**
 * Cloud Run Admin v2 (`run.googleapis.com/$discovery/rest?version=v2`):
 * services create/get/patch/delete and get/setIamPolicy, revisions
 * get/list/delete, all long-running operations; `v1/projects/{p}/locations`
 * for the regions. Artifact Registry v1 repositories, packages and versions.
 * IAM v1 service accounts with get/setIamPolicy. IAM Credentials v1
 * `generateIdToken`. Limits and behaviour cited where they are used.
 *
 * Everything Google is reached through {@link GcpDeployCalls}, so tests run on
 * a fake with no network; the client binds it to the connection's key.
 */
import { GCP_REGIONS } from "./regions.js";
import {
  DEPLOY_RELEASE_TAG,
  DEPLOY_TAG,
  deploySha256Hex,
  readOciImageLayout,
  verifiedArtifact,
  type CiMissingPermission,
  type DeployInvokeDetails,
  type DeployPreflightResult,
  type DeployRouterCredentials,
  type DeploySpec,
  type DeployTaggedVersion,
  type DeployTargetDeclaration,
  type DeployedVersion,
  type OciLayoutImage,
  type RegistryPushTarget,
} from "@infrawrench/plugin-base";

import {
  errorText,
  isApiDisabled,
  labelKey,
  labelsOf,
  missingOnProject,
  parseTags,
  statusOf,
  unlessApiDisabled,
} from "./ci-shared.js";

// ---------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------

export const CLOUD_RUN_TARGET = "cloud-run";

/**
 * Memory sizes offered in a service's settings. The second generation
 * execution environment needs at least 512 MiB; a revision gets 32 GiB at
 * most, with 8 vCPUs.
 * https://docs.cloud.google.com/run/docs/configuring/services/memory-limits
 */
const CLOUD_RUN_MEMORY_OPTIONS_MB = [512, 1024, 2048, 4096, 8192, 16384, 24576, 32768];

/**
 * Limits from Cloud Run's quotas page
 * (https://docs.cloud.google.com/run/quotas, read 2026-12-02): a request runs
 * for at most 60 minutes, and its body is at most 32 MiB over HTTP/1, which
 * is what the router speaks. Responses stream, and WebSockets are supported
 * (they live as long as the request timeout).
 */
export const GCP_DEPLOY_TARGET = {
  targets: [
    {
      id: CLOUD_RUN_TARGET,
      label: "Google Cloud Run",
      accepts: ["container-image"],
      invoke: "bearer-http",
      limits: {
        websockets: true,
        streaming: true,
        maxRequestBodyBytes: 32 * 1024 * 1024,
        maxDurationSeconds: 3600,
      },
      typicalDeploySeconds: 90,
      memoryOptionsMb: CLOUD_RUN_MEMORY_OPTIONS_MB,
      regions: GCP_REGIONS,
    },
  ],
  helpLink: {
    label: "Grant these permissions to the service account",
    url: "https://console.cloud.google.com/iam-admin/iam",
  },
} as const satisfies DeployTargetDeclaration;

// ---------------------------------------------------------------------------
// What a deploy calls Google through
// ---------------------------------------------------------------------------

export type GcpDeployMethod = "GET" | "POST" | "PATCH" | "DELETE";

export interface GcpDeployCalls {
  project: string;
  /** The connection's own service account. */
  clientEmail: string;
  /**
   * One authenticated JSON call. A non-2xx throws an error carrying `status`
   * (and `apiDisabled` when the API is switched off in the project).
   */
  call<T>(method: GcpDeployMethod, url: string, body?: unknown): Promise<T>;
  /** An access token for the connection, for Artifact Registry's Docker API. */
  accessToken(): Promise<string>;
  /** GET a URL that carries its own authority (the build artifact). */
  download(url: string): Promise<Uint8Array>;
  /** Push an image (plugin-base `pushOciImage` over the host transport). */
  pushImage(target: RegistryPushTarget, image: OciLayoutImage): Promise<{ digest: string }>;
  /** Waits between polls; a test passes one that does not. */
  sleep?(ms: number): Promise<void>;
  /** The clock, for a test. */
  now?(): number;
}

const enc = encodeURIComponent;
const pause = (calls: GcpDeployCalls, ms: number) =>
  calls.sleep ? calls.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms));
const nowOf = (calls: GcpDeployCalls) => (calls.now ? calls.now() : Date.now());

const RUN = "https://run.googleapis.com/v2";
const locationPath = (project: string, region: string) =>
  `projects/${enc(project)}/locations/${enc(region)}`;
const serviceUrl = (project: string, region: string, service: string) =>
  `${RUN}/${locationPath(project, region)}/services/${enc(service)}`;
const revisionUrl = (project: string, region: string, service: string, revision: string) =>
  `${serviceUrl(project, region, service)}/revisions/${enc(revision)}`;

const AR = "https://artifactregistry.googleapis.com/v1";
export const AR_REPOSITORY = "iw-hosting";
const repositoryUrl = (project: string, region: string) =>
  `${AR}/${locationPath(project, region)}/repositories/${AR_REPOSITORY}`;

const IAM = "https://iam.googleapis.com/v1";
const accountUrl = (project: string, email: string) =>
  `${IAM}/projects/${enc(project)}/serviceAccounts/${enc(email)}`;

/** Exact tags as JSON, since labels cannot hold every tag as it was sent. */
const TAGS_ANNOTATION = "infrawrench.com/hosting-tags";
/** The exact release id on its revision (a label would lowercase it). */
const RELEASE_ANNOTATION = "infrawrench.com/hosting-release";
const DEPLOY_LABEL = labelKey(DEPLOY_TAG);

const isMissing = (err: unknown) => statusOf(err) === 404;

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const sha = async (text: string) => deploySha256Hex(new TextEncoder().encode(text));

/**
 * The service name. Cloud Run's are lowercase letters, digits and hyphens,
 * starting with a letter, and a traffic tag plus the service name may be at
 * most 46 characters (the tagged URL is one DNS label); the tag takes 10, so
 * the name gets 36. Anything else is made to fit, deterministically, with a
 * hash of the whole name so two long names never meet.
 */
export async function cloudRunServiceName(name: string): Promise<string> {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "");
  if (clean === name && clean.length > 0 && clean.length <= 36) return clean;
  const head = clean.slice(0, 27).replace(/-+$/, "") || "iw";
  return `${head}-${(await sha(name)).slice(0, 8)}`;
}

/**
 * A release's tag (`r` and nine hex digits) and revision name: a revision's
 * name has to start with the service's and a hyphen, and is at most 63.
 * https://docs.cloud.google.com/run/docs/managing/revisions
 */
export async function releaseNames(
  service: string,
  releaseId: string,
): Promise<{ tag: string; revision: string }> {
  const tag = `r${(await sha(releaseId)).slice(0, 9)}`;
  return { tag, revision: `${service}-${tag}` };
}

/** A service account's address, including a domain-scoped project's (`example.com:proj`). */
export function accountEmail(id: string, project: string): string {
  const colon = project.indexOf(":");
  return colon > 0
    ? `${id}@${project.slice(colon + 1)}.${project.slice(0, colon)}.iam.gserviceaccount.com`
    : `${id}@${project}.iam.gserviceaccount.com`;
}

/** Revisions run as this account. It has no roles: grant it what the app needs, nothing more. */
export const RUNTIME_ACCOUNT_ID = "iw-hosting-run";

/** The router's account, one per connection, so two keys never share it. */
export async function invokerAccountId(clientEmail: string): Promise<string> {
  return `iw-router-${(await sha(clientEmail)).slice(0, 12)}`;
}

/** Artifact Registry's Docker path: a domain-scoped project is `example.com/proj` there. */
const imageRepository = (project: string, service: string) =>
  `${project.replace(":", "/")}/${AR_REPOSITORY}/${service}`;
const registryHost = (region: string) => `${region}-docker.pkg.dev`;

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

const need = (permission: string, label: string): CiMissingPermission => ({ permission, label });

/** Every permission a hosted deploy uses, with what it is for. */
export const CLOUD_RUN_DEPLOY_PERMISSIONS = [
  need("run.services.create", "Create the service"),
  need("run.services.get", "Find the service a deploy made"),
  need("run.services.update", "Add a release's revision and move traffic"),
  need("run.services.delete", "Tear the service down"),
  need("run.services.list", "Find what hosting left behind"),
  need("run.services.getIamPolicy", "Read who may invoke the service"),
  need("run.services.setIamPolicy", "Let the router's account invoke the service"),
  need("run.revisions.get", "Find a release's revision again"),
  need("run.revisions.list", "List a service's releases"),
  need("run.revisions.delete", "Prune old releases"),
  need("run.operations.get", "Wait for a change to finish"),
  need("run.locations.list", "List the regions Cloud Run serves"),
  need("artifactregistry.repositories.create", "Create the image repository once per region"),
  need("artifactregistry.repositories.get", "Find the image repository"),
  need("artifactregistry.repositories.uploadArtifacts", "Push a release's image"),
  need("artifactregistry.repositories.deleteArtifacts", "Remove a pruned release's image"),
  need("artifactregistry.versions.delete", "Remove a pruned release's image"),
  need("artifactregistry.packages.delete", "Remove a service's images on teardown"),
  need("iam.serviceAccounts.get", "Find the accounts hosting made"),
  need("iam.serviceAccounts.create", "Make the runtime and router accounts, with no roles, once"),
  need("iam.serviceAccounts.delete", "Remove those accounts on teardown"),
  need("iam.serviceAccounts.actAs", "Run revisions as the runtime account"),
  need("iam.serviceAccounts.getIamPolicy", "Read who may use the router's account"),
  need("iam.serviceAccounts.setIamPolicy", "Let this connection mint the router's tokens"),
] as const;

/** The regions Cloud Run serves in the project. */
async function cloudRunRegions(calls: GcpDeployCalls): Promise<string[]> {
  const out: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const answer = await calls.call<{
      locations?: { locationId?: string }[];
      nextPageToken?: string;
    }>(
      "GET",
      `https://run.googleapis.com/v1/projects/${enc(calls.project)}/locations?pageSize=200${pageToken ? `&pageToken=${enc(pageToken)}` : ""}`,
    );
    for (const l of answer.locations ?? []) if (l.locationId) out.push(l.locationId);
    pageToken = answer.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

/** A read whose failure only matters when it says the API is off. */
async function probe(problems: string[], read: () => Promise<unknown>): Promise<void> {
  try {
    await read();
  } catch (err) {
    if (isApiDisabled(err) && !problems.includes(errorText(err))) problems.push(errorText(err));
  }
}

/**
 * Whether this connection can deploy to Cloud Run in `region`, without side
 * effects: the project-level permission check (`testIamPermissions`), the
 * regions Cloud Run serves, and a read against each API a deploy uses, so a
 * switched-off API is named before a deploy meets it.
 */
export async function cloudRunPreflight(
  calls: GcpDeployCalls,
  target: string,
  region?: string,
): Promise<DeployPreflightResult> {
  if (target !== CLOUD_RUN_TARGET) {
    return {
      ok: false,
      missing: [],
      problems: [`Google Cloud has no deploy target "${target}"`],
      enabledRegions: [],
    };
  }
  const problems: string[] = [];
  const shared = { call: calls.call.bind(calls), project: calls.project };
  const missing = await unlessApiDisabled(problems, [] as CiMissingPermission[], () =>
    missingOnProject(shared, CLOUD_RUN_DEPLOY_PERMISSIONS),
  );

  let regions: string[] = [];
  try {
    regions = await cloudRunRegions(calls);
  } catch (err) {
    if (isApiDisabled(err)) problems.push(errorText(err));
    else if (statusOf(err) !== 403) throw err;
  }
  if (region && regions.length > 0 && !regions.includes(region)) {
    problems.push(`Cloud Run does not serve ${region}; choose another region`);
  }
  const where = region ?? regions[0];
  if (where) {
    await probe(problems, () => calls.call("GET", repositoryUrl(calls.project, where)));
  }
  await probe(problems, () =>
    calls.call("GET", accountUrl(calls.project, accountEmail(RUNTIME_ACCOUNT_ID, calls.project))),
  );
  // A token request for an account that may not exist: a 404 or 403 says the
  // API is on, which is all this asks.
  const invoker = accountEmail(await invokerAccountId(calls.clientEmail), calls.project);
  await probe(problems, () =>
    calls.call(
      "POST",
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${enc(invoker)}:generateIdToken`,
      { audience: "https://preflight.invalid" },
    ),
  );

  return {
    ok: missing.length === 0 && problems.length === 0,
    missing,
    problems,
    enabledRegions: regions,
  };
}

// ---------------------------------------------------------------------------
// Long-running operations
// ---------------------------------------------------------------------------

interface Operation {
  name?: string;
  done?: boolean;
  error?: { code?: number; message?: string };
  response?: unknown;
}

/** Ten minutes: a revision's image pull and startup probe take most of it. */
const OPERATION_DEADLINE_MS = 10 * 60_000;

/** Poll a long-running operation (`GET v2/{name}` on its API) until it is done. */
async function waitOperation(
  calls: GcpDeployCalls,
  base: string,
  op: Operation,
  what: string,
): Promise<unknown> {
  const started = nowOf(calls);
  let current = op;
  while (!current.done) {
    if (!current.name) throw new Error(`Google answered ${what} without an operation to follow`);
    if (nowOf(calls) - started > OPERATION_DEADLINE_MS) {
      throw new Error(`${what} did not finish within ten minutes`);
    }
    await pause(calls, 2000);
    current = await calls.call<Operation>("GET", `${base}/${current.name}`);
  }
  if (current.error) {
    throw new Error(`${what} failed: ${current.error.message ?? `code ${current.error.code}`}`);
  }
  return current.response;
}

const waitRun = (calls: GcpDeployCalls, op: Operation, what: string) =>
  waitOperation(calls, RUN, op, what);

// ---------------------------------------------------------------------------
// Service accounts and IAM
// ---------------------------------------------------------------------------

interface Policy {
  bindings?: { role?: string; members?: string[]; condition?: unknown }[];
  etag?: string;
  version?: number;
}

/** Make a service account when it is missing; answers whether it was just made. */
async function ensureAccount(
  calls: GcpDeployCalls,
  id: string,
  displayName: string,
  description: string,
): Promise<{ email: string; created: boolean }> {
  const email = accountEmail(id, calls.project);
  try {
    await calls.call("GET", accountUrl(calls.project, email));
    return { email, created: false };
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
  try {
    await calls.call("POST", `${IAM}/projects/${enc(calls.project)}/serviceAccounts`, {
      accountId: id,
      serviceAccount: { displayName, description },
    });
    return { email, created: true };
  } catch (err) {
    if (statusOf(err) === 409) return { email, created: false };
    throw err;
  }
}

/** `policy` with `member` added to `role`'s unconditional binding, or null when it is there. */
export function withMember(policy: Policy, role: string, member: string): Policy | null {
  const bindings = [...(policy.bindings ?? [])];
  const at = bindings.findIndex((b) => b.role === role && !b.condition);
  if (at >= 0 && (bindings[at]!.members ?? []).includes(member)) return null;
  if (at >= 0)
    bindings[at] = { ...bindings[at], members: [...(bindings[at]!.members ?? []), member] };
  else bindings.push({ role, members: [member] });
  return { ...policy, bindings };
}

/**
 * Add one binding through read-modify-write with the policy's etag, retrying
 * when another writer got there first (409/412 or Google's ABORTED).
 */
async function ensureBinding(
  calls: GcpDeployCalls,
  resourceUrl: string,
  readMethod: "GET" | "POST",
  role: string,
  member: string,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const policy = await calls.call<Policy>(
      readMethod,
      `${resourceUrl}:getIamPolicy`,
      readMethod === "POST" ? {} : undefined,
    );
    const next = withMember(policy, role, member);
    if (!next) return;
    try {
      await calls.call("POST", `${resourceUrl}:setIamPolicy`, { policy: next });
      return;
    } catch (err) {
      const raced = statusOf(err) === 409 || statusOf(err) === 412;
      if (!raced || attempt >= 4) throw err;
    }
  }
}

const RUNTIME_DESCRIPTION =
  "Infrawrench Hosting runs Cloud Run revisions as this account. It has no roles: grant it only what your app needs.";
const INVOKER_DESCRIPTION =
  "Infrawrench Hosting's router reaches hosted Cloud Run services as this account. It may only invoke them: do not grant it anything else.";

/**
 * The router's account for this connection, with the connection allowed to
 * mint its ID tokens (on the account only, never on the project).
 */
async function ensureInvoker(calls: GcpDeployCalls): Promise<{ email: string; created: boolean }> {
  const invoker = await ensureAccount(
    calls,
    await invokerAccountId(calls.clientEmail),
    "Infrawrench Hosting router",
    INVOKER_DESCRIPTION,
  );
  await retryWhileNew(calls, invoker.created, () =>
    ensureBinding(
      calls,
      accountUrl(calls.project, invoker.email),
      "POST",
      "roles/iam.serviceAccountOpenIdTokenCreator",
      `serviceAccount:${calls.clientEmail}`,
    ),
  );
  return invoker;
}

/** A service account takes up to a minute after it is made before IAM and Cloud Run know it. */
async function retryWhileNew<T>(
  calls: GcpDeployCalls,
  fresh: boolean,
  run: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      const status = statusOf(err);
      const settling = fresh && attempt < 8 && (status === 400 || status === 403 || status === 404);
      if (!settling) throw err;
      await pause(calls, 8000);
    }
  }
}

// ---------------------------------------------------------------------------
// Services and revisions
// ---------------------------------------------------------------------------

interface TrafficTarget {
  type?: string;
  revision?: string;
  percent?: number;
  tag?: string;
}

interface Condition {
  type?: string;
  state?: string;
  message?: string;
}

export interface RunService {
  name?: string;
  uri?: string;
  etag?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  template?: Record<string, unknown>;
  traffic?: TrafficTarget[];
  trafficStatuses?: (TrafficTarget & { uri?: string })[];
  latestReadyRevision?: string;
  createTime?: string;
  [field: string]: unknown;
}

interface Revision {
  name?: string;
  createTime?: string;
  annotations?: Record<string, string>;
  conditions?: Condition[];
  containers?: { image?: string }[];
  labels?: Record<string, string>;
}

const REVISION_TARGET = "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION";
const LATEST_TARGET = "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST";
const shortName = (full: string | undefined) => full?.split("/").pop() ?? "";

async function getService(
  calls: GcpDeployCalls,
  region: string,
  service: string,
): Promise<RunService | null> {
  try {
    return await calls.call<RunService>("GET", serviceUrl(calls.project, region, service));
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

async function getRevision(
  calls: GcpDeployCalls,
  region: string,
  service: string,
  revision: string,
): Promise<Revision | null> {
  try {
    return await calls.call<Revision>("GET", revisionUrl(calls.project, region, service, revision));
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

async function listRevisions(
  calls: GcpDeployCalls,
  region: string,
  service: string,
): Promise<Revision[]> {
  const out: Revision[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 50; page++) {
    const answer = await calls.call<{ revisions?: Revision[]; nextPageToken?: string }>(
      "GET",
      `${serviceUrl(calls.project, region, service)}/revisions?pageSize=100${pageToken ? `&pageToken=${enc(pageToken)}` : ""}`,
    );
    out.push(...(answer.revisions ?? []));
    pageToken = answer.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

const readyState = (revision: Revision) =>
  revision.conditions?.find((c) => c.type === "Ready")?.state;

const isOurs = (service: RunService) => service.labels?.[DEPLOY_LABEL] !== undefined;

/** Whether `revision` takes a share of traffic, by what is asked or what is served. */
const serves = (service: RunService, revision: string) =>
  [...(service.traffic ?? []), ...(service.trafficStatuses ?? [])].some(
    (t) =>
      (t.percent ?? 0) > 0 &&
      (t.revision === revision ||
        (t.type === LATEST_TARGET && shortName(service.latestReadyRevision) === revision)),
  );

/**
 * Replace a service's traffic (and optionally its template), with the etag,
 * and wait. Retries from a fresh read when another writer moved it first.
 */
async function updateService(
  calls: GcpDeployCalls,
  region: string,
  service: string,
  change: (current: RunService) => Partial<RunService> | null,
  what: string,
): Promise<RunService | null> {
  for (let attempt = 0; ; attempt++) {
    const current = await getService(calls, region, service);
    if (!current) return null;
    const patch = change(current);
    if (!patch) return current;
    try {
      const op = await calls.call<Operation>("PATCH", serviceUrl(calls.project, region, service), {
        ...current,
        ...patch,
      });
      await waitRun(calls, op, what);
      return await getService(calls, region, service);
    } catch (err) {
      const raced = statusOf(err) === 409 || statusOf(err) === 412;
      if (!raced || attempt >= 4) throw err;
    }
  }
}

/**
 * The traffic to keep when a revision is added or promoted: each pinned
 * revision that still exists, tags kept. A `LATEST` entry becomes a pin on
 * the revision it serves now, or a new template would take its traffic.
 */
function keptTraffic(service: RunService, existing: ReadonlySet<string>): TrafficTarget[] {
  const out: TrafficTarget[] = [];
  for (const t of service.traffic ?? []) {
    const revision = t.type === LATEST_TARGET ? shortName(service.latestReadyRevision) : t.revision;
    if (!revision || !existing.has(revision)) continue;
    if ((t.percent ?? 0) === 0 && !t.tag) continue;
    out.push({
      type: REVISION_TARGET,
      revision,
      percent: t.percent ?? 0,
      ...(t.tag ? { tag: t.tag } : {}),
    });
  }
  return out;
}

/** Cloud Run sets these itself (the container runtime contract) and refuses them. */
const RESERVED_VARIABLES = new Set(["PORT", "K_SERVICE", "K_REVISION", "K_CONFIGURATION"]);

/**
 * The container's variables. Keys may not be empty, hold `=` or start
 * `X_GOOGLE_`; at most 1000 of them, each at most 32 KiB.
 * https://docs.cloud.google.com/run/docs/configuring/services/environment-variables
 */
export function containerEnv(spec: DeploySpec): { name: string; value: string }[] {
  const entries = Object.entries(spec.env);
  const reserved = entries.map(([k]) => k).filter((k) => RESERVED_VARIABLES.has(k));
  if (reserved.length > 0) {
    throw new Error(
      `Cloud Run sets ${reserved.join(", ")} itself; remove them from the service's variables`,
    );
  }
  const invalid = entries
    .map(([k]) => k)
    .filter((k) => k === "" || k.includes("=") || k.startsWith("X_GOOGLE_"));
  if (invalid.length > 0) {
    throw new Error(`Cloud Run refuses the variable names ${invalid.join(", ")}`);
  }
  if (entries.length > 1000) throw new Error("Cloud Run holds at most 1000 variables");
  const long = entries.filter(([, v]) => v.length > 32 * 1024).map(([k]) => k);
  if (long.length > 0) {
    throw new Error(`Cloud Run holds at most 32 KiB per variable; ${long.join(", ")} is longer`);
  }
  return entries.map(([name, value]) => ({ name, value }));
}

/** vCPUs for a memory size: 1 up to 4 GiB, 2 to 8, 4 to 16, 6 to 24, 8 to 32. */
export function cpuFor(memoryMb: number): string {
  if (memoryMb <= 4096) return "1";
  if (memoryMb <= 8192) return "2";
  if (memoryMb <= 16384) return "4";
  if (memoryMb <= 24576) return "6";
  return "8";
}

/** The image's own start command, when it has one. */
function imageStarts(image: OciLayoutImage): boolean {
  const config = image.config["config"] as { Entrypoint?: unknown; Cmd?: unknown } | undefined;
  const set = (v: unknown) => Array.isArray(v) && v.length > 0;
  return set(config?.Entrypoint) || set(config?.Cmd);
}

function revisionTemplate(
  spec: DeploySpec,
  revision: string,
  imageRef: string,
  runtimeAccount: string,
  start: string | null,
): Record<string, unknown> {
  const port = spec.port ?? 8080;
  return {
    revision,
    labels: labelsOf({ ...spec.tags, [DEPLOY_RELEASE_TAG]: spec.releaseId }),
    annotations: { [RELEASE_ANNOTATION]: spec.releaseId },
    serviceAccount: runtimeAccount,
    executionEnvironment: "EXECUTION_ENVIRONMENT_GEN2",
    timeout: `${spec.timeoutSeconds}s`,
    containers: [
      {
        image: imageRef,
        ports: [{ containerPort: port }],
        env: containerEnv(spec),
        resources: { limits: { cpu: cpuFor(spec.memoryMb), memory: `${spec.memoryMb}Mi` } },
        ...(start ? { command: ["/bin/sh", "-c", start] } : {}),
        // A revision that never answers its health check never becomes
        // ready, so the deploy fails before it can be promoted. Two minutes.
        ...(spec.healthCheckPath
          ? {
              startupProbe: {
                httpGet: { path: spec.healthCheckPath, port },
                periodSeconds: 5,
                timeoutSeconds: 4,
                failureThreshold: 24,
              },
            }
          : {}),
      },
    ],
  };
}

async function ensureRepository(
  calls: GcpDeployCalls,
  region: string,
  tags: Readonly<Record<string, string>>,
): Promise<void> {
  const url = repositoryUrl(calls.project, region);
  try {
    const repo = await calls.call<{ labels?: Record<string, string> }>("GET", url);
    if (repo.labels?.[DEPLOY_LABEL] === undefined) {
      throw new Error(
        `An Artifact Registry repository named ${AR_REPOSITORY} already exists in ${region} and was not made by Infrawrench Hosting`,
      );
    }
    return;
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
  try {
    const op = await calls.call<Operation>(
      "POST",
      `${AR}/${locationPath(calls.project, region)}/repositories?repositoryId=${AR_REPOSITORY}`,
      {
        format: "DOCKER",
        description: "Images of services Infrawrench Hosting runs on Cloud Run",
        labels: { [DEPLOY_LABEL]: labelsOf(tags)[DEPLOY_LABEL] ?? "" },
      },
    );
    await waitOperation(calls, AR, op, "Creating the image repository");
  } catch (err) {
    if (statusOf(err) !== 409) throw err;
  }
}

/** Remove a just-failed revision so the same release can be deployed again. */
async function removeRevision(
  calls: GcpDeployCalls,
  region: string,
  service: string,
  revision: string,
): Promise<void> {
  try {
    const op = await calls.call<Operation>(
      "DELETE",
      revisionUrl(calls.project, region, service, revision),
    );
    await waitRun(calls, op, `Deleting ${revision}`);
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
}

function handleOf(
  calls: GcpDeployCalls,
  region: string,
  service: RunService,
  serviceName: string,
  names: { tag: string; revision: string },
  data: Record<string, string>,
): DeployedVersion {
  const tagged = service.trafficStatuses?.find((t) => t.tag === names.tag)?.uri;
  if (!tagged || !service.uri) {
    throw new Error(`Cloud Run did not give ${names.revision} a URL of its own`);
  }
  return {
    id: `projects/${calls.project}/locations/${region}/services/${serviceName}`,
    version: names.revision,
    region,
    label: `cloud-run ${names.revision}`,
    data: {
      service: serviceName,
      tag: names.tag,
      uri: tagged,
      serviceUri: service.uri,
      ...data,
    },
  };
}

/**
 * Put one release into Cloud Run as a revision of the service with no
 * traffic and its own tag. The first release creates the service, which then
 * serves it: a service always sends all its traffic somewhere.
 */
export async function cloudRunDeployVersion(
  calls: GcpDeployCalls,
  spec: DeploySpec,
): Promise<DeployedVersion> {
  if (spec.target !== CLOUD_RUN_TARGET) {
    throw new Error(`Google Cloud has no deploy target "${spec.target}"`);
  }
  if (spec.artifact.kind !== "container-image") {
    throw new Error("Cloud Run runs container images; this build made something else");
  }
  if (!Number.isInteger(spec.memoryMb) || spec.memoryMb < 512 || spec.memoryMb > 32768) {
    throw new Error("A Cloud Run revision has between 512 MiB and 32 GiB of memory");
  }
  if (
    !Number.isInteger(spec.timeoutSeconds) ||
    spec.timeoutSeconds < 1 ||
    spec.timeoutSeconds > 3600
  ) {
    throw new Error("A Cloud Run request runs for at most 3600 seconds");
  }
  // Refuses variables Cloud Run would, before anything is uploaded.
  containerEnv(spec);
  const region = spec.region;
  const serviceName = await cloudRunServiceName(spec.name);
  const names = await releaseNames(serviceName, spec.releaseId);

  let existing = await getService(calls, region, serviceName);
  if (existing && !isOurs(existing)) {
    throw new Error(
      `A Cloud Run service named ${serviceName} already exists in ${region} and was not made by Infrawrench Hosting`,
    );
  }

  if (existing) {
    const found = await getRevision(calls, region, serviceName, names.revision);
    if (found) {
      const state = readyState(found);
      if (state === "CONDITION_SUCCEEDED") {
        return finish(calls, region, serviceName, names, spec.releaseId, found);
      }
      if (state !== "CONDITION_FAILED") {
        throw new Error(`${names.revision} is still starting; deploy the release again shortly`);
      }
      await removeRevision(calls, region, serviceName, names.revision);
    }
  }

  const bytes = await verifiedArtifact(await calls.download(spec.artifact.url), spec.artifact);
  const image = await readOciImageLayout(bytes, ["linux/amd64"], "Cloud Run");
  await ensureRepository(calls, region, spec.tags);
  const repository = imageRepository(calls.project, serviceName);
  const { digest } = await calls.pushImage(
    {
      registry: registryHost(region),
      repository,
      tag: names.tag,
      // https://docs.cloud.google.com/artifact-registry/docs/docker/authentication#token
      username: "oauth2accesstoken",
      password: await calls.accessToken(),
    },
    image,
  );
  const imageRef = `${registryHost(region)}/${repository}@${digest}`;

  const runtime = await ensureAccount(
    calls,
    RUNTIME_ACCOUNT_ID,
    "Infrawrench Hosting services",
    RUNTIME_DESCRIPTION,
  );
  await ensureInvoker(calls);
  const template = revisionTemplate(
    spec,
    names.revision,
    imageRef,
    runtime.email,
    spec.start && !imageStarts(image) ? spec.start : null,
  );
  const labels = labelsOf(spec.tags);
  const annotations = { [TAGS_ANNOTATION]: JSON.stringify(spec.tags) };

  if (!existing) {
    try {
      const op = await retryWhileNew(calls, runtime.created, () =>
        calls.call<Operation>(
          "POST",
          `${RUN}/${locationPath(calls.project, region)}/services?serviceId=${enc(serviceName)}`,
          {
            labels,
            annotations,
            ingress: "INGRESS_TRAFFIC_ALL",
            template,
            traffic: [
              { type: REVISION_TARGET, revision: names.revision, percent: 100, tag: names.tag },
            ],
          },
        ),
      );
      await waitRun(calls, op, `Creating ${serviceName}`);
    } catch (err) {
      // Made by a deploy running at the same time: add the revision to it.
      if (statusOf(err) !== 409) throw err;
      existing = await getService(calls, region, serviceName);
      if (!existing) throw err;
    }
  }
  if (existing) {
    const revisions = new Set(
      (await listRevisions(calls, region, serviceName)).map((r) => shortName(r.name)),
    );
    await retryWhileNew(calls, runtime.created, () =>
      updateService(
        calls,
        region,
        serviceName,
        (current) => ({
          labels: { ...current.labels, ...labels },
          annotations: { ...current.annotations, ...annotations },
          template,
          traffic: [
            ...keptTraffic(current, revisions).filter((t) => t.tag !== names.tag),
            { type: REVISION_TARGET, revision: names.revision, percent: 0, tag: names.tag },
          ],
        }),
        `Adding ${names.revision} to ${serviceName}`,
      ),
    );
  }
  const made = await getRevision(calls, region, serviceName, names.revision);
  if (!made || readyState(made) !== "CONDITION_SUCCEEDED") {
    const why = made?.conditions?.find((c) => c.type === "Ready")?.message;
    throw new Error(`${names.revision} did not become ready${why ? `: ${why}` : ""}`);
  }
  return finish(calls, region, serviceName, names, spec.releaseId, made);
}

/** The invoker binding, the tag in the traffic list, and the handle. */
async function finish(
  calls: GcpDeployCalls,
  region: string,
  serviceName: string,
  names: { tag: string; revision: string },
  releaseId: string,
  revision: Revision,
): Promise<DeployedVersion> {
  const invoker = await ensureInvoker(calls);
  await retryWhileNew(calls, invoker.created, () =>
    ensureBinding(
      calls,
      serviceUrl(calls.project, region, serviceName),
      "GET",
      "roles/run.invoker",
      `serviceAccount:${invoker.email}`,
    ),
  );
  const service = await updateService(
    calls,
    region,
    serviceName,
    (current) =>
      (current.traffic ?? []).some((t) => t.tag === names.tag && t.revision === names.revision)
        ? null
        : {
            traffic: [
              ...(current.traffic ?? []).filter((t) => t.tag !== names.tag),
              { type: REVISION_TARGET, revision: names.revision, percent: 0, tag: names.tag },
            ],
          },
    `Tagging ${names.revision}`,
  );
  if (!service) throw new Error(`${serviceName} is gone from ${region}`);
  const image = revision.containers?.[0]?.image;
  return handleOf(calls, region, service, serviceName, names, {
    releaseId,
    invoker: invoker.email,
    ...(image ? { image } : {}),
  });
}

const serviceOf = (version: DeployedVersion) => version.data?.["service"] ?? shortName(version.id);

export function cloudRunInvokeDetails(version: DeployedVersion): DeployInvokeDetails {
  const uri = version.data?.["uri"];
  if (!uri) throw new Error(`${version.label} has no URL of its own; deploy the release again`);
  return {
    protocol: "bearer-http",
    endpoint: new URL(uri).origin,
    // Cloud Run reads the token here when it is present and passes the app's
    // own Authorization header through untouched.
    // https://docs.cloud.google.com/run/docs/authenticating/service-to-service
    tokenHeader: "x-serverless-authorization",
  };
}

/** Send all of the service's traffic to `version`, keeping every tag. */
export async function cloudRunPromote(
  calls: GcpDeployCalls,
  version: DeployedVersion,
): Promise<void> {
  const service = serviceOf(version);
  const tag = version.data?.["tag"];
  const done = await updateService(
    calls,
    version.region,
    service,
    (current) => {
      const traffic = current.traffic ?? [];
      const only = traffic.filter((t) => (t.percent ?? 0) > 0);
      if (only.length === 1 && only[0]!.revision === version.version && only[0]!.percent === 100) {
        return null;
      }
      return {
        traffic: [
          ...traffic
            .filter((t) => t.type !== LATEST_TARGET && t.revision !== version.version && t.tag)
            .map((t) => ({ ...t, percent: 0 })),
          {
            type: REVISION_TARGET,
            revision: version.version,
            percent: 100,
            ...(tag ? { tag } : {}),
          },
        ],
      };
    },
    `Promoting ${version.version}`,
  );
  if (!done) throw new Error(`${service} is gone from ${version.region}; deploy again`);
}

/**
 * Delete one revision, its tag and its image. Refuses a revision that takes
 * any traffic; succeeds when it is already gone.
 */
export async function cloudRunPrune(
  calls: GcpDeployCalls,
  version: DeployedVersion,
): Promise<void> {
  const serviceName = serviceOf(version);
  const region = version.region;
  const service = await getService(calls, region, serviceName);
  if (service && serves(service, version.version)) {
    throw new Error(
      `${version.version} serves ${serviceName}'s traffic; promote another release first`,
    );
  }
  if (service) {
    // A tag left on a deleted revision can break later traffic changes, so
    // the tag goes first.
    // https://docs.cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration
    await updateService(
      calls,
      region,
      serviceName,
      (current) => {
        if (serves(current, version.version)) {
          throw new Error(
            `${version.version} serves ${serviceName}'s traffic; promote another release first`,
          );
        }
        return (current.traffic ?? []).some((t) => t.revision === version.version)
          ? { traffic: (current.traffic ?? []).filter((t) => t.revision !== version.version) }
          : null;
      },
      `Untagging ${version.version}`,
    );
    await removeRevision(calls, region, serviceName, version.version);
  }

  const image = version.data?.["image"];
  const digest = image?.split("@")[1];
  if (!digest) return;
  const remaining = service ? await listRevisions(calls, region, serviceName) : [];
  if (remaining.some((r) => r.containers?.some((c) => c.image === image))) return;
  try {
    const op = await calls.call<Operation>(
      "DELETE",
      `${repositoryUrl(calls.project, region)}/packages/${enc(serviceName)}/versions/${enc(digest)}?force=true`,
    );
    await waitOperation(calls, AR, op, "Deleting the release's image");
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
}

async function listHostedServices(
  calls: GcpDeployCalls,
  region: string,
  tagKey: string,
): Promise<RunService[]> {
  const key = labelKey(tagKey);
  const out: RunService[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 50; page++) {
    const answer = await calls.call<{ services?: RunService[]; nextPageToken?: string }>(
      "GET",
      `${RUN}/${locationPath(calls.project, region)}/services?pageSize=100${pageToken ? `&pageToken=${enc(pageToken)}` : ""}`,
    );
    for (const s of answer.services ?? []) if (s.labels?.[key] !== undefined) out.push(s);
    pageToken = answer.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

/** Every revision of every service carrying `tagKey`, in `regions`, for the reaper. */
export async function cloudRunListTagged(
  calls: GcpDeployCalls,
  tagKey: string,
  regions: readonly string[],
): Promise<DeployTaggedVersion[]> {
  const out: DeployTaggedVersion[] = [];
  for (const region of new Set(regions)) {
    let services: RunService[];
    try {
      services = await listHostedServices(calls, region, tagKey);
    } catch (err) {
      // A region Cloud Run does not serve, or the API switched off.
      if (isMissing(err) || isApiDisabled(err)) continue;
      throw err;
    }
    for (const service of services) {
      const serviceName = shortName(service.name);
      const tags = parseTags(service.annotations?.[TAGS_ANNOTATION]) ?? {};
      for (const revision of await listRevisions(calls, region, serviceName)) {
        const name = shortName(revision.name);
        const tag = name.startsWith(`${serviceName}-`) ? name.slice(serviceName.length + 1) : "";
        const status = service.trafficStatuses?.find((t) => t.revision === name && t.tag);
        const releaseId = revision.annotations?.[RELEASE_ANNOTATION];
        const image = revision.containers?.[0]?.image;
        out.push({
          handle: {
            id: `projects/${calls.project}/locations/${region}/services/${serviceName}`,
            version: name,
            region,
            label: `cloud-run ${name}`,
            data: {
              service: serviceName,
              ...(tag ? { tag } : {}),
              ...(status?.uri ? { uri: status.uri } : {}),
              ...(service.uri ? { serviceUri: service.uri } : {}),
              ...(image ? { image } : {}),
              ...(releaseId ? { releaseId } : {}),
            },
          },
          tags: { ...tags, ...(releaseId ? { [DEPLOY_RELEASE_TAG]: releaseId } : {}) },
          ...(revision.createTime ? { createdAt: revision.createTime } : {}),
        });
      }
    }
  }
  return out;
}

async function deleteAccount(calls: GcpDeployCalls, email: string): Promise<void> {
  try {
    await calls.call("DELETE", accountUrl(calls.project, email));
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
}

/**
 * Remove a service from `region`: the service with every revision, its
 * images, and the runtime and router accounts once no hosted service is left
 * in any region. Succeeds when it is all gone already.
 */
export async function cloudRunTeardown(
  calls: GcpDeployCalls,
  target: string,
  region: string,
  deployName: string,
): Promise<void> {
  if (target !== CLOUD_RUN_TARGET) throw new Error(`Google Cloud has no deploy target "${target}"`);
  const serviceName = await cloudRunServiceName(deployName);
  const existing = await getService(calls, region, serviceName);
  if (existing) {
    if (!isOurs(existing)) {
      throw new Error(
        `${serviceName} in ${region} was not made by Infrawrench Hosting; it is left as it is`,
      );
    }
    try {
      const op = await calls.call<Operation>(
        "DELETE",
        serviceUrl(calls.project, region, serviceName),
      );
      await waitRun(calls, op, `Deleting ${serviceName}`);
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }

  try {
    const op = await calls.call<Operation>(
      "DELETE",
      `${repositoryUrl(calls.project, region)}/packages/${enc(serviceName)}`,
    );
    await waitOperation(calls, AR, op, "Deleting the service's images");
  } catch (err) {
    if (!isMissing(err)) throw err;
  }

  let regions: string[];
  try {
    regions = await cloudRunRegions(calls);
  } catch {
    regions = [region];
  }
  for (const r of regions.length > 0 ? regions : [region]) {
    try {
      if ((await listHostedServices(calls, r, DEPLOY_TAG)).length > 0) return;
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  await deleteAccount(
    calls,
    accountEmail(await invokerAccountId(calls.clientEmail), calls.project),
  );
  await deleteAccount(calls, accountEmail(RUNTIME_ACCOUNT_ID, calls.project));
}

/** A JWT's `exp`, as an ISO time; null when it cannot be read. */
export function jwtExpiry(token: string): string | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === "number" ? new Date(exp * 1000).toISOString() : null;
  } catch {
    return null;
  }
}

/**
 * A Google ID token for the router's account with the service's URL as its
 * audience: Cloud Run checks `aud` against the service's URL even when a
 * tagged URL is called. It lasts an hour.
 * https://docs.cloud.google.com/run/docs/authenticating/service-to-service
 * https://docs.cloud.google.com/iam/docs/reference/credentials/rest/v1/projects.serviceAccounts/generateIdToken
 */
export async function cloudRunRouterCredentials(
  calls: GcpDeployCalls,
  version: DeployedVersion,
): Promise<DeployRouterCredentials> {
  const audience = version.data?.["serviceUri"];
  if (!audience) throw new Error(`${version.label} has no service URL; deploy the release again`);
  const invoker = await ensureInvoker(calls);
  // A new grant takes up to a minute or so to reach the token service.
  for (let attempt = 0; ; attempt++) {
    try {
      const answer = await calls.call<{ token?: string }>(
        "POST",
        `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${enc(invoker.email)}:generateIdToken`,
        { audience, includeEmail: true },
      );
      if (!answer.token) throw new Error("Google answered generateIdToken without a token");
      return {
        bearerToken: answer.token,
        expiresAt: jwtExpiry(answer.token) ?? new Date(nowOf(calls) + 3_600_000).toISOString(),
      };
    } catch (err) {
      const status = statusOf(err);
      if ((status !== 403 && status !== 404) || attempt >= 10) throw err;
      await pause(calls, 6000);
    }
  }
}
