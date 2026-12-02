import {
  DEPLOY_RELEASE_TAG,
  DEPLOY_TAG,
  deploySha256Hex,
  type DeploySpec,
  type DeployedVersion,
  type OciLayoutImage,
  type RegistryPushTarget,
} from "@infrawrench/plugin-base";
import { describe, expect, it } from "vitest";

import {
  AR_REPOSITORY,
  CLOUD_RUN_DEPLOY_PERMISSIONS,
  GCP_DEPLOY_TARGET,
  RUNTIME_ACCOUNT_ID,
  accountEmail,
  cloudRunDeployVersion,
  cloudRunInvokeDetails,
  cloudRunListTagged,
  cloudRunPreflight,
  cloudRunPromote,
  cloudRunPrune,
  cloudRunRouterCredentials,
  cloudRunServiceName,
  cloudRunTeardown,
  containerEnv,
  cpuFor,
  invokerAccountId,
  jwtExpiry,
  releaseNames,
  type GcpDeployCalls,
  type GcpDeployMethod,
} from "../deploy-cloud-run.js";
import { plugin } from "../plugin.js";

const PROJECT = "shop-prod";
const REGION = "europe-west2";
const CLIENT = "deployer@shop-prod.iam.gserviceaccount.com";
const ARTIFACT_URL = "https://artifacts.example.test/image.tar";
const NOW = Date.parse("2026-12-02T12:00:00Z");
const encoder = new TextEncoder();

class GoogleError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly apiDisabled = false,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// An OCI layout with one linux/amd64 image
// ---------------------------------------------------------------------------

function tar(entries: [string, Uint8Array][]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, data] of entries) {
    const header = new Uint8Array(512);
    const put = (t: string, at: number) => header.set(encoder.encode(t), at);
    put(name, 0);
    put("0000644\0", 100);
    put(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    put("0", 156);
    put("ustar\u000000", 257);
    parts.push(header);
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

async function imageLayout(cmd: string[] | null = ["node", "server.js"]) {
  const files: [string, Uint8Array][] = [];
  const add = async (bytes: Uint8Array) => {
    const digest = `sha256:${await deploySha256Hex(bytes)}`;
    files.push([`blobs/sha256/${digest.slice(7)}`, bytes]);
    return digest;
  };
  const layer = await add(encoder.encode("a layer"));
  const config = await add(
    encoder.encode(
      JSON.stringify({ os: "linux", architecture: "amd64", config: cmd ? { Cmd: cmd } : {} }),
    ),
  );
  const manifestBytes = encoder.encode(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: { mediaType: "application/vnd.oci.image.config.v1+json", digest: config, size: 1 },
      layers: [
        { mediaType: "application/vnd.oci.image.layer.v1.tar+gzip", digest: layer, size: 1 },
      ],
    }),
  );
  const manifest = await add(manifestBytes);
  files.push([
    "index.json",
    encoder.encode(
      JSON.stringify({
        schemaVersion: 2,
        manifests: [
          {
            mediaType: "application/vnd.oci.image.manifest.v1+json",
            digest: manifest,
            size: manifestBytes.length,
          },
        ],
      }),
    ),
  ]);
  files.push(["oci-layout", encoder.encode('{"imageLayoutVersion":"1.0.0"}')]);
  const archive = tar(files);
  return { archive, sha256: await deploySha256Hex(archive), digest: manifest };
}

// ---------------------------------------------------------------------------
// A fake Google
// ---------------------------------------------------------------------------

interface Svc {
  name: string;
  uri: string;
  etag: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  template: Record<string, unknown>;
  traffic: { type?: string; revision?: string; percent?: number; tag?: string }[];
  latestReadyRevision?: string;
  policy: { bindings: { role: string; members: string[] }[]; etag: string };
}

interface Rev {
  name: string;
  ready: boolean;
  image: string;
  annotations: Record<string, string>;
  createTime: string;
}

