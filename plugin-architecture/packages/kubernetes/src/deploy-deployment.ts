/**
 * Hosting's deploy target on a connected Kubernetes cluster: a Deployment per
 * release (`manifest.deployTarget`, plugin-base `deploy-target.ts`).
 *
 * Every project gets one namespace, `iw-<project>`, created labelled as
 * hosting's. Each release of a service is a Deployment, a Service and an
 * Ingress of its own, all labelled with the service and the release, so two
 * releases serve at once; the router reaches a release on its Ingress host,
 * `<release>.<domain>`. A stable Service named after the service selects the
 * promoted release, for clients inside the cluster that bypass the router.
 *
 * The build's image is an OCI layout file, which a cluster cannot pull, so the
 * plugin pushes it to the registry the connection picks (`hostingRegistry`),
 * with the credentials of that registry's pull secret on the cluster, and
 * copies the pull secret into the project's namespace.
 *
 * The router is a Cloudflare Worker: it reaches only public HTTPS hostnames
 * (a Worker cannot fetch an IP address, and the router refuses a non-HTTPS
 * origin), so a release is reachable only through an ingress controller that
 * serves `*.<domain>` (`hostingDomain`) with a certificate for it. Without
 * one there is no honest public path, and deploys refuse.
 *
 * Wire shapes verified against the Kubernetes API reference (v1.34),
 * https://kubernetes.io/docs/reference/kubernetes-api/, read 2026-12-02:
 * - `POST /api/v1/namespaces`, `GET|DELETE /api/v1/namespaces/{name}`.
 * - `POST /apis/apps/v1/namespaces/{ns}/deployments` (409 `AlreadyExists` for
 *   a name in use), `GET .../deployments/{name}` (`status.readyReplicas`,
 *   `status.conditions`), `DELETE` with `propagationPolicy: Background` so its
 *   ReplicaSets and pods go too; `GET /apis/apps/v1/deployments?labelSelector=`
 *   across namespaces.
 * - `POST /api/v1/namespaces/{ns}/services`; `PATCH .../services/{name}` with
 *   `application/merge-patch+json` replaces `spec.selector` as a whole map.
 * - `POST /apis/networking.k8s.io/v1/namespaces/{ns}/ingresses`: `rules[].host`,
 *   `http.paths[]` with `pathType: Prefix` and `backend.service.{name, port.number}`
 *   (a Service in the Ingress's own namespace); `tls[].hosts` with no
 *   `secretName` terminates TLS with the controller's default certificate.
 * - `POST /api/v1/namespaces/{ns}/secrets` of type `kubernetes.io/dockerconfigjson`
 *   (`data[".dockerconfigjson"]`); `GET /api/v1/secrets?fieldSelector=type=...`.
 * - `POST /apis/authorization.k8s.io/v1/selfsubjectaccessreviews`, with no
 *   namespace for a cluster-wide answer.
 */
import {
  DEPLOY_ENVIRONMENT_TAG,
  DEPLOY_PROJECT_TAG,
  DEPLOY_RELEASE_TAG,
  DEPLOY_TAG,
  type CredentialFieldOption,
  type DeployInvokeDetails,
  type DeployPreflightResult,
  type DeploySpec,
  type DeployTaggedVersion,
  type DeployTargetDeclaration,
  type DeployedVersion,
} from "@infrawrench/plugin-base";

import { sha256Hex, sha256Text } from "./deploy-archive.js";
import {
  dockerConfigCredentials,
  pushImage,
  readOciLayout,
  registryAuthorization,
  registryKey,
  type RegistryCredentials,
  type RegistryFetch,
} from "./deploy-image.js";

// ---------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------

export const DEPLOYMENT_TARGET = "deployment";

/**
 * Limits are the ingress controller's more than the cluster's. Each release's
 * Ingress carries ingress-nginx's annotations raising its defaults (a 1 MB body
 * and a 60 s read timeout) to a 100 MB body and an hour; another controller
 * reads its own settings. ingress-nginx and Traefik pass WebSockets and stream
 * responses without being asked.
 * https://kubernetes.github.io/ingress-nginx/user-guide/nginx-configuration/annotations/
 */
export const KUBERNETES_DEPLOY_TARGET = {
  targets: [
    {
      id: DEPLOYMENT_TARGET,
      label: "Kubernetes Deployment",
      accepts: ["container-image"],
      invoke: "http",
      limits: {
        websockets: true,
        streaming: true,
        maxRequestBodyBytes: 100_000_000,
        maxDurationSeconds: 3600,
      },
      typicalDeploySeconds: 90,
      memoryOptionsMb: [128, 256, 512, 1024, 2048, 4096, 8192, 16384],
    },
  ],
  helpLink: {
    label: "Grant these with a ClusterRole and ClusterRoleBinding",
    url: "https://kubernetes.io/docs/reference/access-authn-authz/rbac/#role-and-clusterrole",
  },
} as const satisfies DeployTargetDeclaration;

// ---------------------------------------------------------------------------
// What a deploy calls the cluster through
// ---------------------------------------------------------------------------

export interface KubernetesDeployCalls {
  /**
   * One Kubernetes API call with a JSON body; rejects with "K8s API error
   * <status> at ..." like `K8sFetcher`. `contentType` replaces
   * `application/json` (a merge patch).
   */
  k8s<T>(
    path: string,
    init?: { method?: string; body?: unknown; contentType?: string },
  ): Promise<T>;
  /** HTTP to a container registry and to a release's public host. */
  http: RegistryFetch;
  /** GET a URL that carries its own authority (the build artifact). */
  download(url: string): Promise<Uint8Array>;
  /** Waits between polls; a test passes one that does not. */
  sleep?(ms: number): Promise<void>;
}

