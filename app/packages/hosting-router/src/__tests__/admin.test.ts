import { describe, expect, it } from "vitest";
import type { HostingRouterBundle } from "@infrawrench/client-core";
import { handleAdmin, type AdminDeps } from "../admin";
import { credentialsKey, openCredentials } from "../credentials";
import { MemoryBucket, bundle } from "./fixtures";

const TOKEN = "admin-token-for-tests-only";
/** 32 bytes of 9, base64; a fixed test key, not a real secret. */
const KEY = btoa(String.fromCharCode(...new Array<number>(32).fill(9)));

async function deps(overrides: Partial<AdminDeps> = {}) {
  const bundles = new Map<string, HostingRouterBundle>();
  const sealed = new Map<string, string>();
  const invalidated: string[] = [];
  const assets = new MemoryBucket();
  const d: AdminDeps = {
    token: TOKEN,
    bundles: {
      get: async (id) => bundles.get(id) ?? null,
      put: async (id, b) => {
        bundles.set(id, b);
      },
      delete: async (id) => bundles.delete(id),
    },
    vault: {
      get: async (k) => sealed.get(k) ?? null,
      put: async (k, v) => {
        sealed.set(k, v);
      },
      delete: async (k) => {
        sealed.delete(k);
      },
    },
    credentialsKey: await credentialsKey(KEY),
    assets,
    invalidate: (id) => invalidated.push(id),
    forgetCredentials: () => {},
    ...overrides,
  };
  return { d, bundles, sealed, invalidated, assets };
}

