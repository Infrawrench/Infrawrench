import { describe, expect, it } from "vitest";
import {
  chooseHostingRelease,
  chooseHostingTarget,
  hostingFallbackAllowed,
  hostingIsDocumentRequest,
  hostingPathSpecificity,
  hostingReleaseSetCookie,
  hostingStickyValue,
  hostingTraceparent,
  hostingWorkerScriptTags,
  matchHostingRoute,
  parseHostingReleasePin,
  parseHostingWorkerScriptTags,
  readHostingReleaseCookie,
  type HostingCompiledRoute,
  type HostingCompiledTarget,
  type HostingRouterBundle,
} from "../index";

const target = (serviceName: string, weight = 100): HostingCompiledTarget => ({
  backend: { kind: "worker", script: `s-${serviceName}` },
  weight,
  placementKey: "infrawrench",
  serviceName,
});

const route = (
  id: string,
  path: string,
  extra: Partial<HostingCompiledRoute> = {},
): HostingCompiledRoute => ({
  id,
  host: null,
  path,
  methods: null,
  targets: [target(id)],
  fallback: null,
  limits: null,
  ...extra,
});

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

function bundle(extra: Partial<HostingRouterBundle> = {}): HostingRouterBundle {
  const table = (releaseId: string) => ({
    version: 1 as const,
    environmentId: "env",
    releaseId,
    routes: [route("r", "/*")],
  });
  return {
    version: 1,
    environmentId: "env",
    projectId: "proj",
    organizationId: "org",
    workerLimits: { cpuMs: 50, subrequests: 50 },
    hosts: ["shop.example.app"],
    currentReleaseId: "rel-2",
    tables: [table("rel-2"), table("rel-1"), table("rel-canary")],
    retainedUntil: { "rel-1": NOW + HOUR },
    releaseWeights: {},
    skewWindowSeconds: 24 * 3600,
    pinsRevokedBefore: null,
    publishedAt: NOW - 1000,
    ...extra,
  };
}

describe("hostingPathSpecificity", () => {
  it("ranks exact above prefixes and longer prefixes above shorter", () => {
    expect(hostingPathSpecificity("/a")).toBeGreaterThan(hostingPathSpecificity("/api/reports/*"));
    expect(hostingPathSpecificity("/api/reports/*")).toBeGreaterThan(
      hostingPathSpecificity("/api/*"),
    );
    expect(hostingPathSpecificity("/api/*")).toBeGreaterThan(hostingPathSpecificity("/*"));
    expect(hostingPathSpecificity("/long/exact/path")).toBeGreaterThan(
      hostingPathSpecificity("/x"),
    );
  });
});

describe("matchHostingRoute", () => {
  const routes = [
    route("all", "/*"),
    route("api", "/api/*"),
    route("reports", "/api/reports/*"),
    route("health", "/healthz"),
    route("posts", "/api/posts/*", { methods: ["POST"] }),
    route("admin-host", "/*", { host: "Admin.Example.com" }),
  ];
  const m = (path: string, method = "GET", host = "shop.example.app") =>
    matchHostingRoute(routes, { host, path, method })?.id ?? null;

  it("picks the most specific path", () => {
    expect(m("/")).toBe("all");
    expect(m("/about")).toBe("all");
    expect(m("/api/x")).toBe("api");
    expect(m("/api/reports/2026")).toBe("reports");
    expect(m("/healthz")).toBe("health");
    expect(m("/healthz/x")).toBe("all");
  });

  it("lets a prefix answer its bare directory", () => {
    expect(m("/api")).toBe("api");
    expect(m("/apiary")).toBe("all");
  });

  it("filters by method, case-insensitively", () => {
    expect(m("/api/posts/1", "post")).toBe("posts");
    expect(m("/api/posts/1", "GET")).toBe("api");
  });

  it("prefers host-specific routes over more specific general ones", () => {
    expect(m("/api/reports/1", "GET", "admin.example.com:443")).toBe("admin-host");
    expect(m("/api/reports/1", "GET", "ADMIN.example.com.")).toBe("admin-host");
  });

  it("keeps the earlier of two equal routes", () => {
    const two = [route("first", "/x/*"), route("second", "/x/*")];
    expect(matchHostingRoute(two, { host: "h", path: "/x/1", method: "GET" })?.id).toBe("first");
  });

  it("answers null when nothing matches", () => {
    expect(matchHostingRoute([route("a", "/a")], { host: "h", path: "/b", method: "GET" })).toBe(
      null,
    );
  });
});