/** The connection's hosting settings, from its credential fields. */
export interface KubernetesDeploySettings {
  /** `hostingRegistry`: `<namespace>/<secret>|<registry>/<path>`. */
  registry?: string | undefined;
  /** `hostingDomain`: `<domain>` or `<domain>|<ingress class>`. */
  domain?: string | undefined;
}

// ---------------------------------------------------------------------------
// Names and labels
// ---------------------------------------------------------------------------

export const MANAGED_BY_LABEL = "app.kubernetes.io/managed-by";
export const MANAGED_BY = "infrawrench-hosting";
const NAME_LABEL = "infrawrench.com/hosting-name";
const VERSION_LABEL = "infrawrench.com/hosting-version";
const RELEASE_LABEL = "infrawrench.com/hosting-release";
/** The `DEPLOY_*` tags as labels; the annotation keeps their values exactly. */
const TAG_LABELS: Readonly<Record<string, string>> = {
  [DEPLOY_TAG]: "infrawrench.com/hosting-org",
  [DEPLOY_PROJECT_TAG]: "infrawrench.com/hosting-project",
  [DEPLOY_ENVIRONMENT_TAG]: "infrawrench.com/hosting-environment",
};
export const TAGS_ANNOTATION = "infrawrench.com/hosting-tags";
const HOST_ANNOTATION = "infrawrench.com/hosting-host";
const REGION_ANNOTATION = "infrawrench.com/hosting-region";
const PULL_SECRET = "iw-hosting-registry";
const SERVICE_PORT = 80;

/** A label value: at most 63 characters, alphanumeric at both ends. */
function labelValue(value: string): string {
  const trim = (v: string) => v.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
  return trim(trim(value.replace(/[^A-Za-z0-9._-]+/g, "-")).slice(0, 63));
}

/** A DNS-1123 label of at most `max` characters, shortened deterministically with a hash. */
async function dnsLabel(value: string, max: number): Promise<string> {
  const clean = value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (clean === value && clean.length <= max && /^[a-z]/.test(clean)) return clean;
  const hash = (await sha256Text(value)).slice(0, 8);
  const head = clean.slice(0, max - 9).replace(/-+$/, "");
  return /^[a-z]/.test(head) ? `${head}-${hash}` : `x${head.slice(0, max - 10)}-${hash}`;
}

/** The project's namespace. */
export async function projectNamespace(projectId: string): Promise<string> {
  return dnsLabel(`iw-${projectId}`, 63);
}

/** The stable Service, and every object's name label, for a deploy name. 51 leaves room for `-r<10 hex>`. */
export async function serviceName(deployName: string): Promise<string> {
  return dnsLabel(deployName, 51);
}

/** A release's suffix: a letter and ten hex digits of the release id's hash. */
export async function releaseSuffix(releaseId: string): Promise<string> {
  return `r${(await sha256Text(releaseId)).slice(0, 10)}`;
}

function parseRegistry(value: string | undefined): {
  secretNamespace: string;
  secretName: string;
  host: string;
  path: string;
} | null {
  const match = /^([a-z0-9-]+)\/([a-z0-9.-]+)\|([^/\s|]+)(?:\/([^\s|]*))?$/.exec(
    value?.trim() ?? "",
  );
  if (!match) return null;
  return {
    secretNamespace: match[1]!,
    secretName: match[2]!,
    host: match[3]!.toLowerCase(),
    path: (match[4] ?? "").replace(/^\/+|\/+$/g, "").toLowerCase(),
  };
}

function parseDomain(
  value: string | undefined,
): { domain: string; ingressClass: string | null } | null {
  const [domain, ingressClass] = (value?.trim() ?? "").split("|");
  const clean = domain?.replace(/^\*\./, "").replace(/\.$/, "").toLowerCase() ?? "";
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(clean)) return null;
  return { domain: clean, ingressClass: ingressClass?.trim() || null };
}

const REGISTRY_MISSING =
  "Choose a container registry in this connection's Hosting registry setting: the cluster pulls each release's image from it.";
const DOMAIN_MISSING =
  "Choose a public domain in this connection's Hosting domain setting: each release is served at <release>.<domain> through your ingress controller, which needs a wildcard DNS record and a certificate for it.";

// ---------------------------------------------------------------------------
// Small reads
// ---------------------------------------------------------------------------

/** The HTTP status of a failed call, from `K8sFetcher`'s and the driver's message. */
export function statusOf(err: unknown): number | undefined {
  const match = /K8s API error (\d{3})/.exec(err instanceof Error ? err.message : String(err));
  return match ? Number(match[1]) : undefined;
}

const enc = encodeURIComponent;
const pause = (calls: KubernetesDeployCalls, ms: number) =>
  calls.sleep ? calls.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms));

interface Meta {
  name?: string;
  namespace?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  creationTimestamp?: string;
}
interface K8sObject {
  metadata?: Meta;
  spec?: Record<string, unknown>;
  status?: Record<string, unknown>;
  data?: Record<string, string>;
  type?: string;
}
interface K8sList<T = K8sObject> {
  items?: T[];
}

async function getOrNull<T>(calls: KubernetesDeployCalls, path: string): Promise<T | null> {
  try {
    return await calls.k8s<T>(path);
  } catch (err) {
    if (statusOf(err) === 404) return null;
    throw err;
  }
}

