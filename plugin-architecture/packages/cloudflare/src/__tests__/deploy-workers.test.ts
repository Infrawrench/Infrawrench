/**
 * The Workers deploy target against an in-memory Cloudflare account that
 * records every write. No network.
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
  CLOUDFLARE_DEPLOY_TARGET,
  WORKERS_TARGET,
  WorkersApiError,
  workersAlias,
  workersDeployVersion,
  workersInvokeDetails,
  workersListTagged,
  workersPreflight,
  workersPromote,
  workersPrune,
  workersScriptName,
  workersTeardown,
  type WorkersDeployCalls,
  type WorkersMethod,
} from "../deploy-workers.js";

// ---------------------------------------------------------------------------
// A worker bundle
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();

function tarHeader(name: string, size: number): Uint8Array {
  const block = new Uint8Array(512);
  const put = (text: string, at: number) => block.set(encoder.encode(text), at);
  put(name, 0);
  put("0000644\0", 100);
  put("0000000\0", 108);
  put("0000000\0", 116);
  put(size.toString(8).padStart(11, "0") + "\0", 124);
  put("00000000000\0", 136);
  put("        ", 148);
  put("0", 156);
  put("ustar\u000000", 257);
  let sum = 0;
  for (const b of block) sum += b;
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return block;
}

async function tarGz(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === "string" ? encoder.encode(content) : content;
    parts.push(tarHeader(name, data.length));
    const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
    padded.set(data);
    parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  const tar = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    tar.set(p, at);
    at += p.length;
  }
  const stream = new Blob([tar]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const META = JSON.stringify({
  main_module: "index.js",
  compatibility_date: "2026-10-01",
  compatibility_flags: ["nodejs_compat"],
  assets_spa: true,
});

async function bundle(extra: Record<string, string> = {}) {
  const bytes = await tarGz({
    "./iw-worker.json": META,
    "./worker/index.js": "export default { fetch() { return new Response('hi'); } };",
    "./worker/index.js.map": "{}",
    "./assets/index.html": "<h1>hi</h1>",
    "./assets/app.css": "body{}",
    ...extra,
  });
  return { bytes, sha256: await sha256Hex(bytes) };
}

// ---------------------------------------------------------------------------
// A fake account
// ---------------------------------------------------------------------------

interface FakeVersion {
  id: string;
  number: number;
  metadata: { created_on: string; hasPreview: boolean };
  annotations: Record<string, string>;
  form: FormData | null;
}

interface FakeScript {
  tags: string[];
  versions: FakeVersion[];
  deployments: {
    id: string;
    created_on: string;
    versions: { version_id: string; percentage: number }[];
  }[];
  subdomain: { enabled: boolean; previews_enabled: boolean };
}

interface Write {
  method: WorkersMethod;
  path: string;
  body?: object | FormData;
  bearer?: string;
}

function fakeAccount(
  options: {
    artifact?: Uint8Array;
    subdomain?: string | null;
    scripts?: Record<string, Partial<FakeScript>>;
    refuse?: boolean;
    health?: number;
    hasPreview?: boolean;
    listAnnotations?: boolean;
  } = {},
) {
  const scripts = new Map<string, FakeScript>();
  for (const [name, s] of Object.entries(options.scripts ?? {})) {
    scripts.set(name, {
      tags: [],
      versions: [],
      deployments: [],
      subdomain: { enabled: true, previews_enabled: true },
      ...s,
    });
  }
  const writes: Write[] = [];
  const probes: string[] = [];
  let versionCounter = 0;
  const notFound = () => new WorkersApiError(404, [10007], "not found");
  const script = (name: string) => {
    const s = scripts.get(decodeURIComponent(name));
    if (!s) throw notFound();
    return s;
  };
  const calls: WorkersDeployCalls = {
    accountId: async () => "acct1",
    api: async <T>(
      method: WorkersMethod,
      path: string,
      body?: object | FormData,
      bearer?: string,
    ) => {
      if (options.refuse) throw new WorkersApiError(403, [10000], "Authentication error");
      if (method !== "GET")
        writes.push({ method, path, ...(body ? { body } : {}), ...(bearer ? { bearer } : {}) });
      const [route] = path.split("?");
      let m: RegExpExecArray | null;
      if (route === "/accounts/acct1/workers/subdomain") {
        if (options.subdomain === null) throw notFound();
        return { subdomain: options.subdomain ?? "acme" } as T;
      }
      if (route === "/accounts/acct1/workers/scripts" && method === "GET") {
        return [...scripts].map(([id, s]) => ({ id, tags: s.tags })) as T;
      }
      if (route === "/accounts/acct1/workers/assets/upload") {
        return { jwt: "completion-jwt" } as T;
      }
      if ((m = /^\/accounts\/acct1\/workers\/scripts\/([^/]+)$/.exec(route!))) {
        const name = decodeURIComponent(m[1]!);
        if (method === "PUT") {
          const meta = JSON.parse((body as FormData).get("metadata") as string) as {
            tags: string[];
          };
          scripts.set(name, {
            tags: meta.tags,
            versions: [
              {
                id: `v${++versionCounter}`,
                number: versionCounter,
                metadata: { created_on: "2026-12-01T00:00:00Z", hasPreview: true },
                annotations: {},
                form: body as FormData,
              },
            ],
            deployments: [
              {
                id: "d0",
                created_on: "2026-12-01T00:00:00Z",
                versions: [{ version_id: `v${versionCounter}`, percentage: 100 }],
              },
            ],
            subdomain: { enabled: false, previews_enabled: false },
          });
          return {} as T;
        }
        if (method === "DELETE") {
          script(name);
          scripts.delete(name);
          return null as T;
        }
      }
      if ((m = /^\/accounts\/acct1\/workers\/scripts\/([^/]+)\/(.+)$/.exec(route!))) {
        const s = script(m[1]!);
        const rest = m[2]!;
        if (rest === "script-settings") {
          if (method === "PATCH") s.tags = (body as { tags: string[] }).tags;
          return { tags: s.tags } as T;
        }
        if (rest === "subdomain") {
          if (method === "POST") s.subdomain = body as FakeScript["subdomain"];
          return s.subdomain as T;
        }
        if (rest === "assets-upload-session") {
          const manifest = (body as { manifest: Record<string, { hash: string }> }).manifest;
          return { jwt: "session-jwt", buckets: [Object.values(manifest).map((f) => f.hash)] } as T;
        }
        if (rest === "versions" && method === "GET") {
          return {
            items: [...s.versions].reverse().map((v) => ({
              id: v.id,
              number: v.number,
              metadata: v.metadata,
              ...(options.listAnnotations === false ? {} : { annotations: v.annotations }),
            })),
          } as T;
        }
        if (rest === "versions" && method === "POST") {
          const meta = JSON.parse((body as FormData).get("metadata") as string) as {
            annotations: Record<string, string>;
          };
          const v: FakeVersion = {
            id: `v${++versionCounter}`,
            number: versionCounter,
            metadata: {
              created_on: `2026-12-02T00:00:0${versionCounter}Z`,
              hasPreview: options.hasPreview ?? true,
            },
            annotations: meta.annotations,
            form: body as FormData,
          };
          s.versions.push(v);
          return { id: v.id, number: v.number, metadata: v.metadata } as T;
        }
        if ((m = /^versions\/(.+)$/.exec(rest))) {
          const v = s.versions.find((x) => x.id === m![1]);
          if (!v) throw notFound();
          return {
            id: v.id,
            number: v.number,
            metadata: v.metadata,
            annotations: v.annotations,
          } as T;
        }
        if (rest === "deployments" && method === "GET") return { deployments: s.deployments } as T;
        if (rest === "deployments" && method === "POST") {
          const d = body as { versions: { version_id: string; percentage: number }[] };
          s.deployments.push({
            id: `d${s.deployments.length}`,
            created_on: `2026-12-03T00:00:0${s.deployments.length}Z`,
            versions: d.versions,
          });
          return {} as T;
        }
      }
      throw new Error(`fake account: no route for ${method} ${path}`);
    },
    download: async () => options.artifact ?? new Uint8Array(),
    probe: async (url) => {
      probes.push(url);
      return options.health ?? 200;
    },
    sleep: async () => {},
  };
  return { calls, scripts, writes, probes };
}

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
    target: WORKERS_TARGET,
    region: "aws:eu-west-2",
    name: "iw-shop-main-web",
    releaseId: "rel_1",
    artifact: {
      kind: "worker-bundle",
      url: "https://artifacts.example/bundle.tar.gz",
      sha256: art.sha256,
      sizeBytes: art.bytes.length,
    },
    port: null,
    start: null,
    healthCheckPath: "/healthz",
    memoryMb: 128,
    timeoutSeconds: 60,
    env: { DATABASE_URL: "postgres://x", FEATURE: "on" },
    tags: TAGS,
    ...over,
  };
}

const SCRIPT = "iw-shop-main-web-aws-eu-west-2";
const OUR_TAGS = [
  "iwh-org-org_1",
  "iwh-project-proj_1",
  "iwh-env-env_1",
  "iwh-region-aws-eu-west-2",
];

// ---------------------------------------------------------------------------

describe("the declaration", () => {
  it("declares Workers with verified limits and placement regions", () => {
    const [target] = CLOUDFLARE_DEPLOY_TARGET.targets;
    expect(target).toMatchObject({
      id: "workers",
      accepts: ["worker-bundle"],
      invoke: "http",
      limits: {
        websockets: true,
        streaming: true,
        maxRequestBodyBytes: 100_000_000,
        maxDurationSeconds: null,
      },
    });
    const regions = target!.regions ?? [];
    expect(regions.length).toBeGreaterThan(20);
    for (const region of regions) {
      expect(region.id).toMatch(/^aws:[a-z]+-[a-z]+-\d$/);
      expect(region.place?.workersPlacement).toBe(region.id);
    }
  });
});

describe("names", () => {
  it("puts the region in the script name and shortens a long one deterministically", async () => {
    expect(await workersScriptName("iw-shop-main-web", "aws:eu-west-2")).toBe(SCRIPT);
    const long = await workersScriptName(
      "iw-a-very-long-project-name-production-web-frontend",
      "aws:ap-southeast-7",
    );
    expect(long.length).toBeLessThanOrEqual(51);
    expect(long).toMatch(/^[a-z0-9-]+-[0-9a-f]{8}$/);
    expect(
      await workersScriptName(
        "iw-a-very-long-project-name-production-web-frontend",
        "aws:ap-southeast-7",
      ),
    ).toBe(long);
    expect(await workersScriptName("IW_Shop", "aws:eu-west-2")).toMatch(
      /^iw-shop-aws-eu-west-2-[0-9a-f]{8}$/,
    );
  });

  it("gives each release an alias that starts with a letter and fits a preview hostname", async () => {
    const alias = await workersAlias("rel_1");
    expect(alias).toMatch(/^r[0-9a-f]{10}$/);
    expect(
      `${alias}-${await workersScriptName("x".repeat(80), "aws:ap-southeast-7")}`.length,
    ).toBeLessThanOrEqual(63);
  });
});

describe("workersPreflight", () => {
  it("passes with access and a workers.dev subdomain, without writing", async () => {
    const fake = fakeAccount();
    expect(await workersPreflight(fake.calls, "workers", "aws:eu-west-2")).toEqual({
      ok: true,
      missing: [],
      problems: [],
      enabledRegions: [],
    });
    expect(fake.writes).toEqual([]);
  });

  it("names the permission a refused token lacks", async () => {
    const result = await workersPreflight(fakeAccount({ refuse: true }).calls, "workers");
    expect(result.ok).toBe(false);
    expect(result.missing.map((m) => m.permission)).toEqual(["Workers Scripts Write"]);
  });

  it("says when the account has no workers.dev subdomain, and refuses unknown targets and regions", async () => {
    const none = await workersPreflight(fakeAccount({ subdomain: null }).calls, "workers");
    expect(none.ok).toBe(false);
    expect(none.problems[0]).toMatch(/workers\.dev subdomain/);
    expect((await workersPreflight(fakeAccount().calls, "pages")).problems).toEqual([
      'Cloudflare has no deploy target "pages".',
    ]);
    expect((await workersPreflight(fakeAccount().calls, "workers", "us-east-1")).ok).toBe(false);
  });
});

describe("workersDeployVersion", () => {
  it("creates the script, uploads assets and a tagged version with its alias, and checks health", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes });
    const version = await workersDeployVersion(fake.calls, spec(art));
    const alias = await workersAlias("rel_1");

    expect(fake.writes.map((w) => `${w.method} ${w.path}`)).toEqual([
      `PUT /accounts/acct1/workers/scripts/${SCRIPT}`,
      `POST /accounts/acct1/workers/scripts/${SCRIPT}/subdomain`,
      `POST /accounts/acct1/workers/scripts/${SCRIPT}/assets-upload-session`,
      "POST /accounts/acct1/workers/assets/upload?base64=true",
      `POST /accounts/acct1/workers/scripts/${SCRIPT}/versions`,
    ]);
    expect(fake.scripts.get(SCRIPT)!.tags).toEqual(OUR_TAGS);
    expect(fake.writes[1]!.body).toEqual({ enabled: true, previews_enabled: true });
    expect(fake.writes[3]!.bearer).toBe("session-jwt");

    const form = fake.writes[4]!.body as FormData;
    const metadata = JSON.parse(form.get("metadata") as string);
    expect(metadata).toMatchObject({
      main_module: "index.js",
      compatibility_date: "2026-10-01",
      compatibility_flags: ["nodejs_compat"],
      placement: { region: "aws:eu-west-2" },
      annotations: {
        "workers/tag": "rel_1",
        "workers/alias": alias,
        "workers/message": "Infrawrench Hosting release:rel_1",
      },
      assets: {
        jwt: "completion-jwt",
        config: {
          html_handling: "auto-trailing-slash",
          not_found_handling: "single-page-application",
        },
      },
    });
    expect(metadata.bindings).toEqual([
      { type: "secret_text", name: "DATABASE_URL", text: "postgres://x" },
      { type: "secret_text", name: "FEATURE", text: "on" },
      { type: "assets", name: "ASSETS" },
    ]);
    const main = form.get("index.js") as File;
    expect(main.type).toBe("application/javascript+module");
    expect((form.get("index.js.map") as File).type).toBe("application/source-map");
    expect(form.get("iw-worker.json")).toBeNull();

    // Nothing is deployed: the script still serves the placeholder.
    expect(fake.scripts.get(SCRIPT)!.deployments).toHaveLength(1);
    expect(fake.probes).toEqual([`https://${alias}-${SCRIPT}.acme.workers.dev/healthz`]);
    expect(version).toEqual({
      id: `acct1/${SCRIPT}`,
      version: "v2",
      region: "aws:eu-west-2",
      label: `workers ${SCRIPT} v2`,
      data: {
        accountId: "acct1",
        script: SCRIPT,
        subdomain: "acme",
        alias,
        releaseId: "rel_1",
        number: "2",
      },
    });
  });

  it("uploads the assets the documented way: base64 parts named by hash", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes });
    await workersDeployVersion(fake.calls, spec(art));
    const session = fake.writes[2]!.body as {
      manifest: Record<string, { hash: string; size: number }>;
    };
    const html = session.manifest["/index.html"]!;
    expect(html.size).toBe(11);
    // SHA-256 of the base64 content and the extension, 32 hex digits.
    const base64 = btoa("<h1>hi</h1>");
    expect(html.hash).toBe((await sha256Hex(encoder.encode(`${base64}html`))).slice(0, 32));
    const part = (fake.writes[3]!.body as FormData).get(html.hash) as File;
    expect(part.type).toBe("text/html");
    expect(await part.text()).toBe(base64);
  });

  it("writes nothing when the same release is deployed again", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes });
    const first = await workersDeployVersion(fake.calls, spec(art));
    const before = fake.writes.length;
    expect(await workersDeployVersion(fake.calls, spec(art))).toEqual(first);
    expect(fake.writes.length).toBe(before);
  });

  it("finds a repeated release when the version list leaves annotations off", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes, listAnnotations: false });
    const first = await workersDeployVersion(fake.calls, spec(art));
    const before = fake.writes.length;
    expect((await workersDeployVersion(fake.calls, spec(art))).version).toBe(first.version);
    expect(fake.writes.length).toBe(before);
  });

  it("uploads the next release as a new version beside the first, keeping tags users added", async () => {
    const art = await bundle();
    const fake = fakeAccount({
      artifact: art.bytes,
      scripts: { [SCRIPT]: { tags: ["iwh-org-org_1", "team-payments"] } },
    });
    const version = await workersDeployVersion(fake.calls, spec(art, { releaseId: "rel_2" }));
    expect(fake.writes.map((w) => `${w.method} ${w.path}`)).toEqual([
      `PATCH /accounts/acct1/workers/scripts/${SCRIPT}/script-settings`,
      `POST /accounts/acct1/workers/scripts/${SCRIPT}/assets-upload-session`,
      "POST /accounts/acct1/workers/assets/upload?base64=true",
      `POST /accounts/acct1/workers/scripts/${SCRIPT}/versions`,
    ]);
    expect(fake.scripts.get(SCRIPT)!.tags).toEqual([...OUR_TAGS, "team-payments"]);
    expect(version.data?.["alias"]).toBe(await workersAlias("rel_2"));
  });

  it("leaves a script it did not make, or another organization's, alone", async () => {
    const art = await bundle();
    const foreign = fakeAccount({ artifact: art.bytes, scripts: { [SCRIPT]: { tags: ["mine"] } } });
    await expect(workersDeployVersion(foreign.calls, spec(art))).rejects.toThrow(
      /not made by Infrawrench Hosting/,
    );
    const other = fakeAccount({
      artifact: art.bytes,
      scripts: { [SCRIPT]: { tags: ["iwh-org-org_2"] } },
    });
    await expect(workersDeployVersion(other.calls, spec(art))).rejects.toThrow(
      /another organization/,
    );
    expect([...foreign.writes, ...other.writes]).toEqual([]);
  });

  it("refuses an artifact that is not what the build recorded, before writing", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes });
    await expect(
      workersDeployVersion(fake.calls, spec({ ...art, sha256: "0".repeat(64) })),
    ).rejects.toThrow(/SHA-256/);
    const noMain = await tarGz({ "iw-worker.json": META, "worker/other.js": "" });
    const fake2 = fakeAccount({ artifact: noMain });
    await expect(
      workersDeployVersion(fake2.calls, spec({ bytes: noMain, sha256: await sha256Hex(noMain) })),
    ).rejects.toThrow(/no index\.js/);
    expect([...fake.writes, ...fake2.writes]).toEqual([]);
  });

  it("refuses variables a Worker cannot hold", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes });
    await expect(
      workersDeployVersion(fake.calls, spec(art, { env: { BIG: "x".repeat(6000) } })),
    ).rejects.toThrow(/5 KB/);
    await expect(
      workersDeployVersion(fake.calls, spec(art, { env: { ASSETS: "1" } })),
    ).rejects.toThrow(/assets binding/);
    expect(fake.writes).toEqual([]);
  });

  it("fails a version that does not pass its health check, after retrying", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes, health: 500 });
    await expect(workersDeployVersion(fake.calls, spec(art))).rejects.toThrow(
      /did not pass its health check on \/healthz: status 500/,
    );
    expect(fake.probes).toHaveLength(10);
  });

  it("says why a version with no preview URL cannot be hosted", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes, hasPreview: false });
    await expect(workersDeployVersion(fake.calls, spec(art))).rejects.toThrow(/Durable Object/);
  });

  it("says when the account has no workers.dev subdomain, before writing", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes, subdomain: null });
    await expect(workersDeployVersion(fake.calls, spec(art))).rejects.toThrow(
      /workers\.dev subdomain/,
    );
    expect(fake.writes).toEqual([]);
  });
});

describe("invoke details, promote and prune", () => {
  it("sends the router to the release's alias preview URL", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes });
    const version = await workersDeployVersion(fake.calls, spec(art));
    expect(workersInvokeDetails(version)).toEqual({
      protocol: "http",
      origin: `https://${await workersAlias("rel_1")}-${SCRIPT}.acme.workers.dev`,
      hostHeader: null,
    });
  });

  it("deploys a version to 100%, and writes nothing when it already serves everything", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes });
    const version = await workersDeployVersion(fake.calls, spec(art));
    const before = fake.writes.length;
    await workersPromote(fake.calls, version);
    expect(fake.writes.slice(before)).toEqual([
      {
        method: "POST",
        path: `/accounts/acct1/workers/scripts/${SCRIPT}/deployments`,
        body: {
          strategy: "percentage",
          versions: [{ version_id: version.version, percentage: 100 }],
          annotations: { "workers/message": "Infrawrench Hosting promoted release:rel_1" },
        },
      },
    ]);
    await workersPromote(fake.calls, version);
    expect(fake.writes.length).toBe(before + 1);
  });

  it("prunes nothing, since versions cannot be deleted", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes });
    const version = await workersDeployVersion(fake.calls, spec(art));
    const before = fake.writes.length;
    await workersPrune(fake.calls, version);
    expect(fake.writes.length).toBe(before);
  });
});

describe("workersListTagged", () => {
  it("lists what each hosted script serves, with its tags and release, in the asked regions", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes, scripts: { "someone-else": { tags: ["x"] } } });
    const version = await workersDeployVersion(fake.calls, spec(art));
    // Before a promote the script serves the placeholder, which is no release.
    expect(await workersListTagged(fake.calls, DEPLOY_TAG, ["aws:eu-west-2"])).toEqual([]);
    await workersPromote(fake.calls, version);
    const listed = await workersListTagged(fake.calls, DEPLOY_TAG, ["aws:eu-west-2"]);
    expect(listed).toEqual([
      {
        handle: version,
        tags: {
          [DEPLOY_TAG]: "org_1",
          [DEPLOY_PROJECT_TAG]: "proj_1",
          [DEPLOY_ENVIRONMENT_TAG]: "env_1",
          [DEPLOY_RELEASE_TAG]: "rel_1",
        },
        createdAt: "2026-12-02T00:00:02Z",
      },
    ]);
    expect(await workersListTagged(fake.calls, DEPLOY_TAG, ["aws:us-east-1"])).toEqual([]);
    expect(await workersListTagged(fake.calls, "something-else", [])).toEqual([]);
  });
});

describe("workersTeardown", () => {
  it("deletes the script, succeeds when it is gone, and leaves one it did not make", async () => {
    const art = await bundle();
    const fake = fakeAccount({ artifact: art.bytes });
    await workersDeployVersion(fake.calls, spec(art));
    await workersTeardown(fake.calls, "workers", "aws:eu-west-2", "iw-shop-main-web");
    expect(fake.writes.at(-1)).toEqual({
      method: "DELETE",
      path: `/accounts/acct1/workers/scripts/${SCRIPT}`,
    });
    expect(fake.scripts.has(SCRIPT)).toBe(false);
    await workersTeardown(fake.calls, "workers", "aws:eu-west-2", "iw-shop-main-web");

    const foreign = fakeAccount({ scripts: { [SCRIPT]: { tags: ["mine"] } } });
    await expect(
      workersTeardown(foreign.calls, "workers", "aws:eu-west-2", "iw-shop-main-web"),
    ).rejects.toThrow(/not made by Infrawrench Hosting/);
    expect(foreign.scripts.has(SCRIPT)).toBe(true);
  });
});