describe("parseHostingReleasePin", () => {
  it("splits the release and the session", () => {
    expect(parseHostingReleasePin("rel-1.abc123")).toEqual({
      releaseId: "rel-1",
      session: "abc123",
    });
    expect(parseHostingReleasePin("rel-1")).toEqual({ releaseId: "rel-1", session: null });
  });
  it("refuses junk", () => {
    expect(parseHostingReleasePin(null)).toBe(null);
    expect(parseHostingReleasePin("  ")).toBe(null);
    expect(parseHostingReleasePin("a b")).toBe(null);
    expect(parseHostingReleasePin("../etc")).toBe(null);
  });
});

describe("chooseHostingRelease", () => {
  const choose = (b: HostingRouterBundle, cookie: string | null, header: string | null = null) =>
    chooseHostingRelease(b, { cookie, header, now: NOW, random: 0.5 });

  it("serves the current release with no pin and sets the cookie", () => {
    expect(choose(bundle(), null)).toEqual({
      releaseId: "rel-2",
      pinned: false,
      missing: false,
      setCookie: true,
    });
  });

  it("honours a pin to a retained release inside its window", () => {
    expect(choose(bundle(), "rel-1.sess")).toEqual({
      releaseId: "rel-1",
      pinned: true,
      missing: false,
      setCookie: false,
    });
  });

  it("honours a pin to the current release", () => {
    expect(choose(bundle(), "rel-2").pinned).toBe(true);
  });

  it("falls through when the window has passed", () => {
    const b = bundle({ retainedUntil: { "rel-1": NOW - 1 } });
    expect(choose(b, "rel-1")).toEqual({
      releaseId: "rel-2",
      pinned: false,
      missing: true,
      setCookie: true,
    });
  });

  it("falls through for a release the bundle no longer holds", () => {
    expect(choose(bundle(), "rel-0").missing).toBe(true);
  });

  it("falls through for a table with no retention entry and no weight", () => {
    expect(choose(bundle(), "rel-canary")).toMatchObject({ releaseId: "rel-2", missing: true });
  });

  it("ends pins to releases already retained when pins were revoked", () => {
    // rel-1's window began at NOW + HOUR - 24h, before the revocation.
    const b = bundle({ pinsRevokedBefore: NOW - 1000 });
    expect(choose(b, "rel-1")).toMatchObject({ releaseId: "rel-2", missing: true });
    // A release retained after the revocation keeps its pins.
    const later = bundle({ pinsRevokedBefore: NOW + HOUR - 24 * HOUR - 5 });
    expect(choose(later, "rel-1")).toMatchObject({ releaseId: "rel-1", pinned: true });
  });

  it("prefers the header over the cookie", () => {
    expect(choose(bundle(), "rel-2", "rel-1").releaseId).toBe("rel-1");
    expect(choose(bundle(), "rel-1", "  ").releaseId).toBe("rel-1");
  });

  it("splits new sessions by the canary weights", () => {
    const b = bundle({ releaseWeights: { "rel-canary": 10 } });
    const at = (random: number) =>
      chooseHostingRelease(b, { cookie: null, header: null, now: NOW, random }).releaseId;
    expect(at(0)).toBe("rel-canary");
    expect(at(0.0999)).toBe("rel-canary");
    expect(at(0.1)).toBe("rel-2");
    expect(at(0.99)).toBe("rel-2");
  });

  it("keeps a canary session on the canary", () => {
    const b = bundle({ releaseWeights: { "rel-canary": 10 } });
    expect(choose(b, "rel-canary.s")).toMatchObject({ releaseId: "rel-canary", pinned: true });
  });

  it("normalises weights that name the current release or exceed 100", () => {
    const b = bundle({ releaseWeights: { "rel-canary": 300, "rel-2": 100 } });
    const at = (random: number) =>
      chooseHostingRelease(b, { cookie: null, header: null, now: NOW, random }).releaseId;
    expect(at(0.74)).toBe("rel-canary");
    expect(at(0.76)).toBe("rel-2");
  });

  it("ignores weights for releases without a table", () => {
    const b = bundle({ releaseWeights: { "rel-ghost": 90 } });
    expect(
      chooseHostingRelease(b, { cookie: null, header: null, now: NOW, random: 0 }).releaseId,
    ).toBe("rel-2");
  });

  it("pins across two releases: old browsers stay, new ones get the new release", () => {
    const before = bundle({ currentReleaseId: "rel-1", retainedUntil: {} });
    const first = choose(before, null);
    expect(first.releaseId).toBe("rel-1");
    // The flip: rel-2 goes live, rel-1 is retained for the window.
    const after = bundle();
    expect(choose(after, "rel-1.s1").releaseId).toBe("rel-1");
    expect(choose(after, null).releaseId).toBe("rel-2");
  });
});