function fakeGoogle(
  opts: {
    granted?: readonly string[];
    disabled?: string[];
    failRevision?: (revision: string) => boolean;
    tokenRefusals?: number;
  } = {},
) {
  const services = new Map<string, Svc>();
  const revisions = new Map<string, Rev>();
  const accounts = new Map<
    string,
    { policy: { bindings: { role: string; members: string[] }[] } }
  >();
  const repositories = new Map<string, Record<string, string>>();
  const versions = new Set<string>();
  const pushes: RegistryPushTarget[] = [];
  const log: string[] = [];
  let pendingOps = new Map<string, unknown>();
  let opCount = 0;
  let etag = 0;
  let tokenRefusals = opts.tokenRefusals ?? 0;

  const svcKey = (region: string, name: string) => `${region}/${name}`;
  const fullName = (region: string, name: string) =>
    `projects/${PROJECT}/locations/${region}/services/${name}`;
  const hostOf = (name: string) => `${name}-abc123xyz-nw.a.run.app`;

  /** Half the operations finish at once, half after one poll. */
  const op = (response: unknown) => {
    const name = `projects/${PROJECT}/locations/${REGION}/operations/op${++opCount}`;
    if (opCount % 2 === 0) return { name, done: true, response };
    pendingOps.set(name, response);
    return { name, done: false };
  };

  const view = (region: string, s: Svc) => ({
    name: fullName(region, s.name),
    uri: `https://${hostOf(s.name)}`,
    etag: s.etag,
    labels: s.labels,
    annotations: s.annotations,
    template: s.template,
    traffic: s.traffic,
    latestReadyRevision: s.latestReadyRevision,
    trafficStatuses: s.traffic.map((t) => ({
      ...t,
      ...(t.tag ? { uri: `https://${t.tag}---${hostOf(s.name)}` } : {}),
    })),
  });
  const revView = (region: string, service: string, r: Rev) => ({
    name: `${fullName(region, service)}/revisions/${r.name}`,
    createTime: r.createTime,
    annotations: r.annotations,
    conditions: [{ type: "Ready", state: r.ready ? "CONDITION_SUCCEEDED" : "CONDITION_FAILED" }],
    containers: [{ image: r.image }],
  });

  const apply = (region: string, s: Svc, body: Record<string, unknown>) => {
    const template = body["template"] as Record<string, unknown> & { revision: string };
    const containers = template["containers"] as { image: string }[];
    const key = `${svcKey(region, s.name)}/${template.revision}`;
    if (!revisions.has(key)) {
      const ready = !(opts.failRevision?.(template.revision) ?? false);
      revisions.set(key, {
        name: template.revision,
        ready,
        image: containers[0]!.image,
        annotations: (template["annotations"] as Record<string, string>) ?? {},
        createTime: new Date(NOW + revisions.size * 1000).toISOString(),
      });
      if (!ready) {
        return { error: { code: 9, message: `${template.revision} failed its startup probe` } };
      }
      s.latestReadyRevision = fullName(region, s.name) + `/revisions/${template.revision}`;
    }
    s.template = template;
    s.traffic = body["traffic"] as Svc["traffic"];
    s.labels = body["labels"] as Record<string, string>;
    s.annotations = body["annotations"] as Record<string, string>;
    s.etag = `e${++etag}`;
    return null;
  };

  const call = async <T>(method: GcpDeployMethod, url: string, body?: unknown): Promise<T> => {
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname);
    log.push(`${method} ${u.host}${path}`);
    const b = (body ?? {}) as Record<string, unknown>;
    for (const host of opts.disabled ?? []) {
      if (u.host === host) throw new GoogleError(403, `${host} is switched off`, true);
    }
    let m: RegExpExecArray | null;

    if (u.host === "cloudresourcemanager.googleapis.com") {
      const asked = b["permissions"] as string[];
      const granted = new Set(opts.granted ?? asked);
      return { permissions: asked.filter((p) => granted.has(p)) } as T;
    }
    if (u.host === "run.googleapis.com" && path === `/v1/projects/${PROJECT}/locations`) {
      return { locations: [{ locationId: "europe-west2" }, { locationId: "us-central1" }] } as T;
    }
    if ((m = /^\/v2\/(projects\/.+\/operations\/.+)$/.exec(path)) && method === "GET") {
      const response = pendingOps.get(m[1]!);
      pendingOps.delete(m[1]!);
      return { name: m[1], done: true, response } as T;
    }
    if ((m = /^\/v1\/(projects\/.+\/operations\/.+)$/.exec(path)) && method === "GET") {
      return { name: m[1], done: true } as T;
    }
    // Cloud Run services
    if ((m = /^\/v2\/projects\/[^/]+\/locations\/([^/]+)\/services$/.exec(path))) {
      const region = m[1]!;
      if (method === "GET") {
        return {
          services: [...services.entries()]
            .filter(([k]) => k.startsWith(`${region}/`))
            .map(([, s]) => view(region, s)),
        } as T;
      }
      const id = u.searchParams.get("serviceId")!;
      if (services.has(svcKey(region, id))) throw new GoogleError(409, "already exists");
      const s: Svc = {
        name: id,
        uri: "",
        etag: "",
        labels: {},
        annotations: {},
        template: {},
        traffic: [],
        policy: { bindings: [], etag: "p0" },
      };
      services.set(svcKey(region, id), s);
      const failed = apply(region, s, b);
      return (failed ? { name: "x", done: true, ...failed } : op(view(region, s))) as T;
    }
    if (
      (m =
        /^\/v2\/projects\/[^/]+\/locations\/([^/]+)\/services\/([^/:]+)(:getIamPolicy|:setIamPolicy)?$/.exec(
          path,
        ))
    ) {
      const [, region, name, iam] = m;
      const s = services.get(svcKey(region!, name!));
      if (!s) throw new GoogleError(404, `service ${name} not found`);
      if (iam === ":getIamPolicy") return structuredClone(s.policy) as T;
      if (iam === ":setIamPolicy") {
        s.policy = { ...(b["policy"] as Svc["policy"]), etag: `p${++etag}` };
        return s.policy as T;
      }
      if (method === "GET") return view(region!, s) as T;
      if (method === "DELETE") {
        services.delete(svcKey(region!, name!));
        for (const k of [...revisions.keys()])
          if (k.startsWith(`${region}/${name}/`)) revisions.delete(k);
        return op({}) as T;
      }
      if (method === "PATCH") {
        if (b["etag"] !== s.etag) throw new GoogleError(409, "etag mismatch");
        const failed = apply(region!, s, b);
        return (failed ? { name: "x", done: true, ...failed } : op(view(region!, s))) as T;
      }
    }
    if (
      (m =
        /^\/v2\/projects\/[^/]+\/locations\/([^/]+)\/services\/([^/]+)\/revisions(?:\/([^/]+))?$/.exec(
          path,
        ))
    ) {
      const [, region, name, rev] = m;
      const prefix = `${region}/${name}/`;
      if (!rev) {
        return {
          revisions: [...revisions.entries()]
            .filter(([k]) => k.startsWith(prefix))
            .map(([, r]) => revView(region!, name!, r)),
        } as T;
      }
      const r = revisions.get(prefix + rev);
      if (!r) throw new GoogleError(404, `revision ${rev} not found`);
      if (method === "GET") return revView(region!, name!, r) as T;
      const s = services.get(svcKey(region!, name!))!;
      if (s.traffic.some((t) => t.revision === rev && (t.percent ?? 0) > 0)) {
        throw new GoogleError(400, "the revision serves traffic");
      }
      revisions.delete(prefix + rev);
      s.traffic = s.traffic.filter((t) => t.revision !== rev);
      return op({}) as T;
    }
    // Artifact Registry
    if (
      (m = /^\/v1\/projects\/[^/]+\/locations\/([^/]+)\/repositories(?:\/([^/]+))?(.*)$/.exec(path))
    ) {
      const [, region, repo, rest] = m;
      if (!repo) {
        repositories.set(region!, (b["labels"] as Record<string, string>) ?? {});
        return op({}) as T;
      }
      if (!rest && method === "GET") {
        const labels = repositories.get(region!);
        if (!labels) throw new GoogleError(404, "repository not found");
        return { labels } as T;
      }
      if (method === "DELETE") {
        const key = `${region}${rest}`;
        const found = [...versions].filter((v) => v === key || v.startsWith(`${key}/`));
        if (found.length === 0) throw new GoogleError(404, "not found");
        for (const v of found) versions.delete(v);
        return op({}) as T;
      }
    }
    // IAM
    if ((m = /^\/v1\/projects\/[^/]+\/serviceAccounts$/.exec(path)) && method === "POST") {
      const email = accountEmail(b["accountId"] as string, PROJECT);
      if (accounts.has(email)) throw new GoogleError(409, "exists");
      accounts.set(email, { policy: { bindings: [] } });
      return { email } as T;
    }
    if (
      (m = /^\/v1\/projects\/[^/]+\/serviceAccounts\/([^/:]+)(:getIamPolicy|:setIamPolicy)?$/.exec(
        path,
      ))
    ) {
      const [, email, iam] = m;
      const a = accounts.get(email!);
      if (!a) throw new GoogleError(404, `account ${email} not found`);
      if (iam === ":getIamPolicy") return structuredClone(a.policy) as T;
      if (iam === ":setIamPolicy") {
        a.policy = b["policy"] as typeof a.policy;
        return a.policy as T;
      }
      if (method === "DELETE") {
        accounts.delete(email!);
        return {} as T;
      }
      return { email } as T;
    }
    if ((m = /^\/v1\/projects\/-\/serviceAccounts\/([^/:]+):generateIdToken$/.exec(path))) {
      const a = accounts.get(m[1]!);
      if (!a) throw new GoogleError(404, "no such account");
      const may = a.policy.bindings.some(
        (x) =>
          x.role === "roles/iam.serviceAccountOpenIdTokenCreator" &&
          x.members.includes(`serviceAccount:${CLIENT}`),
      );
      if (!may || tokenRefusals-- > 0) throw new GoogleError(403, "getOpenIdToken denied");
      const payload = btoa(JSON.stringify({ aud: b["audience"], exp: NOW / 1000 + 3600 }))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      return { token: `eyJhbGciOiJSUzI1NiJ9.${payload}.sig` } as T;
    }
    throw new Error(`unexpected ${method} ${url}`);
  };

  const sleeps: number[] = [];
  const calls: GcpDeployCalls = {
    project: PROJECT,
    clientEmail: CLIENT,
    call,
    accessToken: async () => "ya29.test-access-token",
    download: async () => {
      throw new Error("set per test");
    },
    pushImage: async (target: RegistryPushTarget, image: OciLayoutImage) => {
      pushes.push(target);
      const region = target.registry.replace(/-docker\.pkg\.dev$/, "");
      const pkg = target.repository.split("/").pop();
      versions.add(`${region}/packages/${pkg}/versions/${image.manifestDigest}`);
      return { digest: image.manifestDigest };
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => NOW,
  };
  return {
    calls,
    services,
    revisions,
    accounts,
    repositories,
    versions,
    pushes,
    log,
    sleeps,
    resetOps: () => (pendingOps = new Map()),
  };
}