/** Create, treating 409 (a retry after a lost answer) as done. */
async function create(calls: KubernetesDeployCalls, path: string, body: object): Promise<void> {
  try {
    await calls.k8s(path, { method: "POST", body });
  } catch (err) {
    if (statusOf(err) !== 409) throw err;
  }
}

async function remove(calls: KubernetesDeployCalls, path: string): Promise<void> {
  try {
    await calls.k8s(`${path}?propagationPolicy=Background`, {
      method: "DELETE",
      body: { apiVersion: "v1", kind: "DeleteOptions", propagationPolicy: "Background" },
    });
  } catch (err) {
    if (statusOf(err) !== 404) throw err;
  }
}

const isOurs = (o: K8sObject | null | undefined) =>
  o?.metadata?.labels?.[MANAGED_BY_LABEL] === MANAGED_BY;

const paths = {
  namespace: (ns: string) => `/api/v1/namespaces/${enc(ns)}`,
  deployments: (ns: string) => `/apis/apps/v1/namespaces/${enc(ns)}/deployments`,
  services: (ns: string) => `/api/v1/namespaces/${enc(ns)}/services`,
  ingresses: (ns: string) => `/apis/networking.k8s.io/v1/namespaces/${enc(ns)}/ingresses`,
  secrets: (ns: string) => `/api/v1/namespaces/${enc(ns)}/secrets`,
};

/** The architecture most of the cluster's nodes run, `amd64` when it cannot tell. */
async function clusterArchitecture(calls: KubernetesDeployCalls): Promise<string> {
  try {
    const nodes =
      await calls.k8s<K8sList<{ status?: { nodeInfo?: { architecture?: string } } }>>(
        "/api/v1/nodes",
      );
    const counts = new Map<string, number>();
    for (const node of nodes.items ?? []) {
      const arch = node.status?.nodeInfo?.architecture;
      if (arch) counts.set(arch, (counts.get(arch) ?? 0) + 1);
    }
    let best = "amd64";
    let most = 0;
    for (const [arch, n] of counts) if (n > most) [best, most] = [arch, n];
    return best;
  } catch {
    return "amd64";
  }
}

/** The registry's credentials, from its pull secret on the cluster. */
async function registryCredentials(
  calls: KubernetesDeployCalls,
  registry: NonNullable<ReturnType<typeof parseRegistry>>,
): Promise<{ credentials: RegistryCredentials; dockerConfig: string }> {
  const secret = await getOrNull<K8sObject>(
    calls,
    `${paths.secrets(registry.secretNamespace)}/${enc(registry.secretName)}`,
  );
  if (!secret) {
    throw new Error(
      `The registry secret ${registry.secretNamespace}/${registry.secretName} is gone; pick the registry again in the connection's settings`,
    );
  }
  const dockerConfig = secret.data?.[".dockerconfigjson"];
  if (!dockerConfig) {
    throw new Error(`${registry.secretNamespace}/${registry.secretName} is not a registry secret`);
  }
  const credentials = dockerConfigCredentials(JSON.parse(atob(dockerConfig)), registry.host);
  if (!credentials) {
    throw new Error(
      `${registry.secretNamespace}/${registry.secretName} holds no username and password for ${registry.host}`,
    );
  }
  return { credentials, dockerConfig };
}

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

/** Everything a hosted deploy does, cluster-wide, with what it is for. */
export const DEPLOY_ACCESS: readonly {
  group: string;
  resource: string;
  verbs: readonly string[];
  label: string;
}[] = [
  {
    group: "",
    resource: "namespaces",
    verbs: ["get", "list", "create", "delete"],
    label: "Make and remove each project's namespace",
  },
  {
    group: "apps",
    resource: "deployments",
    verbs: ["get", "list", "create", "delete"],
    label: "Run each release",
  },
  {
    group: "",
    resource: "services",
    verbs: ["get", "list", "create", "patch", "delete"],
    label: "Address each release, and switch the stable Service on promote",
  },
  {
    group: "networking.k8s.io",
    resource: "ingresses",
    verbs: ["get", "list", "create", "delete"],
    label: "Expose each release to the router",
  },
  {
    group: "",
    resource: "secrets",
    verbs: ["get", "list", "create", "update", "delete"],
    label: "Read the registry's pull secret, and keep each release's variables",
  },
];

/**
 * Whether the connection can host services on the cluster, with no writes:
 * the settings are chosen, the connection holds every permission
 * (SelfSubjectAccessReview, cluster-wide since projects get namespaces of
 * their own), and the registry accepts the pull secret's credentials for a
 * push token (`GET /v2/` and its token service). Whether the credentials may
 * really push, and whether `*.<domain>` reaches the ingress controller, only a
 * deploy can tell.
 */