describe("chooseHostingTarget", () => {
  const split = route("split", "/*", {
    targets: [target("ours", 75), target("theirs", 25), target("off", 0)],
  });

  it("splits by weight", () => {
    expect(chooseHostingTarget(split, 0)?.serviceName).toBe("ours");
    expect(chooseHostingTarget(split, 0.74)?.serviceName).toBe("ours");
    expect(chooseHostingTarget(split, 0.76)?.serviceName).toBe("theirs");
    expect(chooseHostingTarget(split, 1)?.serviceName).toBe("theirs");
  });

  it("falls back to the first target when none is weighted, null when there are none", () => {
    expect(
      chooseHostingTarget(route("z", "/*", { targets: [target("a", 0)] }), 0.5)?.serviceName,
    ).toBe("a");
    expect(chooseHostingTarget(route("n", "/*", { targets: [] }), 0.5)).toBe(null);
  });

  it("is sticky for one session key", () => {
    const s = hostingStickyValue("rel-2.session-abc");
    expect(chooseHostingTarget(split, s)).toBe(chooseHostingTarget(split, s));
  });
});

describe("hostingStickyValue", () => {
  it("is stable and inside [0, 1)", () => {
    const values = ["", "a", "203.0.113.7", "rel.x".repeat(50)].map(hostingStickyValue);
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    expect(hostingStickyValue("abc")).toBe(hostingStickyValue("abc"));
    expect(hostingStickyValue("abc")).not.toBe(hostingStickyValue("abd"));
  });

  it("spreads sessions roughly evenly", () => {
    let low = 0;
    for (let i = 0; i < 2000; i++) if (hostingStickyValue(`session-${i}`) < 0.5) low++;
    expect(low).toBeGreaterThan(850);
    expect(low).toBeLessThan(1150);
  });
});

describe("hostingFallbackAllowed", () => {
  it("allows only safe methods", () => {
    for (const m of ["GET", "head", "OPTIONS"]) expect(hostingFallbackAllowed(m)).toBe(true);
    for (const m of ["POST", "PUT", "PATCH", "DELETE"])
      expect(hostingFallbackAllowed(m)).toBe(false);
  });
});

describe("hostingIsDocumentRequest", () => {
  it("trusts Sec-Fetch-Dest when sent", () => {
    expect(
      hostingIsDocumentRequest({ method: "GET", accept: null, secFetchDest: "document" }),
    ).toBe(true);
    expect(
      hostingIsDocumentRequest({ method: "GET", accept: "text/html", secFetchDest: "script" }),
    ).toBe(false);
    expect(hostingIsDocumentRequest({ method: "GET", accept: null, secFetchDest: "iframe" })).toBe(
      true,
    );
  });

  it("reads Accept otherwise", () => {
    expect(
      hostingIsDocumentRequest({
        method: "GET",
        accept: "text/html,application/xhtml+xml",
        secFetchDest: null,
      }),
    ).toBe(true);
    expect(
      hostingIsDocumentRequest({ method: "GET", accept: "application/json", secFetchDest: null }),
    ).toBe(false);
  });

  it("is never true for unsafe methods", () => {
    expect(
      hostingIsDocumentRequest({ method: "POST", accept: "text/html", secFetchDest: "document" }),
    ).toBe(false);
  });
});

