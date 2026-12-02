import { describe, expect, it } from "vitest";
import { CredentialCache, credentialsKey, sealCredentials } from "../credentials";
import { Directory } from "../directory";
import { EnvironmentState, HostState, MemoryKv, type HostClaims } from "../state";
import { bundle } from "./fixtures";

function hosts(): { claims: HostClaims; host(h: string): HostState } {
  const objects = new Map<string, HostState>();
  const host = (h: string) => {
    let s = objects.get(h);
    if (!s) {
      s = new HostState(new MemoryKv());
      objects.set(h, s);
    }
    return s;
  };
  return {
    claims: {
      claim: async (h, env) => host(h).claim(env),
      release: async (h, env) => host(h).release(env),
    },
    host,
  };
}

describe("environment state", () => {
  it("points a bundle's hosts at it and releases the ones it drops", async () => {
    const h = hosts();
    const env = new EnvironmentState(new MemoryKv(), h.claims);
    await env.put(bundle({ hosts: ["a.example", "B.example."] }));
    expect(h.host("a.example").lookup()).toBe("env1");
    expect(h.host("b.example").lookup()).toBe("env1");
    const change = await env.put(bundle({ hosts: ["a.example"], publishedAt: 2 }));
    expect(change).toEqual({ added: [], removed: ["b.example"] });
    expect(h.host("b.example").lookup()).toBeNull();
  });

  it("leaves a host that another environment took", async () => {
    const h = hosts();
    const one = new EnvironmentState(new MemoryKv(), h.claims);
    await one.put(bundle({ hosts: ["shared.example"] }));
    h.host("shared.example").claim("env2");
    await one.remove("env1");
    expect(h.host("shared.example").lookup()).toBe("env2");
  });

  it("answers same, gone or the new bundle", async () => {
    const env = new EnvironmentState(new MemoryKv(), hosts().claims);
    expect(env.read(null)).toEqual({ status: "gone" });
    await env.put(bundle({ publishedAt: 5 }));
    expect(env.read(5)).toEqual({ status: "same" });
    expect(env.read(4).status).toBe("bundle");
  });
});

describe("directory cache", () => {
  it("caches a host's environment and revalidates the bundle cheaply", async () => {
    let now = 0;
    let lookups = 0;
    const reads: (number | null)[] = [];
    const b = bundle({ hosts: ["app.example.com"], publishedAt: 7 });
    const dir = new Directory(
      {
        lookupHost: async () => {
          lookups++;
          return "env1";
        },
        readBundle: async (_id, known) => {
          reads.push(known);
          return known === 7 ? { status: "same" } : { status: "bundle", bundle: b };
        },
      },
      () => now,
    );
    expect(await dir.resolve("App.Example.com")).toBe(b);
    now = 1_000;
    await dir.resolve("app.example.com");
    expect(reads).toEqual([null]);
    now = 5_000;
    await dir.resolve("app.example.com");
    expect(reads).toEqual([null, 7]);
    expect(lookups).toBe(1);
    now = 61_000;
    await dir.resolve("app.example.com");
    expect(lookups).toBe(2);
  });

  it("remembers an unknown host only briefly", async () => {
    let now = 0;
    let lookups = 0;
    const dir = new Directory(
      {
        lookupHost: async () => {
          lookups++;
          return null;
        },
        readBundle: async () => ({ status: "gone" }),
      },
      () => now,
    );
    expect(await dir.resolve("x.example")).toBeNull();
    now = 9_000;
    await dir.resolve("x.example");
    expect(lookups).toBe(1);
    now = 10_001;
    await dir.resolve("x.example");
    expect(lookups).toBe(2);
  });

  it("keeps serving its copy when the object does not answer", async () => {
    let now = 0;
    let fail = false;
    const b = bundle({ hosts: ["app.example.com"] });
    const dir = new Directory(
      {
        lookupHost: async () => "env1",
        readBundle: async () => {
          if (fail) throw new Error("overloaded");
          return { status: "bundle", bundle: b };
        },
      },
      () => now,
    );
    await dir.resolve("app.example.com");
    fail = true;
    now = 10_000;
    expect(await dir.resolve("app.example.com")).toBe(b);
  });

  it("stops serving a host its bundle no longer lists", async () => {
    const dir = new Directory({
      lookupHost: async () => "env1",
      readBundle: async () => ({ status: "bundle", bundle: bundle({ hosts: ["other.example"] }) }),
    });
    expect(await dir.resolve("app.example.com")).toBeNull();
  });
});

describe("credential cache", () => {
  it("opens sealed credentials and refuses them near expiry", async () => {
    const key = await credentialsKey(btoa(String.fromCharCode(...new Array<number>(32).fill(3))));
    expect(key).not.toBeNull();
    if (!key) return;
    let now = Date.UTC(2026, 11, 2, 12);
    const sealed = await sealCredentials(key, "k", {
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "not-a-real-secret",
      sessionToken: null,
      expiresAt: new Date(now + 5 * 60_000).toISOString(),
    });
    const cache = new CredentialCache(
      { get: async () => sealed, put: async () => {}, delete: async () => {} },
      key,
      () => now,
    );
    expect((await cache.get("k"))?.accessKeyId).toBe("AKIDEXAMPLE");
    now += 4.5 * 60_000;
    expect(await cache.get("k")).toBeNull();
  });

  it("refuses a key that is not 32 bytes", async () => {
    expect(await credentialsKey(btoa("short"))).toBeNull();
    expect(await credentialsKey(undefined)).toBeNull();
  });
});
