import {
  DEPLOY_RELEASE_TAG,
  DEPLOY_TAG,
  deploySha256Hex,
  type DeploySpec,
  type HttpHostServices,
  type OciLayoutImage,
  type RegistryPushTarget,
} from "@infrawrench/plugin-base";
import { describe, expect, it } from "vitest";

import { createFlyApi } from "../api.js";
import {
  FLY_DEPLOY_TARGET,
  LIVE_METADATA,
  flyAppName,
  flyAppPrefix,
  flyDeployListTagged,
  flyDeployPreflight,
  flyDeployTeardown,
  flyDeployVersion,
  flyInvokeDetails,
  flyPromote,
  flyPrune,
  guestFor,
  machineConfigFor,
  secretValues,
  type FlyDeployCalls,
} from "../deploy-machines.js";
import { plugin } from "../plugin.js";

const ORG = "acme";
const encoder = new TextEncoder();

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
// A fake Fly
// ---------------------------------------------------------------------------

interface Machine {
  id: string;
  name: string;
  region: string;
  state: string;
  created_at: string;
  config: Record<string, unknown> & { metadata?: Record<string, string>; image?: string };
  checks: { name: string; status: string; output?: string }[];
  min_secrets_version?: number;
}

interface App {
  org: string;
  ips: { ip: string; shared?: boolean }[];
  machines: Machine[];
  secrets: Record<string, string>;
  secretsVersion: number;
}