describe("release cookie", () => {
  it("reads the value among other cookies", () => {
    expect(readHostingReleaseCookie("a=1; __iw_release=rel-1.s; b=2")).toBe("rel-1.s");
    expect(readHostingReleaseCookie('__iw_release="rel-1"')).toBe("rel-1");
    expect(readHostingReleaseCookie("x__iw_release=no; a=1")).toBe(null);
    expect(readHostingReleaseCookie("__iw_release=")).toBe(null);
    expect(readHostingReleaseCookie(null)).toBe(null);
  });

  it("writes a Secure, Lax, site-wide cookie that scripts can read", () => {
    const value = hostingReleaseSetCookie("rel-2", 86400.7, "sess");
    expect(value).toBe("__iw_release=rel-2.sess; Path=/; Max-Age=86400; Secure; SameSite=Lax");
    expect(value).not.toContain("HttpOnly");
    expect(hostingReleaseSetCookie("rel-2", -5)).toBe(
      "__iw_release=rel-2; Path=/; Max-Age=0; Secure; SameSite=Lax",
    );
  });

  it("round-trips through the reader and the pin parser", () => {
    const header = hostingReleaseSetCookie("rel-9", 60, "abc");
    const cookie = header.split(";")[0] ?? "";
    expect(parseHostingReleasePin(readHostingReleaseCookie(cookie))).toEqual({
      releaseId: "rel-9",
      session: "abc",
    });
  });
});

describe("hostingTraceparent", () => {
  const hex = (bytes: number) => "ab".repeat(bytes);
  const zeros = (bytes: number) => "00".repeat(bytes);

  it("starts a sampled trace with no parent", () => {
    expect(hostingTraceparent(hex, null)).toBe(`00-${"ab".repeat(16)}-${"ab".repeat(8)}-01`);
  });

  it("continues a valid parent's trace with a new span and its flags", () => {
    const parent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00";
    expect(hostingTraceparent(hex, parent)).toBe(
      `00-4bf92f3577b34da6a3ce929d0e0e4736-${"ab".repeat(8)}-00`,
    );
  });

  it("accepts a future version with extra fields", () => {
    const parent = "01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-extra";
    expect(hostingTraceparent(hex, parent)).toContain("4bf92f3577b34da6a3ce929d0e0e4736");
  });

  it("restarts on an invalid parent", () => {
    const fresh = `00-${"ab".repeat(16)}-${"ab".repeat(8)}-01`;
    for (const bad of [
      "ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      "00-00000000000000000000000000000000-00f067aa0ba902b7-01",
      "00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01",
      "00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01",
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-extra",
      "garbage",
    ]) {
      expect(hostingTraceparent(hex, bad)).toBe(fresh);
    }
  });

  it("never emits all-zero ids", () => {
    const value = hostingTraceparent(zeros, null);
    expect(value).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(value).not.toContain("-00000000000000000000000000000000-");
    expect(value).not.toContain("-0000000000000000-");
  });
});

describe("worker script tags", () => {
  it("round-trips and stays inside Cloudflare's tag rules", () => {
    const tags = hostingWorkerScriptTags({
      organizationId: "o1",
      projectId: "p1",
      environmentId: "e1",
      releaseId: "r1",
      serviceName: "web",
    });
    expect(tags.length).toBeLessThanOrEqual(8);
    for (const tag of tags) expect(tag).not.toMatch(/[,&:]/);
    expect(parseHostingWorkerScriptTags(tags)).toEqual({
      organizationId: "o1",
      projectId: "p1",
      environmentId: "e1",
      releaseId: "r1",
      serviceName: "web",
    });
    expect(parseHostingWorkerScriptTags(undefined).environmentId).toBe(null);
  });
});
