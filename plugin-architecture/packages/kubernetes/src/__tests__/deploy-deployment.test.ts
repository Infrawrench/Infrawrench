/**
 * The Kubernetes Deployment target against an in-memory cluster and registry
 * that record every write. No network.
 */
import {
  DEPLOY_ENVIRONMENT_TAG,
  DEPLOY_PROJECT_TAG,
  DEPLOY_RELEASE_TAG,
  DEPLOY_TAG,
  type DeploySpec,
} from "@infrawrench/plugin-base";
import { describe, expect, it } from "vitest";

import { sha256Hex } from "../deploy-archive.js";
import {
  DEPLOYMENT_TARGET,
  KUBERNETES_DEPLOY_TARGET,
  deploymentDeployVersion,
  deploymentInvokeDetails,
  deploymentListTagged,
  deploymentPreflight,
  deploymentPromote,
  deploymentPrune,
  deploymentTeardown,
  hostingDomainOptions,
  hostingRegistryOptions,
  projectNamespace,
  releaseSuffix,
  serviceName,
  type KubernetesDeployCalls,
  type KubernetesDeploySettings,
} from "../deploy-deployment.js";
import { dockerConfigCredentials, parseChallenge } from "../deploy-image.js";

// ---------------------------------------------------------------------------
// An OCI image layout
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();