async function specFor(releaseId: string, over: Partial<DeploySpec> = {}) {
  const layout = await imageLayout();
  return {
    layout,
    spec: {
      target: "cloud-run",
      region: REGION,
      name: "iw-shop-main-web",
      releaseId,
      artifact: {
        kind: "container-image",
        url: ARTIFACT_URL,
        sha256: layout.sha256,
        sizeBytes: layout.archive.length,
      },
      port: 3000,
      start: null,
      healthCheckPath: "/healthz",
      memoryMb: 1024,
      timeoutSeconds: 300,
      env: { NODE_ENV: "production" },
      tags: { [DEPLOY_TAG]: "org_1", "infrawrench-hosting-project": "Proj_A" },
      ...over,
    } satisfies DeploySpec,
  };
}

async function deploy(
  g: ReturnType<typeof fakeGoogle>,
  releaseId: string,
  over: Partial<DeploySpec> = {},
) {
  const { spec, layout } = await specFor(releaseId, over);
  g.calls.download = async () => layout.archive;
  return cloudRunDeployVersion(g.calls, spec);
}

const svcOf = (g: ReturnType<typeof fakeGoogle>) => g.services.get(`${REGION}/iw-shop-main-web`)!;

// ---------------------------------------------------------------------------

describe("the declaration", () => {
  it("declares Cloud Run with verified limits and the bearer-http protocol", () => {
    const [t] = GCP_DEPLOY_TARGET.targets;
    expect(t).toMatchObject({
      id: "cloud-run",
      accepts: ["container-image"],
      invoke: "bearer-http",
      limits: {
        websockets: true,
        streaming: true,
        maxRequestBodyBytes: 33554432,
        maxDurationSeconds: 3600,
      },
    });
    expect(plugin.manifest.deployTarget).toBe(GCP_DEPLOY_TARGET);
    expect(plugin.manifest.egressHosts).toContain("*.pkg.dev");
  });
});