function fakeFly(opts: { refuseApps?: number; failHealth?: boolean } = {}) {
  const apps = new Map<string, App>();
  const pushes: RegistryPushTarget[] = [];
  const log: string[] = [];
  let ids = 0;
  let polls = 0;

  const reply = (status: number, body: unknown) => ({
    status,
    headers: { "content-type": "application/json" },
    body: body === undefined ? "" : JSON.stringify(body),
  });

  const handle = (method: string, path: string, query: URLSearchParams, body: unknown) => {
    log.push(`${method} ${path}`);
    const b = (body ?? {}) as Record<string, unknown>;
    let m: RegExpExecArray | null;
    if (path === "/v1/apps" && method === "GET") {
      if (opts.refuseApps) return reply(opts.refuseApps, { error: "unauthorized" });
      return reply(200, {
        apps: [...apps.entries()]
          .filter(([, a]) => a.org === query.get("org_slug"))
          .map(([name]) => ({ name })),
        next_cursor: "",
      });
    }
    if (path === "/v1/apps" && method === "POST") {
      const name = b["app_name"] as string;
      if (apps.has(name)) return reply(422, { error: "name_taken", status: "name_taken" });
      apps.set(name, {
        org: b["org_slug"] as string,
        ips: [],
        machines: [],
        secrets: {},
        secretsVersion: 0,
      });
      return reply(201, { id: name });
    }
    if (path === "/v1/platform/regions") {
      return reply(200, { Regions: [{ code: "lhr" }, { code: "iad" }] });
    }
    if ((m = /^\/v1\/apps\/([^/]+)(.*)$/.exec(path))) {
      const name = m[1]!;
      const rest = m[2]!;
      const app = apps.get(name);
      if (!app) return reply(404, { error: "app not found" });
      if (rest === "" && method === "GET") {
        return reply(200, { name, organization: { slug: app.org } });
      }
      if (rest === "" && method === "DELETE") {
        apps.delete(name);
        return reply(202, undefined);
      }
      if (rest === "/ip_assignments") {
        if (method === "GET") return reply(200, { ips: app.ips });
        const type = b["type"] as string;
        app.ips.push(
          type === "shared_v4"
            ? { ip: "66.241.124.1", shared: true }
            : { ip: `2a09:8280:1::${app.ips.length}` },
        );
        return reply(200, {});
      }
      if (rest === "/secrets" && method === "POST") {
        Object.assign(app.secrets, b["values"]);
        app.secretsVersion++;
        return reply(200, { version: app.secretsVersion });
      }
      if (rest === "/machines" && method === "GET") return reply(200, app.machines);
      if (rest === "/machines" && method === "POST") {
        const config = b["config"] as Machine["config"];
        const machine: Machine = {
          id: `m${++ids}`,
          name: b["name"] as string,
          region: b["region"] as string,
          state: "created",
          created_at: "2026-12-02T12:00:00Z",
          config,
          checks: config["checks"]
            ? [{ name: "health", status: "critical", output: "connection refused" }]
            : [],
          ...(b["min_secrets_version"] !== undefined
            ? { min_secrets_version: b["min_secrets_version"] as number }
            : {}),
        };
        app.machines.push(machine);
        return reply(200, machine);
      }
      if ((m = /^\/machines\/([^/]+)$/.exec(rest)) && method === "GET") {
        const machine = app.machines.find((x) => x.id === m![1]);
        if (!machine) return reply(404, { error: "machine not found" });
        // Each read moves a new Machine along: started, then healthy.
        polls++;
        if (machine.state === "created") machine.state = "started";
        else if (machine.state === "started" && !opts.failHealth) {
          for (const c of machine.checks) c.status = "passing";
        }
        return reply(200, machine);
      }
      if ((m = /^\/machines\/([^/]+)\/metadata\/([^/]+)$/.exec(rest))) {
        const machine = app.machines.find((x) => x.id === m![1]);
        if (!machine) return reply(404, { error: "machine not found" });
        const meta = (machine.config.metadata ??= {});
        if (method === "POST") meta[m[2]!] = b["value"] as string;
        else delete meta[m[2]!];
        return reply(204, undefined);
      }
    }
    throw new Error(`fake Fly: unexpected ${method} ${path}`);
  };

  const http: HttpHostServices = {
    async request(req) {
      const url = new URL(req.url);
      const body = typeof req.body === "string" && req.body ? JSON.parse(req.body) : undefined;
      return handle(req.method, decodeURIComponent(url.pathname), url.searchParams, body);
    },
  };
  const sleeps: number[] = [];
  const calls: FlyDeployCalls = {
    api: createFlyApi({ token: "fly-test-token", http }),
    orgSlug: ORG,
    send: async <T>(method: "POST" | "DELETE", path: string, body?: unknown) => {
      const res = handle(method, path, new URLSearchParams(), body);
      if (res.status >= 300) throw Object.assign(new Error(res.body), { status: res.status });
      return (res.body ? JSON.parse(res.body) : {}) as T;
    },
    registryPassword: "fm2_test-token",
    download: async () => {
      throw new Error("set per test");
    },
    pushImage: async (target: RegistryPushTarget, image: OciLayoutImage) => {
      pushes.push(target);
      return { digest: image.manifestDigest };
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => Date.parse("2026-12-02T12:00:00Z") + polls * 2000,
  };
  return { calls, apps, pushes, log, sleeps };
}

async function specFor(releaseId: string, over: Partial<DeploySpec> = {}) {
  const layout = await imageLayout();
  return {
    layout,
    spec: {
      target: "machines",
      region: "lhr",
      name: "iw-shop-main-web",
      releaseId,
      artifact: {
        kind: "container-image",
        url: "https://artifacts.example.test/image.tar",
        sha256: layout.sha256,
        sizeBytes: layout.archive.length,
      },
      port: 3000,
      start: null,
      healthCheckPath: "/healthz",
      memoryMb: 512,
      timeoutSeconds: 300,
      env: { NODE_ENV: "production", DATABASE_URL: "postgres://example.invalid/db" },
      tags: { [DEPLOY_TAG]: "org_1", "infrawrench-hosting-project": "Proj_A" },
      ...over,
    } satisfies DeploySpec,
  };
}

async function deploy(
  f: ReturnType<typeof fakeFly>,
  releaseId: string,
  over: Partial<DeploySpec> = {},
) {
  const { spec, layout } = await specFor(releaseId, over);
  f.calls.download = async () => layout.archive;
  return flyDeployVersion(f.calls, spec);
}

// ---------------------------------------------------------------------------

describe("the declaration", () => {
  it("declares Fly Machines over plain HTTPS with Fly's limits", () => {
    expect(FLY_DEPLOY_TARGET.targets[0]).toMatchObject({
      id: "machines",
      accepts: ["container-image"],
      invoke: "http",
      limits: {
        websockets: true,
        streaming: true,
        maxRequestBodyBytes: null,
        maxDurationSeconds: null,
      },
    });
    expect(plugin.manifest.deployTarget).toBe(FLY_DEPLOY_TARGET);
    expect(plugin.manifest.egressHosts).toContain("registry.fly.io");
  });
});

describe("names and sizes", () => {
  it("gives each release an app of its own, unique to the organization and deploy name", async () => {
    const app = await flyAppName(ORG, "iw-shop-main-web", "rel_1");
    expect(app).toMatch(/^iw-shop-main-web-[0-9a-f]{6}-[0-9a-f]{8}$/);
    expect(app.startsWith(await flyAppPrefix(ORG, "iw-shop-main-web"))).toBe(true);
    expect(await flyAppName("other", "iw-shop-main-web", "rel_1")).not.toBe(app);
    expect(await flyAppName(ORG, "iw-shop-main-web", "rel_2")).not.toBe(app);
    const long = await flyAppName(ORG, `iw-${"x".repeat(80)}`, "rel_1");
    expect(long.length).toBeLessThanOrEqual(56);
  });

  it("sizes shared CPUs by memory and refuses what Fly cannot run", () => {
    expect([256, 2048, 4096, 8192, 16384].map((mb) => guestFor(mb).cpus)).toEqual([1, 1, 2, 4, 8]);
    expect(() => guestFor(300)).toThrow(/256 MB/);
    expect(() => guestFor(32768)).toThrow(/16 GB/);
    expect(() => secretValues({ "MY-VAR": "1" })).toThrow(/MY-VAR/);
  });

  it("idles the Machine to stopped behind TLS and checks its health", async () => {
    const { spec } = await specFor("rel_1");
    expect(machineConfigFor(spec, "registry.fly.io/app@sha256:1", null)).toMatchObject({
      services: [
        {
          internal_port: 3000,
          autostart: true,
          autostop: "stop",
          min_machines_running: 0,
          ports: [
            { port: 443, handlers: ["tls", "http"] },
            { port: 80, handlers: ["http"], force_https: true },
          ],
        },
      ],
      checks: { health: { type: "http", port: 3000, path: "/healthz" } },
      metadata: { [DEPLOY_TAG]: "org_1", [DEPLOY_RELEASE_TAG]: "rel_1" },
    });
  });
});

describe("flyDeployPreflight", () => {
  it("passes with an organization token and lists Fly's regions", async () => {
    const f = fakeFly();
    expect(await flyDeployPreflight(f.calls, "machines", "lhr")).toEqual({
      ok: true,
      missing: [],
      problems: [],
      enabledRegions: ["lhr", "iad"],
    });
    expect(f.log.every((l) => l.startsWith("GET"))).toBe(true);
  });

  it("names an app-scoped token, an unknown region and an unknown target", async () => {
    const f = fakeFly({ refuseApps: 401 });
    const result = await flyDeployPreflight(f.calls, "machines", "xyz");
    expect(result.missing.map((m) => m.permission)).toEqual(["Organization token"]);
    expect(result.problems).toEqual(["Fly.io has no region `xyz`; choose another region"]);
    expect((await flyDeployPreflight(f.calls, "lambda")).problems[0]).toMatch(/no deploy target/);
  });
});

describe("flyDeployVersion", () => {
  it("makes the release's app, addresses, image, secrets and a healthy Machine", async () => {
    const f = fakeFly();
    const v = await deploy(f, "rel_1");
    const app = await flyAppName(ORG, "iw-shop-main-web", "rel_1");
    expect(v).toMatchObject({
      id: app,
      version: "m1",
      region: "lhr",
      data: { app, machine: "m1", releaseId: "rel_1", hostname: `${app}.fly.dev` },
    });
    const made = f.apps.get(app)!;
    expect(made.org).toBe(ORG);
    expect(made.ips.map((ip) => (ip.shared ? "shared_v4" : "v6"))).toEqual(["shared_v4", "v6"]);
    expect(f.pushes[0]).toEqual({
      registry: "registry.fly.io",
      repository: app,
      tag: "release",
      username: "x",
      password: "fm2_test-token",
    });
    // Variables are Fly secrets, never in the Machine's config.
    expect(made.secrets).toEqual({
      NODE_ENV: "production",
      DATABASE_URL: "postgres://example.invalid/db",
    });
    const machine = made.machines[0]!;
    expect(machine.min_secrets_version).toBe(1);
    expect(machine.config["env"]).toBeUndefined();
    expect(machine.config.image).toMatch(new RegExp(`^registry\\.fly\\.io/${app}@sha256:`));
    expect(machine.config["init"]).toBeUndefined();
    expect(machine.checks[0]!.status).toBe("passing");
  });

  it("does nothing new when the same release is deployed again", async () => {
    const f = fakeFly();
    const first = await deploy(f, "rel_1");
    const before = f.log.length;
    expect(await deploy(f, "rel_1")).toEqual(first);
    expect(f.log.slice(before).filter((l) => !l.startsWith("GET"))).toEqual([]);
    expect(f.pushes).toHaveLength(1);
  });

  it("keeps the earlier release's app serving beside a new one", async () => {
    const f = fakeFly();
    const v1 = await deploy(f, "rel_1");
    const v2 = await deploy(f, "rel_2");
    expect(v2.id).not.toBe(v1.id);
    expect(f.apps.has(v1.id) && f.apps.has(v2.id)).toBe(true);
    expect(flyInvokeDetails(v2)).toEqual({
      protocol: "http",
      origin: `https://${v2.id}.fly.dev`,
      hostHeader: null,
    });
  });

  it("runs the start command only when the image has none", async () => {
    const f = fakeFly();
    const layout = await imageLayout(null);
    const { spec } = await specFor("rel_1", { start: "./server" });
    f.calls.download = async () => layout.archive;
    await flyDeployVersion(f.calls, {
      ...spec,
      artifact: { ...spec.artifact, sha256: layout.sha256, sizeBytes: layout.archive.length },
    });
    const machine = [...f.apps.values()][0]!.machines[0]!;
    expect(machine.config["init"]).toEqual({ entrypoint: ["/bin/sh", "-c"], cmd: ["./server"] });
  });

  it("fails a Machine that never passes its health check, naming why", async () => {
    const f = fakeFly({ failHealth: true });
    await expect(deploy(f, "rel_1")).rejects.toThrow(/within five minutes: connection refused/);
  });

  it("refuses an app in another organization and what Fly cannot run", async () => {
    const f = fakeFly();
    const app = await flyAppName(ORG, "iw-shop-main-web", "rel_1");
    f.apps.set(app, { org: "someone-else", ips: [], machines: [], secrets: {}, secretsVersion: 0 });
    await expect(deploy(f, "rel_1")).rejects.toThrow(/another organization/);
    await expect(deploy(fakeFly(), "r", { memoryMb: 100 })).rejects.toThrow(/256 MB/);
    await expect(
      deploy(fakeFly(), "r", {
        artifact: { kind: "zip", url: "https://a.test/x", sha256: "x", sizeBytes: 1 },
      }),
    ).rejects.toThrow(/container images/);
  });
});

describe("promote and prune", () => {
  it("marks the promoted release and unmarks the one before", async () => {
    const f = fakeFly();
    const v1 = await deploy(f, "rel_1");
    const v2 = await deploy(f, "rel_2");
    await flyPromote(f.calls, v1);
    await flyPromote(f.calls, v2);
    const live = (id: string) => f.apps.get(id)!.machines[0]!.config.metadata?.[LIVE_METADATA];
    expect(live(v2.id)).toBe("true");
    expect(live(v1.id)).toBeUndefined();
  });

  it("refuses to prune the promoted release, prunes another, and succeeds when it is gone", async () => {
    const f = fakeFly();
    const v1 = await deploy(f, "rel_1");
    const v2 = await deploy(f, "rel_2");
    await flyPromote(f.calls, v2);
    await expect(flyPrune(f.calls, v2)).rejects.toThrow(/serves; promote another release first/);
    expect(f.apps.has(v2.id)).toBe(true);
    await flyPrune(f.calls, v1);
    expect(f.apps.has(v1.id)).toBe(false);
    await flyPrune(f.calls, v1);
  });
});

describe("flyDeployListTagged", () => {
  it("lists every release with its tags, without the live mark", async () => {
    const f = fakeFly();
    const v1 = await deploy(f, "rel_1");
    await deploy(f, "rel_2");
    await flyPromote(f.calls, v1);
    const tagged = await flyDeployListTagged(f.calls, DEPLOY_TAG);
    expect(tagged.map((t) => t.tags[DEPLOY_RELEASE_TAG])).toEqual(["rel_1", "rel_2"]);
    expect(tagged[0]!.tags).toEqual({
      [DEPLOY_TAG]: "org_1",
      "infrawrench-hosting-project": "Proj_A",
      [DEPLOY_RELEASE_TAG]: "rel_1",
    });
    expect(tagged[0]!.handle.data!["releaseId"]).toBe("rel_1");
  });
});

describe("flyDeployTeardown", () => {
  it("deletes every release app of the service, and nothing of another", async () => {
    const f = fakeFly();
    await deploy(f, "rel_1");
    await deploy(f, "rel_2");
    const api = await deploy(f, "rel_x", { name: "iw-shop-main-api" });
    await flyDeployTeardown(f.calls, "machines", "lhr", "iw-shop-main-web");
    expect([...f.apps.keys()]).toEqual([api.id]);
    await flyDeployTeardown(f.calls, "machines", "lhr", "iw-shop-main-web");
  });

  it("leaves an app running Machines it did not make", async () => {
    const f = fakeFly();
    const v = await deploy(f, "rel_1");
    f.apps.get(v.id)!.machines[0]!.config.metadata = {};
    await expect(flyDeployTeardown(f.calls, "machines", "lhr", "iw-shop-main-web")).rejects.toThrow(
      /left as it is/,
    );
  });
});