function tar(files: Record<string, Uint8Array>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, data] of Object.entries(files)) {
    const block = new Uint8Array(512);
    const put = (text: string, at: number) => block.set(encoder.encode(text), at);
    put(name, 0);
    put("0000644\0", 100);
    put("0000000\0", 108);
    put("0000000\0", 116);
    put(data.length.toString(8).padStart(11, "0") + "\0", 124);
    put("00000000000\0", 136);
    put("        ", 148);
    put("0", 156);
    put("ustar\u000000", 257);
    let sum = 0;
    for (const b of block) sum += b;
    put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    parts.push(block);
    const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
    padded.set(data);
    parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function ociImage() {
  const blob = async (bytes: Uint8Array) => ({ bytes, digest: `sha256:${await sha256Hex(bytes)}` });
  const layer = await blob(encoder.encode("layer-bytes"));
  const amdConfig = await blob(
    encoder.encode(JSON.stringify({ os: "linux", architecture: "amd64" })),
  );
  const armConfig = await blob(
    encoder.encode(JSON.stringify({ os: "linux", architecture: "arm64" })),
  );
  const manifestFor = async (config: { digest: string; bytes: Uint8Array }) =>
    blob(
      encoder.encode(
        JSON.stringify({
          schemaVersion: 2,
          mediaType: "application/vnd.oci.image.manifest.v1+json",
          config: {
            mediaType: "application/vnd.oci.image.config.v1+json",
            digest: config.digest,
            size: config.bytes.length,
          },
          layers: [
            {
              mediaType: "application/vnd.oci.image.layer.v1.tar+gzip",
              digest: layer.digest,
              size: layer.bytes.length,
            },
          ],
        }),
      ),
    );
  const amd = await manifestFor(amdConfig);
  const arm = await manifestFor(armConfig);
  const index = encoder.encode(
    JSON.stringify({
      schemaVersion: 2,
      manifests: [
        {
          mediaType: "application/vnd.oci.image.manifest.v1+json",
          digest: amd.digest,
          size: amd.bytes.length,
          platform: { os: "linux", architecture: "amd64" },
        },
        {
          mediaType: "application/vnd.oci.image.manifest.v1+json",
          digest: arm.digest,
          size: arm.bytes.length,
          platform: { os: "linux", architecture: "arm64" },
        },
      ],
    }),
  );
  const path = (d: string) => `blobs/sha256/${d.slice(7)}`;
  const bytes = tar({
    "oci-layout": encoder.encode('{"imageLayoutVersion":"1.0.0"}'),
    "index.json": index,
    [path(layer.digest)]: layer.bytes,
    [path(amdConfig.digest)]: amdConfig.bytes,
    [path(armConfig.digest)]: armConfig.bytes,
    [path(amd.digest)]: amd.bytes,
    [path(arm.digest)]: arm.bytes,
  });
  return {
    bytes,
    sha256: await sha256Hex(bytes),
    amd: amd.digest,
    arm: arm.digest,
    layer: layer.digest,
  };
}

// ---------------------------------------------------------------------------
// A fake cluster and registry
// ---------------------------------------------------------------------------

type Obj = {
  metadata: {
    name: string;
    namespace?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    creationTimestamp?: string;
  };
  spec?: Record<string, unknown>;
  status?: Record<string, unknown>;
  data?: Record<string, string>;
  type?: string;
  [key: string]: unknown;
};

const COLLECTIONS = new Set([
  "namespaces",
  "deployments",
  "services",
  "ingresses",
  "secrets",
  "pods",
  "nodes",
  "configmaps",
  "serviceaccounts",
  "statefulsets",
  "daemonsets",
  "jobs",
  "cronjobs",
  "persistentvolumeclaims",
  "roles",
  "rolebindings",
]);

const DOCKER_CONFIG = btoa(
  JSON.stringify({ auths: { "ghcr.io": { auth: btoa("acme-bot:ghp_notreal") } } }),
);

function fakeCluster(
  options: {
    artifact?: Uint8Array;
    deny?: string[];
    ready?: boolean;
    health?: number;
    arch?: string;
    objects?: Record<string, Obj>;
  } = {},
) {
  const store = new Map<string, Obj>(Object.entries(options.objects ?? {}));
  store.set("/api/v1/namespaces/ci/secrets/ghcr", {
    metadata: { name: "ghcr", namespace: "ci" },
    type: "kubernetes.io/dockerconfigjson",
    data: { ".dockerconfigjson": DOCKER_CONFIG },
  });
  store.set("/api/v1/nodes/n1", {
    metadata: { name: "n1" },
    status: { nodeInfo: { architecture: options.arch ?? "amd64" } },
  });
  const writes: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const registry = new Map<string, Uint8Array>();
  const registryWrites: string[] = [];
  const error = (status: number, path: string) =>
    new Error(`K8s API error ${status} at https://k8s${path}: {}`);

  const matches = (o: Obj, query: URLSearchParams) => {
    const labels = query.get("labelSelector");
    if (labels) {
      for (const pair of labels.split(",")) {
        const [k, v] = pair.split("=");
        if (o.metadata.labels?.[k!] !== v) return false;
      }
    }
    const fields = query.get("fieldSelector");
    if (fields?.startsWith("type=") && o.type !== fields.slice(5)) return false;
    return true;
  };
  const parentPattern = (path: string) => {
    // /api/v1/secrets -> any namespace's secrets; /apis/apps/v1/deployments likewise.
    const m = /^(\/apis?(?:\/[^/]+)?\/v1)\/([a-z]+)$/.exec(path);
    if (m && m[2] !== "namespaces" && m[2] !== "nodes") {
      return new RegExp(`^${m[1]!.replace(/\//g, "\\/")}\\/namespaces\\/[^/]+\\/${m[2]}$`);
    }
    return null;
  };

  const calls: KubernetesDeployCalls = {
    k8s: async <T>(
      raw: string,
      init?: { method?: string; body?: unknown; contentType?: string },
    ) => {
      const method = init?.method ?? "GET";
      const [path, q] = raw.split("?") as [string, string | undefined];
      const query = new URLSearchParams(q ?? "");
      if (path === "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews") {
        const attrs = (
          init!.body as { spec: { resourceAttributes: { verb: string; resource: string } } }
        ).spec.resourceAttributes;
        return {
          status: { allowed: !(options.deny ?? []).includes(`${attrs.verb} ${attrs.resource}`) },
        } as T;
      }
      if (method !== "GET") {
        writes.push(`${method} ${path}`);
        if (init?.body) bodies.push(init.body as Record<string, unknown>);
      }
      const last = path.slice(path.lastIndexOf("/") + 1);
      if (method === "GET" && COLLECTIONS.has(last) && !store.has(path)) {
        const pattern = parentPattern(path);
        const items = [...store]
          .filter(([key]) => {
            const parent = key.slice(0, key.lastIndexOf("/"));
            return pattern ? pattern.test(parent) : parent === path;
          })
          .map(([, o]) => o)
          .filter((o) => matches(o, query));
        return { items } as T;
      }
      if (method === "POST") {
        const body = structuredClone(init!.body) as Obj;
        const key = `${path}/${body.metadata.name}`;
        if (store.has(key)) throw error(409, path);
        body.metadata.creationTimestamp = "2026-12-02T00:00:00Z";
        if (body["stringData"]) {
          body.data = Object.fromEntries(
            Object.entries(body["stringData"] as Record<string, string>).map(([k, v]) => [
              k,
              btoa(v),
            ]),
          );
          delete body["stringData"];
        }
        if (last === "deployments") {
          body.status =
            options.ready === false
              ? {
                  conditions: [
                    {
                      type: "Progressing",
                      status: "False",
                      reason: "ProgressDeadlineExceeded",
                      message: "stuck",
                    },
                  ],
                }
              : { readyReplicas: 1 };
        }
        store.set(key, body);
        return body as T;
      }
      const existing = store.get(path);
      if (!existing) throw error(404, path);
      if (method === "GET") return structuredClone(existing) as T;
      if (method === "PUT") {
        store.set(path, structuredClone(init!.body) as Obj);
        return {} as T;
      }
      if (method === "PATCH") {
        expect(init?.contentType).toBe("application/merge-patch+json");
        const patch = init!.body as { spec: { selector: Record<string, string> } };
        existing.spec = {
          ...existing.spec,
          selector: { ...(existing.spec?.["selector"] as object), ...patch.spec.selector },
        };
        return {} as T;
      }
      if (method === "DELETE") {
        for (const key of [...store.keys()])
          if (key === path || key.startsWith(`${path}/`)) store.delete(key);
        if (path.startsWith("/api/v1/namespaces/") && path.split("/").length === 5) {
          const ns = path.split("/")[4];
          for (const key of [...store.keys()])
            if (key.includes(`/namespaces/${ns}/`)) store.delete(key);
        }
        return {} as T;
      }
      throw new Error(`fake cluster: no route for ${method} ${raw}`);
    },
    http: async (url, init) => {
      const u = new URL(url);
      if (u.hostname.endsWith(".apps.example.com")) {
        return new Response("ok", { status: options.health ?? 200 });
      }
      if (u.hostname === "auth.ghcr.test") {
        expect(init.headers?.["Authorization"]).toBe(`Basic ${btoa("acme-bot:ghp_notreal")}`);
        expect(u.searchParams.get("scope")).toMatch(/^repository:acme\/[a-z0-9-]+:pull,push$/);
        return Response.json({ token: "push-token" });
      }
      expect(u.hostname).toBe("ghcr.io");
      if (u.pathname === "/v2/") {
        return new Response(null, {
          status: 401,
          headers: {
            "www-authenticate": 'Bearer realm="https://auth.ghcr.test/token",service="ghcr.io"',
          },
        });
      }
      expect(init.headers?.["Authorization"]).toBe("Bearer push-token");
      if (init.method !== "HEAD") registryWrites.push(`${init.method} ${u.pathname}`);
      let m: RegExpExecArray | null;
      if (
        (m = /^\/v2\/(.+)\/blobs\/(sha256:[0-9a-f]+)$/.exec(u.pathname)) &&
        init.method === "HEAD"
      ) {
        return new Response(null, { status: registry.has(m[2]!) ? 200 : 404 });
      }
      if (/\/blobs\/uploads\/$/.test(u.pathname) && init.method === "POST") {
        return new Response(null, {
          status: 202,
          headers: { location: `${u.pathname}abc?_state=x` },
        });
      }
      if (/\/blobs\/uploads\/abc$/.test(u.pathname) && init.method === "PUT") {
        const digest = u.searchParams.get("digest")!;
        expect(u.searchParams.get("_state")).toBe("x");
        expect(`sha256:${await sha256Hex(init.body!)}`).toBe(digest);
        registry.set(digest, init.body!);
        return new Response(null, { status: 201 });
      }
      if ((m = /\/manifests\/(.+)$/.exec(u.pathname)) && init.method === "PUT") {
        expect(init.headers?.["Content-Type"]).toBe("application/vnd.oci.image.manifest.v1+json");
        registry.set(`sha256:${await sha256Hex(init.body!)}`, init.body!);
        return new Response(null, { status: 201 });
      }
      throw new Error(`fake registry: no route for ${init.method} ${url}`);
    },
    download: async () => options.artifact ?? new Uint8Array(),
    sleep: async () => {},
  };
  return { calls, store, writes, bodies, registry, registryWrites };
}

const SETTINGS: KubernetesDeploySettings = {
  registry: "ci/ghcr|ghcr.io/acme",
  domain: "apps.example.com|nginx",
};

const TAGS = {
  [DEPLOY_TAG]: "org_1",
  [DEPLOY_PROJECT_TAG]: "proj_1",
  [DEPLOY_ENVIRONMENT_TAG]: "env_1",
  [DEPLOY_RELEASE_TAG]: "rel_1",
};

function spec(
  art: { bytes: Uint8Array; sha256: string },
  over: Partial<DeploySpec> = {},
): DeploySpec {
  return {
    target: DEPLOYMENT_TARGET,
    region: "",
    name: "iw-shop-main-web",
    releaseId: "rel_1",
    artifact: {
      kind: "container-image",
      url: "https://artifacts.example/image.tar",
      sha256: art.sha256,
      sizeBytes: art.bytes.length,
    },
    port: 3000,
    start: null,
    healthCheckPath: "/healthz",
    memoryMb: 512,
    timeoutSeconds: 60,
    env: { DATABASE_URL: "postgres://x" },
    tags: { ...TAGS, [DEPLOY_RELEASE_TAG]: over.releaseId ?? "rel_1" },
    ...over,
  };
}

// ---------------------------------------------------------------------------

describe("the declaration and names", () => {
  it("declares the Deployment target for container images", () => {
    expect(KUBERNETES_DEPLOY_TARGET.targets.map((t) => [t.id, t.accepts, t.invoke])).toEqual([
      ["deployment", ["container-image"], "http"],
    ]);
  });

  it("names namespaces and services as DNS labels, deterministically", async () => {
    expect(await projectNamespace("proj_1")).toMatch(/^iw-proj-1-[0-9a-f]{8}$/);
    expect(await projectNamespace("0b5c7e0e-1111-4222-8333-444455556666")).toBe(
      "iw-0b5c7e0e-1111-4222-8333-444455556666",
    );
    expect(await serviceName("iw-shop-main-web")).toBe("iw-shop-main-web");
    const long = await serviceName(`iw-${"x".repeat(80)}`);
    expect(long.length).toBeLessThanOrEqual(51);
    expect(`${long}-${await releaseSuffix("r")}`.length).toBeLessThanOrEqual(63);
  });
});

describe("registries", () => {
  it("reads credentials from a Docker config by any spelling of the host", () => {
    const config = {
      auths: {
        "https://index.docker.io/v1/": { username: "u", password: "p" },
        "ghcr.io": { auth: btoa("a:b:c") },
      },
    };
    expect(dockerConfigCredentials(config, "docker.io")).toEqual({ username: "u", password: "p" });
    expect(dockerConfigCredentials(config, "ghcr.io")).toEqual({ username: "a", password: "b:c" });
    expect(dockerConfigCredentials(config, "quay.io")).toBeNull();
  });

  it("parses a token challenge", () => {
    expect(
      parseChallenge('Bearer realm="https://a/token",service="reg",scope="repository:x:pull"'),
    ).toEqual({
      scheme: "bearer",
      params: { realm: "https://a/token", service: "reg", scope: "repository:x:pull" },
    });
  });
});

describe("pickers", () => {
  it("offers the registries the cluster pulls from, with the paths it already uses", async () => {
    const fake = fakeCluster({
      objects: {
        "/api/v1/namespaces/web/pods/p1": {
          metadata: { name: "p1", namespace: "web" },
          spec: { containers: [{ image: "ghcr.io/acme/platform/api:1.2" }] },
        },
      },
    });
    expect(await hostingRegistryOptions(fake.calls)).toEqual([
      {
        id: "ci/ghcr|ghcr.io/acme/platform",
        label: "ghcr.io/acme/platform",
        description: "Pushed with the pull secret ci/ghcr",
      },
      {
        id: "ci/ghcr|ghcr.io/acme-bot",
        label: "ghcr.io/acme-bot",
        description: "Pushed with the pull secret ci/ghcr",
      },
    ]);
  });

  it("offers the wildcard domains the cluster's Ingresses serve", async () => {
    const fake = fakeCluster({
      objects: {
        "/apis/networking.k8s.io/v1/namespaces/edge/ingresses/wild": {
          metadata: { name: "wild", namespace: "edge" },
          spec: {
            ingressClassName: "nginx",
            tls: [{ hosts: ["*.apps.example.com", "www.example.com"] }],
          },
        },
      },
    });
    expect(await hostingDomainOptions(fake.calls)).toEqual([
      {
        id: "apps.example.com|nginx",
        label: "apps.example.com",
        description: "Served by edge/wild (nginx)",
      },
    ]);
  });
});

describe("deploymentPreflight", () => {
  it("passes with every permission and a registry that grants a push token, without writing", async () => {
    const fake = fakeCluster();
    expect(await deploymentPreflight(fake.calls, SETTINGS, "deployment")).toEqual({
      ok: true,
      missing: [],
      problems: [],
      enabledRegions: [],
    });
    expect(fake.writes).toEqual([]);
    expect(fake.registryWrites).toEqual([]);
  });

  it("names missing permissions and settings", async () => {
    const fake = fakeCluster({ deny: ["create namespaces", "patch services"] });
    const result = await deploymentPreflight(fake.calls, {}, "deployment");
    expect(result.ok).toBe(false);
    expect(result.missing.map((m) => m.permission)).toEqual([
      "create namespaces (cluster-wide)",
      "patch services (cluster-wide)",
    ]);
    expect(result.problems.join(" ")).toMatch(/Hosting registry.*Hosting domain/);
    expect((await deploymentPreflight(fake.calls, SETTINGS, "pods")).ok).toBe(false);
  });
});

describe("deploymentDeployVersion", () => {
  it("pushes the image and makes the release's objects in a namespace of the project's, then checks health", async () => {
    const art = await ociImage();
    const fake = fakeCluster({ artifact: art.bytes });
    const version = await deploymentDeployVersion(fake.calls, SETTINGS, spec(art));
    const ns = await projectNamespace("proj_1");
    const release = `iw-shop-main-web-${await releaseSuffix("rel_1")}`;

    expect(fake.registryWrites).toEqual([
      "POST /v2/acme/iw-shop-main-web/blobs/uploads/",
      "PUT /v2/acme/iw-shop-main-web/blobs/uploads/abc",
      "POST /v2/acme/iw-shop-main-web/blobs/uploads/",
      "PUT /v2/acme/iw-shop-main-web/blobs/uploads/abc",
      `PUT /v2/acme/iw-shop-main-web/manifests/${await releaseSuffix("rel_1")}`,
    ]);
    // The amd64 image, since the cluster runs amd64 nodes.
    expect(fake.registry.has(art.amd)).toBe(true);
    expect(fake.registry.has(art.arm)).toBe(false);

    expect(fake.writes).toEqual([
      "POST /api/v1/namespaces",
      `POST /api/v1/namespaces/${ns}/secrets`,
      `POST /api/v1/namespaces/${ns}/secrets`,
      `POST /apis/apps/v1/namespaces/${ns}/deployments`,
      `POST /api/v1/namespaces/${ns}/services`,
      `POST /apis/networking.k8s.io/v1/namespaces/${ns}/ingresses`,
    ]);
    const namespace = fake.store.get(`/api/v1/namespaces/${ns}`)!;
    expect(namespace.metadata.labels).toEqual({
      "app.kubernetes.io/managed-by": "infrawrench-hosting",
      "infrawrench.com/hosting-org": "org_1",
      "infrawrench.com/hosting-project": "proj_1",
    });
    const pull = fake.store.get(`/api/v1/namespaces/${ns}/secrets/iw-hosting-registry`)!;
    expect(pull.type).toBe("kubernetes.io/dockerconfigjson");
    expect(pull.data).toEqual({ ".dockerconfigjson": DOCKER_CONFIG });
    expect(
      atob(
        fake.store.get(`/api/v1/namespaces/${ns}/secrets/${release}-env`)!.data!["DATABASE_URL"]!,
      ),
    ).toBe("postgres://x");

    const deployment = fake.store.get(`/apis/apps/v1/namespaces/${ns}/deployments/${release}`)!;
    const pod = (deployment.spec!["template"] as { spec: Record<string, unknown> }).spec;
    const container = (pod["containers"] as Record<string, unknown>[])[0]!;
    expect(container["image"]).toBe(`ghcr.io/acme/iw-shop-main-web@${art.amd}`);
    expect(container["readinessProbe"]).toMatchObject({
      httpGet: { path: "/healthz", port: 3000 },
    });
    expect(container["resources"]).toEqual({
      requests: { memory: "512Mi" },
      limits: { memory: "512Mi" },
    });
    expect(pod["automountServiceAccountToken"]).toBe(false);
    expect(pod["imagePullSecrets"]).toEqual([{ name: "iw-hosting-registry" }]);
    expect(JSON.parse(deployment.metadata.annotations!["infrawrench.com/hosting-tags"]!)).toEqual(
      TAGS,
    );

    const ingress = fake.store.get(
      `/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses/${release}`,
    )!;
    expect(ingress.spec).toMatchObject({
      ingressClassName: "nginx",
      tls: [{ hosts: [`${release}.apps.example.com`] }],
      rules: [{ host: `${release}.apps.example.com` }],
    });

    expect(version).toEqual({
      id: `${ns}/iw-shop-main-web`,
      version: await releaseSuffix("rel_1"),
      region: "",
      label: `deployment ${ns}/${release}`,
      data: {
        namespace: ns,
        service: "iw-shop-main-web",
        release,
        host: `${release}.apps.example.com`,
        releaseId: "rel_1",
        image: `ghcr.io/acme/iw-shop-main-web@${art.amd}`,
      },
    });
    expect(deploymentInvokeDetails(version)).toEqual({
      protocol: "http",
      origin: `https://${release}.apps.example.com`,
      hostHeader: null,
    });
  });

  it("picks the arm64 image on an arm64 cluster", async () => {
    const art = await ociImage();
    const fake = fakeCluster({ artifact: art.bytes, arch: "arm64" });
    const version = await deploymentDeployVersion(fake.calls, SETTINGS, spec(art));
    expect(version.data?.["image"]).toBe(`ghcr.io/acme/iw-shop-main-web@${art.arm}`);
  });

  it("writes nothing when the same release is deployed again", async () => {
    const art = await ociImage();
    const fake = fakeCluster({ artifact: art.bytes });
    const first = await deploymentDeployVersion(fake.calls, SETTINGS, spec(art));
    const writes = fake.writes.length;
    const pushes = fake.registryWrites.length;
    expect(await deploymentDeployVersion(fake.calls, SETTINGS, spec(art))).toEqual(first);
    expect(fake.writes.length).toBe(writes);
    expect(fake.registryWrites.length).toBe(pushes);
  });

  it("sends only the blobs the registry lacks for the next release", async () => {
    const art = await ociImage();
    const fake = fakeCluster({ artifact: art.bytes });
    await deploymentDeployVersion(fake.calls, SETTINGS, spec(art));
    const pushes = fake.registryWrites.length;
    await deploymentDeployVersion(fake.calls, SETTINGS, spec(art, { releaseId: "rel_2" }));
    expect(fake.registryWrites.slice(pushes)).toEqual([
      `PUT /v2/acme/iw-shop-main-web/manifests/${await releaseSuffix("rel_2")}`,
    ]);
  });

  it("leaves a namespace it did not make, or another organization's, alone", async () => {
    const art = await ociImage();
    const ns = await projectNamespace("proj_1");
    const foreign = fakeCluster({
      artifact: art.bytes,
      objects: { [`/api/v1/namespaces/${ns}`]: { metadata: { name: ns } } },
    });
    await expect(deploymentDeployVersion(foreign.calls, SETTINGS, spec(art))).rejects.toThrow(
      /not made by Infrawrench Hosting/,
    );
    const other = fakeCluster({
      artifact: art.bytes,
      objects: {
        [`/api/v1/namespaces/${ns}`]: {
          metadata: {
            name: ns,
            labels: {
              "app.kubernetes.io/managed-by": "infrawrench-hosting",
              "infrawrench.com/hosting-org": "org_2",
            },
          },
        },
      },
    });
    await expect(deploymentDeployVersion(other.calls, SETTINGS, spec(art))).rejects.toThrow(
      /another organization/,
    );
    expect([...foreign.writes, ...other.writes, ...foreign.registryWrites]).toEqual([]);
  });

  it("refuses without settings or with an artifact that is not what the build recorded", async () => {
    const art = await ociImage();
    const fake = fakeCluster({ artifact: art.bytes });
    await expect(deploymentDeployVersion(fake.calls, {}, spec(art))).rejects.toThrow(
      /Hosting registry/,
    );
    await expect(
      deploymentDeployVersion(fake.calls, { registry: SETTINGS.registry }, spec(art)),
    ).rejects.toThrow(/Hosting domain/);
    await expect(
      deploymentDeployVersion(fake.calls, SETTINGS, spec({ ...art, sha256: "0".repeat(64) })),
    ).rejects.toThrow(/SHA-256/);
    expect(fake.writes).toEqual([]);
  });

  it("says why a release that never became ready, or does not answer through the ingress, failed", async () => {
    const art = await ociImage();
    await expect(
      deploymentDeployVersion(
        fakeCluster({ artifact: art.bytes, ready: false }).calls,
        SETTINGS,
        spec(art),
      ),
    ).rejects.toThrow(/did not become ready: ProgressDeadlineExceeded stuck/);
    await expect(
      deploymentDeployVersion(
        fakeCluster({ artifact: art.bytes, health: 404 }).calls,
        SETTINGS,
        spec(art),
      ),
    ).rejects.toThrow(/did not pass its health check.*status 404.*\*\.apps\.example\.com/);
  });
});

describe("promote, prune, list and teardown", () => {
  async function twoReleases() {
    const art = await ociImage();
    const fake = fakeCluster({ artifact: art.bytes });
    const first = await deploymentDeployVersion(fake.calls, SETTINGS, spec(art));
    const second = await deploymentDeployVersion(
      fake.calls,
      SETTINGS,
      spec(art, { releaseId: "rel_2" }),
    );
    return { fake, first, second, ns: await projectNamespace("proj_1") };
  }

  it("creates the stable Service, switches its selector, and writes nothing when it already selects", async () => {
    const { fake, first, second, ns } = await twoReleases();
    await deploymentPromote(fake.calls, first);
    const stable = () => fake.store.get(`/api/v1/namespaces/${ns}/services/iw-shop-main-web`)!;
    expect(stable().spec!["selector"]).toEqual({
      "infrawrench.com/hosting-name": "iw-shop-main-web",
      "infrawrench.com/hosting-version": first.version,
    });
    expect(stable().metadata.labels?.["infrawrench.com/hosting-version"]).toBeUndefined();
    await deploymentPromote(fake.calls, second);
    expect(
      (stable().spec!["selector"] as Record<string, string>)["infrawrench.com/hosting-version"],
    ).toBe(second.version);
    const writes = fake.writes.length;
    await deploymentPromote(fake.calls, second);
    expect(fake.writes.length).toBe(writes);
  });

  it("refuses to prune what the stable Service selects, prunes another, and succeeds when it is gone", async () => {
    const { fake, first, second, ns } = await twoReleases();
    await deploymentPromote(fake.calls, second);
    await expect(deploymentPrune(fake.calls, second)).rejects.toThrow(/stable Service serves/);
    await deploymentPrune(fake.calls, first);
    const release = first.data!["release"]!;
    expect(fake.store.has(`/apis/apps/v1/namespaces/${ns}/deployments/${release}`)).toBe(false);
    expect(fake.store.has(`/api/v1/namespaces/${ns}/services/${release}`)).toBe(false);
    expect(fake.store.has(`/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses/${release}`)).toBe(
      false,
    );
    expect(fake.store.has(`/api/v1/namespaces/${ns}/secrets/${release}-env`)).toBe(false);
    expect(
      fake.store.has(`/apis/apps/v1/namespaces/${ns}/deployments/${second.data!["release"]}`),
    ).toBe(true);
    await deploymentPrune(fake.calls, first);
  });

  it("lists every release Deployment with its tags as sent", async () => {
    const { fake, first, second } = await twoReleases();
    const listed = await deploymentListTagged(fake.calls, DEPLOY_TAG, []);
    expect(listed.map((l) => l.handle)).toEqual([first, second]);
    expect(listed[1]!.tags).toEqual({ ...TAGS, [DEPLOY_RELEASE_TAG]: "rel_2" });
    expect(listed[0]!.createdAt).toBe("2026-12-02T00:00:00Z");
    expect(await deploymentListTagged(fake.calls, "nothing-tagged-this", [])).toEqual([]);
  });

  it("deletes the namespace when only this service is in it, and succeeds when it is gone", async () => {
    const { fake, ns } = await twoReleases();
    await deploymentTeardown(fake.calls, "deployment", "", "iw-shop-main-web");
    expect([...fake.store.keys()].filter((k) => k.includes(`/${ns}`))).toEqual([]);
    await deploymentTeardown(fake.calls, "deployment", "", "iw-shop-main-web");
  });

  it("keeps the namespace when anything else is in it, deleting only the service's objects", async () => {
    const { fake, ns } = await twoReleases();
    fake.store.set(`/api/v1/namespaces/${ns}/configmaps/theirs`, {
      metadata: { name: "theirs", namespace: ns },
    });
    fake.store.set(`/api/v1/namespaces/${ns}/configmaps/kube-root-ca.crt`, {
      metadata: { name: "kube-root-ca.crt", namespace: ns },
    });
    await deploymentTeardown(fake.calls, "deployment", "", "iw-shop-main-web");
    expect(fake.store.has(`/api/v1/namespaces/${ns}`)).toBe(true);
    expect(fake.store.has(`/api/v1/namespaces/${ns}/configmaps/theirs`)).toBe(true);
    expect(
      [...fake.store.keys()].filter((k) => k.includes("deployments") || k.includes("ingresses")),
    ).toEqual([]);
  });

  it("keeps the namespace while another hosted service lives in it", async () => {
    const { fake, ns } = await twoReleases();
    const art = await ociImage();
    const other = fakeCluster({ artifact: art.bytes });
    // A second service of the same project, deployed into the same store.
    other.store.clear();
    for (const [k, v] of fake.store) other.store.set(k, v);
    await deploymentDeployVersion(other.calls, SETTINGS, spec(art, { name: "iw-shop-main-api" }));
    await deploymentTeardown(other.calls, "deployment", "", "iw-shop-main-web");
    expect(other.store.has(`/api/v1/namespaces/${ns}`)).toBe(true);
    expect([...other.store.keys()].some((k) => k.includes("iw-shop-main-api"))).toBe(true);
    expect([...other.store.keys()].some((k) => k.includes("iw-shop-main-web"))).toBe(false);
  });
});