describe("names", () => {
  it("keeps a fitting deploy name and shortens a long one deterministically to 36", async () => {
    expect(await cloudRunServiceName("iw-shop-main-web")).toBe("iw-shop-main-web");
    const long = "iw-a-very-long-project-name-production-web-frontend";
    const a = await cloudRunServiceName(long);
    expect(a.length).toBeLessThanOrEqual(36);
    expect(a).toBe(await cloudRunServiceName(long));
    expect(a).not.toBe(await cloudRunServiceName(`${long}2`));
    expect(await cloudRunServiceName("IW_Shop")).toMatch(/^iw-shop-[0-9a-f]{8}$/);
  });

  it("names a release's tag and revision so the tag and service fit in 46", async () => {
    const service = await cloudRunServiceName("iw-a-very-long-project-name-production-web");
    const { tag, revision } = await releaseNames(service, "rel_123");
    expect(tag).toMatch(/^r[0-9a-f]{9}$/);
    expect(revision).toBe(`${service}-${tag}`);
    expect(tag.length + service.length).toBeLessThanOrEqual(46);
  });

  it("sizes CPU by memory and refuses variables Cloud Run keeps", async () => {
    expect([512, 4096, 8192, 16384, 24576, 32768].map(cpuFor)).toEqual([
      "1",
      "1",
      "2",
      "4",
      "6",
      "8",
    ]);
    const { spec } = await specFor("r1");
    expect(() => containerEnv({ ...spec, env: { PORT: "1" } })).toThrow(/PORT/);
    expect(() => containerEnv({ ...spec, env: { X_GOOGLE_A: "1" } })).toThrow(/X_GOOGLE_A/);
  });
});