export async function deploymentPreflight(
  calls: KubernetesDeployCalls,
  settings: KubernetesDeploySettings,
  target: string,
): Promise<DeployPreflightResult> {
  if (target !== DEPLOYMENT_TARGET) {
    return {
      ok: false,
      missing: [],
      problems: [`Kubernetes has no deploy target "${target}".`],
      enabledRegions: [],
    };
  }
  const missing: DeployPreflightResult["missing"] = [];
  const problems: string[] = [];
  outer: for (const access of DEPLOY_ACCESS) {
    for (const verb of access.verbs) {
      try {
        const review = await calls.k8s<{ status?: { allowed?: boolean } }>(
          "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
          {
            method: "POST",
            body: {
              apiVersion: "authorization.k8s.io/v1",
              kind: "SelfSubjectAccessReview",
              spec: {
                resourceAttributes: { verb, group: access.group, resource: access.resource },
              },
            },
          },
        );
        if (!review.status?.allowed) {
          const resource = access.group ? `${access.resource}.${access.group}` : access.resource;
          missing.push({ permission: `${verb} ${resource} (cluster-wide)`, label: access.label });
        }
      } catch (err) {
        problems.push(
          `The cluster did not answer whether this connection may ${verb} ${access.resource}: ${err instanceof Error ? err.message : String(err)}`,
        );
        break outer;
      }
    }
  }
  const registry = parseRegistry(settings.registry);
  if (!registry) problems.push(REGISTRY_MISSING);
  if (!parseDomain(settings.domain)) problems.push(DOMAIN_MISSING);
  if (registry && problems.length === 0) {
    try {
      const { credentials } = await registryCredentials(calls, registry);
      await registryAuthorization(
        calls.http,
        registry.host,
        `${registry.path ? `${registry.path}/` : ""}infrawrench-preflight`,
        credentials,
      );
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  return {
    ok: missing.length === 0 && problems.length === 0,
    missing,
    problems,
    enabledRegions: [],
  };
}

// ---------------------------------------------------------------------------
// Pickers
// ---------------------------------------------------------------------------

/**
 * The registries the cluster already pulls from, for the `hostingRegistry`
 * picker: every `kubernetes.io/dockerconfigjson` secret's registries, each
 * with the repository paths the cluster's running images already use there,
 * and the account path a username names on registries that put accounts first.
 */
export async function hostingRegistryOptions(
  calls: Pick<KubernetesDeployCalls, "k8s">,
): Promise<CredentialFieldOption[]> {
  const secrets = await calls.k8s<K8sList>(
    `/api/v1/secrets?fieldSelector=${enc("type=kubernetes.io/dockerconfigjson")}`,
  );
  let images: string[] = [];
  try {
    const pods =
      await calls.k8s<K8sList<{ spec?: { containers?: { image?: string }[] } }>>("/api/v1/pods");
    images = (pods.items ?? []).flatMap((p) =>
      (p.spec?.containers ?? []).flatMap((c) => (c.image ? [c.image] : [])),
    );
  } catch {
    // Without pods, the usernames still give a path.
  }
  const options: CredentialFieldOption[] = [];
  const seen = new Set<string>();
  for (const secret of secrets.items ?? []) {
    const ns = secret.metadata?.namespace;
    const name = secret.metadata?.name;
    const raw = secret.data?.[".dockerconfigjson"];
    if (!ns || !name || !raw) continue;
    let config: { auths?: Record<string, unknown> };
    try {
      config = JSON.parse(atob(raw)) as { auths?: Record<string, unknown> };
    } catch {
      continue;
    }
    for (const key of Object.keys(config.auths ?? {})) {
      const host = registryKey(key);
      const credentials = dockerConfigCredentials(config, host);
      if (!credentials) continue;
      const prefixes = new Set<string>();
      for (const image of images) {
        const ref = image.split("@")[0]!.replace(/:[^/:]+$/, "");
        const [first, ...rest] = ref.split("/");
        if (rest.length < 2 || registryKey(first!) !== host) continue;
        prefixes.add(rest.slice(0, -1).join("/").toLowerCase());
      }
      if (["docker.io", "ghcr.io", "quay.io"].includes(host)) {
        prefixes.add(credentials.username.toLowerCase());
      }
      for (const prefix of prefixes) {
        const id = `${ns}/${name}|${host}/${prefix}`;
        if (seen.has(id) || !parseRegistry(id)) continue;
        seen.add(id);
        options.push({
          id,
          label: `${host}/${prefix}`,
          description: `Pushed with the pull secret ${ns}/${name}`,
        });
      }
    }
  }
  return options;
}

/**
 * The domains the cluster's ingress controllers already serve under a
 * wildcard certificate, for the `hostingDomain` picker: every `*.<domain>` in
 * an Ingress's `tls[].hosts`, with that Ingress's class.
 */
export async function hostingDomainOptions(
  calls: Pick<KubernetesDeployCalls, "k8s">,
): Promise<CredentialFieldOption[]> {
  const ingresses = await calls.k8s<K8sList>("/apis/networking.k8s.io/v1/ingresses");
  const options: CredentialFieldOption[] = [];
  const seen = new Set<string>();
  for (const ingress of ingresses.items ?? []) {
    const spec = ingress.spec as
      | {
          ingressClassName?: string;
          tls?: { hosts?: string[] }[];
        }
      | undefined;
    const ingressClass = spec?.ingressClassName ?? "";
    for (const tls of spec?.tls ?? []) {
      for (const host of tls.hosts ?? []) {
        if (!host.startsWith("*.")) continue;
        const id = ingressClass ? `${host.slice(2)}|${ingressClass}` : host.slice(2);
        if (seen.has(id) || !parseDomain(id)) continue;
        seen.add(id);
        options.push({
          id,
          label: host.slice(2),
          description: `Served by ${ingress.metadata?.namespace}/${ingress.metadata?.name}${ingressClass ? ` (${ingressClass})` : ""}`,
        });
      }
    }
  }
  return options;
}

// ---------------------------------------------------------------------------
// The objects
// ---------------------------------------------------------------------------

interface ReleaseNames {
  namespace: string;
  service: string;
  release: string;
  version: string;
  host: string;
}

function labelsFor(
  spec: DeploySpec,
  names: ReleaseNames,
  withRelease: boolean,
): Record<string, string> {
  const labels: Record<string, string> = {
    [MANAGED_BY_LABEL]: MANAGED_BY,
    [NAME_LABEL]: names.service,
  };
  for (const [tag, label] of Object.entries(TAG_LABELS)) {
    const value = spec.tags[tag];
    if (value) labels[label] = labelValue(value);
  }
  if (withRelease) {
    labels[VERSION_LABEL] = names.version;
    labels[RELEASE_LABEL] = labelValue(spec.releaseId);
  }
  return labels;
}

/** Labels for what a whole project shares (its namespace, its pull secret): no service, no environment. */
function projectLabels(spec: DeploySpec, names: ReleaseNames): Record<string, string> {
  const labels = labelsFor(spec, names, false);
  delete labels[NAME_LABEL];
  delete labels[TAG_LABELS[DEPLOY_ENVIRONMENT_TAG]!];
  return labels;
}

function annotationsFor(spec: DeploySpec, names: ReleaseNames): Record<string, string> {
  return {
    [TAGS_ANNOTATION]: JSON.stringify({ ...spec.tags, [DEPLOY_RELEASE_TAG]: spec.releaseId }),
    [HOST_ANNOTATION]: names.host,
    [REGION_ANNOTATION]: spec.region,
  };
}

export function deploymentObject(
  spec: DeploySpec,
  names: ReleaseNames,
  image: string,
): Record<string, unknown> {
  const port = spec.port ?? 8080;
  const selector = { [NAME_LABEL]: names.service, [VERSION_LABEL]: names.version };
  const probe = spec.healthCheckPath
    ? {
        readinessProbe: {
          httpGet: { path: spec.healthCheckPath, port },
          periodSeconds: 5,
          failureThreshold: 3,
        },
      }
    : {};
  return {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      name: names.release,
      namespace: names.namespace,
      labels: labelsFor(spec, names, true),
      annotations: annotationsFor(spec, names),
    },
    spec: {
      replicas: 1,
      selector: { matchLabels: selector },
      // A stuck rollout reports `ProgressDeadlineExceeded` after this long.
      progressDeadlineSeconds: 300,
      template: {
        metadata: { labels: labelsFor(spec, names, true) },
        spec: {
          // The app gets no token for the cluster and no variables naming its Services.
          automountServiceAccountToken: false,
          enableServiceLinks: false,
          imagePullSecrets: [{ name: PULL_SECRET }],
          containers: [
            {
              name: "app",
              image,
              ...(spec.start ? { command: ["sh", "-c", spec.start] } : {}),
              ports: [{ name: "http", containerPort: port }],
              // The app's own PORT, when it sets one, wins.
              ...(spec.env["PORT"] === undefined
                ? { env: [{ name: "PORT", value: String(port) }] }
                : {}),
              envFrom: [{ secretRef: { name: `${names.release}-env` } }],
              resources: {
                requests: { memory: `${spec.memoryMb}Mi` },
                limits: { memory: `${spec.memoryMb}Mi` },
              },
              ...probe,
            },
          ],
        },
      },
    },
  };
}

function ingressObject(
  spec: DeploySpec,
  names: ReleaseNames,
  ingressClass: string | null,
): Record<string, unknown> {
  return {
    apiVersion: "networking.k8s.io/v1",
    kind: "Ingress",
    metadata: {
      name: names.release,
      namespace: names.namespace,
      labels: labelsFor(spec, names, true),
      annotations: {
        ...annotationsFor(spec, names),
        "nginx.ingress.kubernetes.io/proxy-body-size": "100m",
        "nginx.ingress.kubernetes.io/proxy-read-timeout": "3600",
        "nginx.ingress.kubernetes.io/proxy-send-timeout": "3600",
      },
    },
    spec: {
      ...(ingressClass ? { ingressClassName: ingressClass } : {}),
      // No secretName: the controller's default certificate, which serves `*.<domain>`.
      tls: [{ hosts: [names.host] }],
      rules: [
        {
          host: names.host,
          http: {
            paths: [
              {
                path: "/",
                pathType: "Prefix",
                backend: { service: { name: names.release, port: { number: SERVICE_PORT } } },
              },
            ],
          },
        },
      ],
    },
  };
}

// ---------------------------------------------------------------------------
// Deploy
// ---------------------------------------------------------------------------

async function namesFor(
  spec: Pick<DeploySpec, "name" | "releaseId" | "tags">,
  domain: string,
): Promise<ReleaseNames> {
  const project = spec.tags[DEPLOY_PROJECT_TAG];
  if (!project) throw new Error(`A hosted deploy carries the ${DEPLOY_PROJECT_TAG} tag`);
  const service = await serviceName(spec.name);
  const version = await releaseSuffix(spec.releaseId);
  const release = `${service}-${version}`;
  return {
    namespace: await projectNamespace(project),
    service,
    release,
    version,
    host: `${release}.${domain}`,
  };
}

async function downloadArtifact(
  calls: KubernetesDeployCalls,
  spec: DeploySpec,
): Promise<Uint8Array> {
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

/** The namespace, made if missing; refuses one hosting did not make or another organization's. */
async function ensureNamespace(
  calls: KubernetesDeployCalls,
  spec: DeploySpec,
  names: ReleaseNames,
): Promise<void> {
  const existing = await getOrNull<K8sObject>(calls, paths.namespace(names.namespace));
  const orgLabel = TAG_LABELS[DEPLOY_TAG]!;
  if (existing) {
    if (!isOurs(existing)) {
      throw new Error(
        `The namespace ${names.namespace} was not made by Infrawrench Hosting; it is left as it is`,
      );
    }
    if (existing.metadata?.labels?.[orgLabel] !== labelValue(spec.tags[DEPLOY_TAG] ?? "")) {
      throw new Error(`The namespace ${names.namespace} belongs to another organization's hosting`);
    }
    return;
  }
  const labels = projectLabels(spec, names);
  await create(calls, "/api/v1/namespaces", {
    apiVersion: "v1",
    kind: "Namespace",
    metadata: { name: names.namespace, labels },
  });
}

/** The pull secret in the project's namespace, written when it is missing or out of date. */
async function ensurePullSecret(
  calls: KubernetesDeployCalls,
  spec: DeploySpec,
  names: ReleaseNames,
  dockerConfig: string,
): Promise<void> {
  const labels = projectLabels(spec, names);
  const body = {
    apiVersion: "v1",
    kind: "Secret",
    type: "kubernetes.io/dockerconfigjson",
    metadata: { name: PULL_SECRET, namespace: names.namespace, labels },
    data: { ".dockerconfigjson": dockerConfig },
  };
  const path = `${paths.secrets(names.namespace)}/${PULL_SECRET}`;
  const existing = await getOrNull<K8sObject>(calls, path);
  if (!existing) return create(calls, paths.secrets(names.namespace), body);
  if (!isOurs(existing))
    throw new Error(`${names.namespace}/${PULL_SECRET} was not made by Infrawrench Hosting`);
  if (existing.data?.[".dockerconfigjson"] === dockerConfig) return;
  await calls.k8s(path, { method: "PUT", body });
}

async function waitReady(calls: KubernetesDeployCalls, names: ReleaseNames): Promise<void> {
  const path = `${paths.deployments(names.namespace)}/${names.release}`;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (attempt > 0) await pause(calls, 3000);
    const deployment = await calls.k8s<K8sObject>(path);
    const status = (deployment.status ?? {}) as {
      readyReplicas?: number;
      conditions?: { type?: string; status?: string; reason?: string; message?: string }[];
    };
    if ((status.readyReplicas ?? 0) >= 1) return;
    const stuck = status.conditions?.find((c) => c.type === "Progressing" && c.status === "False");
    if (stuck) {
      throw new Error(
        `${names.release} did not become ready: ${stuck.reason ?? ""} ${stuck.message ?? ""}`.trim(),
      );
    }
  }
  throw new Error(`${names.release} did not become ready in six minutes`);
}

async function healthCheck(
  calls: KubernetesDeployCalls,
  host: string,
  path: string,
): Promise<void> {
  // The controller can take a little while to load a new Ingress.
  let failure = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    if (attempt > 0) await pause(calls, 3000);
    try {
      const res = await calls.http(`https://${host}${path.startsWith("/") ? path : `/${path}`}`, {
        method: "GET",
        headers: { "user-agent": "infrawrench-hosting-health" },
      });
      await res.body?.cancel();
      if (res.status >= 200 && res.status < 300) return;
      failure = `status ${res.status}`;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(
    `The new release is ready in the cluster but did not pass its health check at https://${host}${path}: ${failure}. Check that *.${host.slice(host.indexOf(".") + 1)} resolves to the ingress controller and that its default certificate covers it.`,
  );
}

const handleOf = (
  names: ReleaseNames,
  region: string,
  releaseId: string,
  image?: string,
): DeployedVersion => ({
  id: `${names.namespace}/${names.service}`,
  version: names.version,
  region,
  label: `deployment ${names.namespace}/${names.release}`,
  data: {
    namespace: names.namespace,
    service: names.service,
    release: names.release,
    host: names.host,
    releaseId,
    ...(image ? { image } : {}),
  },
});

/**
 * Put one release on the cluster beside the others, without moving the
 * stable Service: push its image, then its variables, Deployment, Service and
 * Ingress, and wait until it is ready and answers through the ingress.
 * Idempotent: a release whose objects all exist is returned with nothing written.
 */
export async function deploymentDeployVersion(
  calls: KubernetesDeployCalls,
  settings: KubernetesDeploySettings,
  spec: DeploySpec,
): Promise<DeployedVersion> {
  if (spec.target !== DEPLOYMENT_TARGET) {
    throw new Error(`Kubernetes has no deploy target "${spec.target}"`);
  }
  if (spec.artifact.kind !== "container-image") {
    throw new Error(`A Kubernetes Deployment takes a container image, not a ${spec.artifact.kind}`);
  }
  const registry = parseRegistry(settings.registry);
  if (!registry) throw new Error(REGISTRY_MISSING);
  const domain = parseDomain(settings.domain);
  if (!domain) throw new Error(DOMAIN_MISSING);
  if (!spec.tags[DEPLOY_TAG]) throw new Error(`A hosted deploy carries the ${DEPLOY_TAG} tag`);
  const names = await namesFor(spec, domain.domain);

  const deploymentPath = `${paths.deployments(names.namespace)}/${names.release}`;
  const existing = await getOrNull<K8sObject>(calls, deploymentPath);
  if (existing && !isOurs(existing)) {
    throw new Error(
      `${names.namespace}/${names.release} was not made by Infrawrench Hosting; it is left as it is`,
    );
  }
  if (existing) {
    const [service, ingress] = await Promise.all([
      getOrNull<K8sObject>(calls, `${paths.services(names.namespace)}/${names.release}`),
      getOrNull<K8sObject>(calls, `${paths.ingresses(names.namespace)}/${names.release}`),
    ]);
    if (service && ingress) {
      const image = (
        existing.spec?.["template"] as { spec?: { containers?: { image?: string }[] } } | undefined
      )?.spec?.containers?.[0]?.image;
      return handleOf(names, spec.region, spec.releaseId, image);
    }
  }

  // What can refuse the build is read before the first write.
  const image = await readOciLayout(
    await downloadArtifact(calls, spec),
    await clusterArchitecture(calls),
  );
  const { credentials, dockerConfig } = await registryCredentials(calls, registry);
  const repository = `${registry.path ? `${registry.path}/` : ""}${names.service}`;
  await ensureNamespace(calls, spec, names);

  const digest = await pushImage(
    calls.http,
    registry.host,
    repository,
    names.version,
    image,
    credentials,
  );
  const imageRef = `${registry.host}/${repository}@${digest}`;

  await ensurePullSecret(calls, spec, names, dockerConfig);
  await create(calls, paths.secrets(names.namespace), {
    apiVersion: "v1",
    kind: "Secret",
    type: "Opaque",
    metadata: {
      name: `${names.release}-env`,
      namespace: names.namespace,
      labels: labelsFor(spec, names, true),
    },
    stringData: { ...spec.env },
  });
  await create(calls, paths.deployments(names.namespace), deploymentObject(spec, names, imageRef));
  await create(calls, paths.services(names.namespace), {
    apiVersion: "v1",
    kind: "Service",
    metadata: {
      name: names.release,
      namespace: names.namespace,
      labels: labelsFor(spec, names, true),
      annotations: annotationsFor(spec, names),
    },
    spec: {
      type: "ClusterIP",
      selector: { [NAME_LABEL]: names.service, [VERSION_LABEL]: names.version },
      ports: [{ name: "http", port: SERVICE_PORT, targetPort: "http" }],
    },
  });
  await create(
    calls,
    paths.ingresses(names.namespace),
    ingressObject(spec, names, domain.ingressClass),
  );

  await waitReady(calls, names);
  if (spec.healthCheckPath) await healthCheck(calls, names.host, spec.healthCheckPath);
  return handleOf(names, spec.region, spec.releaseId, imageRef);
}

const field = (version: DeployedVersion, key: string): string => {
  const value = version.data?.[key];
  if (!value) throw new Error(`${version.label} has no ${key}; it was not deployed by this plugin`);
  return value;
};

/** The router reaches a release on its own Ingress host. */
export function deploymentInvokeDetails(version: DeployedVersion): DeployInvokeDetails {
  return { protocol: "http", origin: `https://${field(version, "host")}`, hostHeader: null };
}

/**
 * Point the stable Service at `version`'s pods, creating it the first time.
 * Nothing is written when it already selects them.
 */
export async function deploymentPromote(
  calls: KubernetesDeployCalls,
  version: DeployedVersion,
): Promise<void> {
  const namespace = field(version, "namespace");
  const service = field(version, "service");
  const selector = { [NAME_LABEL]: service, [VERSION_LABEL]: version.version };
  const path = `${paths.services(namespace)}/${service}`;
  const stable = await getOrNull<K8sObject>(calls, path);
  if (!stable) {
    const release = await calls.k8s<K8sObject>(
      `${paths.services(namespace)}/${field(version, "release")}`,
    );
    const labels = { ...(release.metadata?.labels ?? {}) };
    delete labels[VERSION_LABEL];
    delete labels[RELEASE_LABEL];
    await create(calls, paths.services(namespace), {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: service, namespace, labels },
      spec: {
        type: "ClusterIP",
        selector,
        ports: [{ name: "http", port: SERVICE_PORT, targetPort: "http" }],
      },
    });
    return;
  }
  if (!isOurs(stable)) {
    throw new Error(`The Service ${namespace}/${service} was not made by Infrawrench Hosting`);
  }
  const current = stable.spec?.["selector"] as Record<string, string> | undefined;
  if (current?.[VERSION_LABEL] === version.version && current?.[NAME_LABEL] === service) return;
  await calls.k8s(path, {
    method: "PATCH",
    contentType: "application/merge-patch+json",
    body: { spec: { selector } },
  });
}

/**
 * Remove one release: its Deployment (with its pods), Service, Ingress and
 * variables. Refuses the release the stable Service selects; succeeds when it
 * is already gone. Its image stays in the registry.
 */
export async function deploymentPrune(
  calls: KubernetesDeployCalls,
  version: DeployedVersion,
): Promise<void> {
  const namespace = field(version, "namespace");
  const service = field(version, "service");
  const release = field(version, "release");
  const stable = await getOrNull<K8sObject>(calls, `${paths.services(namespace)}/${service}`);
  const selected = (stable?.spec?.["selector"] as Record<string, string> | undefined)?.[
    VERSION_LABEL
  ];
  if (selected === version.version) {
    throw new Error(
      `${namespace}/${release} is what the stable Service serves; promote another release first`,
    );
  }
  await remove(calls, `${paths.ingresses(namespace)}/${release}`);
  await remove(calls, `${paths.services(namespace)}/${release}`);
  await remove(calls, `${paths.deployments(namespace)}/${release}`);
  await remove(calls, `${paths.secrets(namespace)}/${release}-env`);
}

/** Every release Deployment carrying `tagKey`, with its tags as sent, for the reaper. */
export async function deploymentListTagged(
  calls: KubernetesDeployCalls,
  tagKey: string,
  regions: readonly string[],
): Promise<DeployTaggedVersion[]> {
  const list = await calls.k8s<K8sList>(
    `/apis/apps/v1/deployments?labelSelector=${enc(`${MANAGED_BY_LABEL}=${MANAGED_BY}`)}`,
  );
  const out: DeployTaggedVersion[] = [];
  for (const d of list.items ?? []) {
    const meta = d.metadata ?? {};
    let tags: Record<string, string>;
    try {
      tags = JSON.parse(meta.annotations?.[TAGS_ANNOTATION] ?? "") as Record<string, string>;
    } catch {
      continue;
    }
    if (tags[tagKey] === undefined) continue;
    const region = meta.annotations?.[REGION_ANNOTATION] ?? "";
    if (regions.length > 0 && region && !regions.includes(region)) continue;
    const service = meta.labels?.[NAME_LABEL];
    const version = meta.labels?.[VERSION_LABEL];
    const host = meta.annotations?.[HOST_ANNOTATION];
    if (!meta.namespace || !meta.name || !service || !version || !host) continue;
    const names: ReleaseNames = {
      namespace: meta.namespace,
      service,
      release: meta.name,
      version,
      host,
    };
    const image = (
      d.spec?.["template"] as { spec?: { containers?: { image?: string }[] } } | undefined
    )?.spec?.containers?.[0]?.image;
    out.push({
      handle: handleOf(names, region, tags[DEPLOY_RELEASE_TAG] ?? "", image),
      tags,
      ...(meta.creationTimestamp ? { createdAt: meta.creationTimestamp } : {}),
    });
  }
  return out;
}

/**
 * Every kind teardown looks at before deleting a namespace, with what the
 * cluster puts in every namespace by itself. Endpoints, EndpointSlices,
 * ReplicaSets and Events follow the objects that own them.
 */
const NAMESPACE_KINDS: readonly { path: (ns: string) => string; builtIn?: string }[] = [
  { path: paths.deployments },
  { path: (ns) => `/apis/apps/v1/namespaces/${enc(ns)}/statefulsets` },
  { path: (ns) => `/apis/apps/v1/namespaces/${enc(ns)}/daemonsets` },
  { path: (ns) => `/apis/batch/v1/namespaces/${enc(ns)}/jobs` },
  { path: (ns) => `/apis/batch/v1/namespaces/${enc(ns)}/cronjobs` },
  { path: (ns) => `/api/v1/namespaces/${enc(ns)}/pods` },
  { path: paths.services },
  { path: paths.ingresses },
  { path: paths.secrets },
  { path: (ns) => `/api/v1/namespaces/${enc(ns)}/configmaps`, builtIn: "kube-root-ca.crt" },
  { path: (ns) => `/api/v1/namespaces/${enc(ns)}/serviceaccounts`, builtIn: "default" },
  { path: (ns) => `/api/v1/namespaces/${enc(ns)}/persistentvolumeclaims` },
  { path: (ns) => `/apis/rbac.authorization.k8s.io/v1/namespaces/${enc(ns)}/roles` },
  { path: (ns) => `/apis/rbac.authorization.k8s.io/v1/namespaces/${enc(ns)}/rolebindings` },
];

/**
 * Whether nothing in the namespace is anyone else's: every object carries
 * hosting's label and no other hosted service's name. A kind that cannot be
 * read counts as someone else's.
 */
async function namespaceIsOnly(
  calls: KubernetesDeployCalls,
  namespace: string,
  service: string,
): Promise<boolean> {
  for (const kind of NAMESPACE_KINDS) {
    let list: K8sList;
    try {
      list = await calls.k8s<K8sList>(kind.path(namespace));
    } catch {
      return false;
    }
    for (const item of list.items ?? []) {
      if (kind.builtIn && item.metadata?.name === kind.builtIn) continue;
      if (!isOurs(item)) return false;
      const name = item.metadata?.labels?.[NAME_LABEL];
      if (name !== undefined && name !== service) return false;
    }
  }
  return true;
}

/**
 * Remove a service: every object of it in hosting's namespaces, then the
 * namespace when nothing else is in it (only hosting's own objects for this
 * service); otherwise the namespace stays with whatever else lives there.
 * Succeeds when it is all gone already.
 */
export async function deploymentTeardown(
  calls: KubernetesDeployCalls,
  target: string,
  _region: string,
  deployName: string,
): Promise<void> {
  if (target !== DEPLOYMENT_TARGET) throw new Error(`Kubernetes has no deploy target "${target}"`);
  const service = await serviceName(deployName);
  const namespaces = await calls.k8s<K8sList>(
    `/api/v1/namespaces?labelSelector=${enc(`${MANAGED_BY_LABEL}=${MANAGED_BY}`)}`,
  );
  const selector = `?labelSelector=${enc(`${MANAGED_BY_LABEL}=${MANAGED_BY},${NAME_LABEL}=${service}`)}`;
  for (const ns of namespaces.items ?? []) {
    const namespace = ns.metadata?.name;
    if (!namespace) continue;
    let found = false;
    for (const base of [paths.ingresses, paths.services, paths.deployments, paths.secrets]) {
      const list = await calls.k8s<K8sList>(`${base(namespace)}${selector}`);
      for (const item of list.items ?? []) {
        if (!item.metadata?.name) continue;
        found = true;
        await remove(calls, `${base(namespace)}/${enc(item.metadata.name)}`);
      }
    }
    if (found && (await namespaceIsOnly(calls, namespace, service))) {
      await remove(calls, paths.namespace(namespace));
    }
  }
}