function req(method: string, path: string, body?: string, headers: Record<string, string> = {}) {
  return new Request(`https://router-admin.example${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...headers },
    ...(body !== undefined ? { body } : {}),
  });
}

describe("admin auth", () => {
  it("refuses a request without the bearer", async () => {
    const { d, bundles } = await deps();
    const res = await handleAdmin(
      new Request("https://router-admin.example/__iw/admin/bundles/env1", {
        method: "PUT",
        body: "{}",
      }),
      d,
    );
    expect(res.status).toBe(401);
    expect(bundles.size).toBe(0);
  });

  it("refuses a wrong bearer", async () => {
    const { d } = await deps();
    const res = await handleAdmin(
      new Request("https://router-admin.example/__iw/admin/bundles/env1", {
        headers: { authorization: "Bearer admin-token-for-tests-onlx" },
      }),
      d,
    );
    expect(res.status).toBe(401);
  });

  it("refuses everything when no token is configured", async () => {
    const { d } = await deps({ token: "" });
    const res = await handleAdmin(
      new Request("https://router-admin.example/__iw/admin/bundles/env1", {
        headers: { authorization: "Bearer " },
      }),
      d,
    );
    expect(res.status).toBe(401);
  });
});

describe("bundles", () => {
  it("stores a valid bundle, invalidates this isolate's copy and reads it back", async () => {
    const { d, invalidated } = await deps();
    const put = await handleAdmin(
      req("PUT", "/__iw/admin/bundles/env1", JSON.stringify(bundle())),
      d,
    );
    expect(put.status).toBe(204);
    expect(invalidated).toEqual(["env1"]);
    const got = await handleAdmin(req("GET", "/__iw/admin/bundles/env1"), d);
    expect(got.status).toBe(200);
    expect(((await got.json()) as HostingRouterBundle).currentReleaseId).toBe("r1");
  });

  it("refuses a bundle for another environment", async () => {
    const { d } = await deps();
    const res = await handleAdmin(
      req("PUT", "/__iw/admin/bundles/env2", JSON.stringify(bundle())),
      d,
    );
    expect(res.status).toBe(400);
  });

  it("refuses a static prefix outside the project", async () => {
    const { d } = await deps();
    const b = bundle();
    const bad = {
      ...b,
      tables: [
        {
          ...b.tables[0],
          routes: [
            {
              id: "all",
              host: null,
              path: "/*",
              methods: null,
              targets: [
                {
                  backend: { kind: "static", prefix: "p/other/r/r1/", spa: false },
                  weight: 100,
                  placementKey: "infrawrench",
                  serviceName: "web",
                },
              ],
              fallback: null,
              limits: null,
            },
          ],
        },
      ],
    };
    const res = await handleAdmin(req("PUT", "/__iw/admin/bundles/env1", JSON.stringify(bad)), d);
    expect(res.status).toBe(400);
  });

  it("answers 404 for an unknown environment and 204 for a delete", async () => {
    const { d } = await deps();
    expect((await handleAdmin(req("GET", "/__iw/admin/bundles/nope"), d)).status).toBe(404);
    expect((await handleAdmin(req("DELETE", "/__iw/admin/bundles/nope"), d)).status).toBe(204);
  });
});

describe("credentials", () => {
  const creds = {
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "not-a-real-secret-key-for-tests",
    sessionToken: null,
    expiresAt: "2026-12-02T13:00:00.000Z",
  };

  it("stores credentials sealed, never in the clear", async () => {
    const { d, sealed } = await deps();
    const res = await handleAdmin(
      req("PUT", "/__iw/admin/credentials/aws-acct-1", JSON.stringify(creds)),
      d,
    );
    expect(res.status).toBe(204);
    const value = sealed.get("aws-acct-1") ?? "";
    expect(value.startsWith("v1.")).toBe(true);
    expect(value).not.toContain("not-a-real-secret");
    const key = await credentialsKey(KEY);
    expect(key).not.toBeNull();
    if (key) expect(await openCredentials(key, "aws-acct-1", value)).toEqual(creds);
    // Sealed for one key, it does not open as another.
    if (key) expect(await openCredentials(key, "aws-acct-2", value)).toBeNull();
  });

  it("answers 503 when the router has no CREDENTIALS_KEY", async () => {
    const { d } = await deps({ credentialsKey: null });
    const res = await handleAdmin(
      req("PUT", "/__iw/admin/credentials/k", JSON.stringify(creds)),
      d,
    );
    expect(res.status).toBe(503);
  });

  it("refuses a malformed body", async () => {
    const { d } = await deps();
    const res = await handleAdmin(
      req("PUT", "/__iw/admin/credentials/k", JSON.stringify({ accessKeyId: "x" })),
      d,
    );
    expect(res.status).toBe(400);
  });
});

describe("assets", () => {
  it("says which keys are missing", async () => {
    const { d, assets } = await deps();
    assets.add("p/proj1/r/r1/index.html", "x");
    const res = await handleAdmin(
      req(
        "POST",
        "/__iw/admin/assets/missing",
        JSON.stringify({ keys: ["p/proj1/r/r1/index.html", "p/proj1/shared/a-1b2c3d4e.js"] }),
      ),
      d,
    );
    expect(await res.json()).toEqual({ missing: ["p/proj1/shared/a-1b2c3d4e.js"] });
  });

  it("uploads a file under its key and refuses a key outside p/", async () => {
    const { d, assets } = await deps();
    const ok = await handleAdmin(
      req("PUT", "/__iw/admin/assets/p/proj1/r/r1/app.js", "console.log(1)", {
        "content-type": "text/javascript",
        "content-length": "14",
      }),
      d,
    );
    expect(ok.status).toBe(204);
    expect(assets.objects.get("p/proj1/r/r1/app.js")?.contentType).toBe("text/javascript");
    const bad = await handleAdmin(
      req("PUT", "/__iw/admin/assets/elsewhere/app.js", "x", { "content-length": "1" }),
      d,
    );
    expect(bad.status).toBe(400);
  });

  it("deletes everything under a project prefix and refuses a shorter one", async () => {
    const { d, assets } = await deps();
    assets.add("p/proj1/r/r1/a", "1").add("p/proj1/shared/b", "2").add("p/proj2/r/r1/a", "3");
    expect((await handleAdmin(req("DELETE", "/__iw/admin/assets?prefix=p/proj1/"), d)).status).toBe(
      204,
    );
    expect([...assets.objects.keys()]).toEqual(["p/proj2/r/r1/a"]);
    expect((await handleAdmin(req("DELETE", "/__iw/admin/assets?prefix=p/"), d)).status).toBe(400);
  });
});