describe("cloudRunPreflight", () => {
  it("passes with every permission and lists Cloud Run's regions", async () => {
    const g = fakeGoogle();
    const result = await cloudRunPreflight(g.calls, "cloud-run", REGION);
    expect(result).toEqual({
      ok: true,
      missing: [],
      problems: [],
      enabledRegions: ["europe-west2", "us-central1"],
    });
    // Nothing is written.
    expect(
      g.log.filter((l) => !l.startsWith("GET") && !/testIamPermissions|generateIdToken/.test(l)),
    ).toEqual([]);
  });

  it("names what the key lacks, a switched-off API and an unknown region", async () => {
    const g = fakeGoogle({
      granted: CLOUD_RUN_DEPLOY_PERMISSIONS.map((p) => p.permission).filter(
        (p) => p !== "run.services.setIamPolicy",
      ),
      disabled: ["iamcredentials.googleapis.com"],
    });
    const result = await cloudRunPreflight(g.calls, "cloud-run", "mars-north1");
    expect(result.ok).toBe(false);
    expect(result.missing.map((m) => m.permission)).toEqual(["run.services.setIamPolicy"]);
    expect(result.problems).toEqual([
      "Cloud Run does not serve mars-north1; choose another region",
      "iamcredentials.googleapis.com is switched off",
    ]);
    expect((await cloudRunPreflight(g.calls, "lambda")).problems[0]).toMatch(/no deploy target/);
  });
});

describe("cloudRunDeployVersion", () => {
  it("creates the repository, accounts and service, pushes the image and returns the tagged URL", async () => {
    const g = fakeGoogle();
    const v = await deploy(g, "rel_1");
    const { tag, revision } = await releaseNames("iw-shop-main-web", "rel_1");
    expect(v).toMatchObject({
      id: `projects/${PROJECT}/locations/${REGION}/services/iw-shop-main-web`,
      version: revision,
      region: REGION,
      data: {
        service: "iw-shop-main-web",
        tag,
        uri: `https://${tag}---iw-shop-main-web-abc123xyz-nw.a.run.app`,
        serviceUri: "https://iw-shop-main-web-abc123xyz-nw.a.run.app",
        releaseId: "rel_1",
      },
    });
    expect(g.pushes[0]).toMatchObject({
      registry: "europe-west2-docker.pkg.dev",
      repository: `${PROJECT}/${AR_REPOSITORY}/iw-shop-main-web`,
      tag,
      username: "oauth2accesstoken",
      password: "ya29.test-access-token",
    });
    expect(g.repositories.get(REGION)).toEqual({ [DEPLOY_TAG]: "org_1" });

    const s = svcOf(g);
    expect(s.labels[DEPLOY_TAG]).toBe("org_1");
    expect(s.traffic).toEqual([
      { type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION", revision, percent: 100, tag },
    ]);
    const container = (s.template["containers"] as Record<string, unknown>[])[0]!;
    expect(container).toMatchObject({
      image: expect.stringMatching(
        /^europe-west2-docker\.pkg\.dev\/shop-prod\/iw-hosting\/iw-shop-main-web@sha256:/,
      ),
      ports: [{ containerPort: 3000 }],
      env: [{ name: "NODE_ENV", value: "production" }],
      resources: { limits: { cpu: "1", memory: "1024Mi" } },
      startupProbe: { httpGet: { path: "/healthz", port: 3000 } },
    });
    // The image says how it starts, so the service does not.
    expect(container["command"]).toBeUndefined();
    expect(s.template["serviceAccount"]).toBe(accountEmail(RUNTIME_ACCOUNT_ID, PROJECT));

    // The router's account may invoke the service; the connection may mint its tokens.
    const invoker = accountEmail(await invokerAccountId(CLIENT), PROJECT);
    expect(s.policy.bindings).toEqual([
      { role: "roles/run.invoker", members: [`serviceAccount:${invoker}`] },
    ]);
    expect(g.accounts.get(invoker)!.policy.bindings).toEqual([
      { role: "roles/iam.serviceAccountOpenIdTokenCreator", members: [`serviceAccount:${CLIENT}`] },
    ]);
  });

  it("does nothing new when the same release is deployed again", async () => {
    const g = fakeGoogle();
    const first = await deploy(g, "rel_1");
    const before = g.log.length;
    const again = await deploy(g, "rel_1");
    expect(again).toEqual(first);
    const writes = g.log
      .slice(before)
      .filter((l) => !l.startsWith("GET") && !/getIamPolicy/.test(l));
    expect(writes).toEqual([]);
    expect(g.pushes).toHaveLength(1);
  });

  it("adds a later release with no traffic and its own tag, keeping the live one", async () => {
    const g = fakeGoogle();
    const v1 = await deploy(g, "rel_1");
    const v2 = await deploy(g, "rel_2");
    expect(svcOf(g).traffic).toEqual([
      {
        type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION",
        revision: v1.version,
        percent: 100,
        tag: v1.data!["tag"],
      },
      {
        type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION",
        revision: v2.version,
        percent: 0,
        tag: v2.data!["tag"],
      },
    ]);
    expect(v2.data!["uri"]).not.toBe(v1.data!["uri"]);
  });

  it("runs the start command only when the image has none", async () => {
    const g = fakeGoogle();
    const layout = await imageLayout(null);
    const { spec } = await specFor("rel_1", { start: "./server --port 3000" });
    g.calls.download = async () => layout.archive;
    await cloudRunDeployVersion(g.calls, {
      ...spec,
      artifact: { ...spec.artifact, sha256: layout.sha256, sizeBytes: layout.archive.length },
    });
    const container = (svcOf(g).template["containers"] as Record<string, unknown>[])[0]!;
    expect(container["command"]).toEqual(["/bin/sh", "-c", "./server --port 3000"]);
  });

  it("leaves a service it did not make alone, and refuses what Cloud Run cannot run", async () => {
    const g = fakeGoogle();
    await deploy(g, "rel_1");
    svcOf(g).labels = {};
    await expect(deploy(g, "rel_2")).rejects.toThrow(/not made by Infrawrench Hosting/);
    await expect(deploy(fakeGoogle(), "r", { memoryMb: 256 })).rejects.toThrow(/512 MiB/);
    await expect(deploy(fakeGoogle(), "r", { timeoutSeconds: 3601 })).rejects.toThrow(/3600/);
    await expect(
      deploy(fakeGoogle(), "r", {
        artifact: { kind: "zip", url: ARTIFACT_URL, sha256: "x", sizeBytes: 1 },
      }),
    ).rejects.toThrow(/container images/);
    await expect(
      deploy(fakeGoogle(), "r", {
        artifact: { kind: "container-image", url: ARTIFACT_URL, sha256: "00", sizeBytes: 1 },
      }),
    ).rejects.toThrow();
  });

  it("fails a revision that never becomes ready, and deploys the release again after", async () => {
    let fail = false;
    const g = fakeGoogle({ failRevision: () => fail });
    await deploy(g, "rel_1");
    fail = true;
    await expect(deploy(g, "rel_2")).rejects.toThrow(/startup probe/);
    fail = false;
    const v2 = await deploy(g, "rel_2");
    expect(g.revisions.get(`${REGION}/iw-shop-main-web/${v2.version}`)?.ready).toBe(true);
  });
});

describe("invoke details, promote and prune", () => {
  it("tells the router the tagged origin and Cloud Run's own token header", async () => {
    const g = fakeGoogle();
    const v = await deploy(g, "rel_1");
    expect(cloudRunInvokeDetails(v)).toEqual({
      protocol: "bearer-http",
      endpoint: v.data!["uri"],
      tokenHeader: "x-serverless-authorization",
    });
  });

  it("moves all traffic to a release and keeps every tag", async () => {
    const g = fakeGoogle();
    const v1 = await deploy(g, "rel_1");
    const v2 = await deploy(g, "rel_2");
    await cloudRunPromote(g.calls, v2);
    expect(svcOf(g).traffic).toEqual([
      {
        type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION",
        revision: v1.version,
        percent: 0,
        tag: v1.data!["tag"],
      },
      {
        type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION",
        revision: v2.version,
        percent: 100,
        tag: v2.data!["tag"],
      },
    ]);
    const before = g.log.length;
    await cloudRunPromote(g.calls, v2);
    expect(g.log.slice(before).filter((l) => l.startsWith("PATCH"))).toEqual([]);
  });

  it("refuses to prune the serving revision, prunes another with its image, and succeeds when it is gone", async () => {
    const g = fakeGoogle();
    const v1 = await deploy(g, "rel_1");
    const v2 = await deploy(g, "rel_2");
    await expect(cloudRunPrune(g.calls, v1)).rejects.toThrow(/serves iw-shop-main-web's traffic/);
    expect(g.revisions.has(`${REGION}/iw-shop-main-web/${v1.version}`)).toBe(true);

    const imagesBefore = g.versions.size;
    await cloudRunPrune(g.calls, v2);
    expect(g.revisions.has(`${REGION}/iw-shop-main-web/${v2.version}`)).toBe(false);
    expect(svcOf(g).traffic.map((t) => t.revision)).toEqual([v1.version]);
    // The two releases pushed the same image, which v1 still runs: it stays.
    expect(g.versions.size).toBe(imagesBefore);
    await cloudRunPrune(g.calls, v2);
  });

  it("deletes a pruned release's image when nothing else runs it", async () => {
    const g = fakeGoogle();
    const v1 = await deploy(g, "rel_1");
    const layout = await imageLayout(["node", "other.js"]);
    const { spec } = await specFor("rel_2");
    g.calls.download = async () => layout.archive;
    const v2 = await cloudRunDeployVersion(g.calls, {
      ...spec,
      artifact: { ...spec.artifact, sha256: layout.sha256, sizeBytes: layout.archive.length },
    });
    expect(g.versions.size).toBe(2);
    await cloudRunPromote(g.calls, v2);
    await cloudRunPrune(g.calls, v1);
    expect([...g.versions]).toEqual([
      `${REGION}/packages/iw-shop-main-web/versions/${layout.digest}`,
    ]);
  });
});

describe("cloudRunListTagged", () => {
  it("lists every revision of hosting's services with its exact release", async () => {
    const g = fakeGoogle();
    await deploy(g, "rel_A1");
    await deploy(g, "rel_A2");
    const tagged = await cloudRunListTagged(g.calls, DEPLOY_TAG, [REGION, "us-central1"]);
    expect(tagged.map((t) => t.tags[DEPLOY_RELEASE_TAG])).toEqual(["rel_A1", "rel_A2"]);
    expect(tagged[0]!.tags["infrawrench-hosting-project"]).toBe("Proj_A");
    expect(tagged[0]!.handle.data!["tag"]).toMatch(/^r[0-9a-f]{9}$/);
    expect(tagged[0]!.createdAt).toBeDefined();
  });
});

describe("cloudRunRouterCredentials", () => {
  it("mints an ID token for the router's account with the service URL as audience", async () => {
    const g = fakeGoogle({ tokenRefusals: 2 });
    const v = await deploy(g, "rel_1");
    const creds = await cloudRunRouterCredentials(g.calls, v);
    expect(Object.keys(creds).sort()).toEqual(["bearerToken", "expiresAt"]);
    expect(creds.expiresAt).toBe(new Date(NOW + 3_600_000).toISOString());
    const payload = JSON.parse(
      atob(creds.bearerToken!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")),
    );
    expect(payload.aud).toBe(v.data!["serviceUri"]);
    // A new grant takes a moment to reach the token service.
    expect(g.sleeps.filter((s) => s === 6000)).toHaveLength(2);
  });

  it("reads a token's expiry", () => {
    expect(jwtExpiry("a.b")).toBeNull();
    expect(jwtExpiry(`h.${btoa(JSON.stringify({ exp: 1 }))}.s`)).toBe("1970-01-01T00:00:01.000Z");
  });
});

describe("cloudRunTeardown", () => {
  it("removes the service and its images and, once nothing is left, the accounts", async () => {
    const g = fakeGoogle();
    await deploy(g, "rel_1");
    await cloudRunTeardown(g.calls, "cloud-run", REGION, "iw-shop-main-web");
    expect(g.services.size).toBe(0);
    expect(g.versions.size).toBe(0);
    expect(g.accounts.size).toBe(0);
    // Again: everything is gone already.
    await cloudRunTeardown(g.calls, "cloud-run", REGION, "iw-shop-main-web");
  });

  it("keeps the accounts while another hosted service remains, and leaves foreign ones alone", async () => {
    const g = fakeGoogle();
    await deploy(g, "rel_1");
    await deploy(g, "rel_x", { name: "iw-shop-main-api" });
    await cloudRunTeardown(g.calls, "cloud-run", REGION, "iw-shop-main-web");
    expect(g.accounts.size).toBe(2);
    g.services.get(`${REGION}/iw-shop-main-api`)!.labels = {};
    await expect(
      cloudRunTeardown(g.calls, "cloud-run", REGION, "iw-shop-main-api"),
    ).rejects.toThrow(/left as it is/);
  });
});

describe("handles from elsewhere", () => {
  it("refuses invoke details and credentials without the URLs a deploy records", async () => {
    const bare: DeployedVersion = { id: "x", version: "y", region: REGION, label: "cloud-run y" };
    expect(() => cloudRunInvokeDetails(bare)).toThrow(/URL/);
    await expect(cloudRunRouterCredentials(fakeGoogle().calls, bare)).rejects.toThrow(
      /service URL/,
    );
  });
});
