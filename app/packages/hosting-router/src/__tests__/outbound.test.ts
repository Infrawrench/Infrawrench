import { describe, expect, it } from "vitest";
import { egressRefusal } from "../egress-policy";
import { handleOutbound, type OutboundDeps } from "../outbound";
import { NOW, fakeDataset, fakeFetch } from "./fixtures";

const OWN = ["infrawrench.com"];
const refused = (u: string) => egressRefusal(new URL(u), OWN) !== null;

describe("egress policy", () => {
  it("refuses private, loopback, link-local and metadata addresses", () => {
    for (const u of [
      "http://localhost/",
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://10.1.2.3/",
      "http://172.20.0.1/",
      "http://192.168.1.1/",
      "http://100.64.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/",
      "http://printer.local/",
      "http://[::1]/",
      "http://[fd00::1]/",
      "http://[fe80::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[64:ff9b::a9fe:a9fe]/",
      "http://0.0.0.0/",
      "ftp://example.com/",
    ]) {
      expect(refused(u), u).toBe(true);
    }
  });

  it("refuses our own hostnames and their subdomains", () => {
    expect(refused("https://infrawrench.com/api")).toBe(true);
    expect(refused("https://router-admin.infrawrench.com/__iw/admin/bundles/x")).toBe(true);
    expect(refused("https://notinfrawrench.com/")).toBe(false);
  });

  it("allows the public internet", () => {
    for (const u of [
      "https://api.stripe.com/v1",
      "http://93.184.216.34/",
      "https://[2606:4700::1111]/",
    ]) {
      expect(refused(u), u).toBe(false);
    }
  });
});

function deps(overrides: Partial<OutboundDeps> = {}) {
  const { dataset, points } = fakeDataset();
  const d: OutboundDeps = {
    context: { organizationId: "org1", environmentId: "env1", releaseId: "r1", script: "s-r1" },
    ownHostnames: OWN,
    limiter: null,
    usage: dataset,
    fetch: fakeFetch(() => new Response("ok")).fetch,
    now: () => NOW,
    ...overrides,
  };
  return { d, points };
}

describe("outbound Worker", () => {
  it("passes a public request through unchanged and counts it", async () => {
    const { fetch, calls } = fakeFetch(
      () => new Response("hello", { headers: { "content-length": "5" } }),
    );
    const { d, points } = deps({ fetch });
    const res = await handleOutbound(
      new Request("https://api.example.com/x", { headers: { authorization: "Bearer theirs" } }),
      d,
    );
    expect(await res.text()).toBe("hello");
    expect(calls[0]?.request.headers.get("authorization")).toBe("Bearer theirs");
    expect([...(calls[0]?.request.headers.keys() ?? [])]).toEqual(["authorization"]);
    expect(points[0]?.blobs?.[0]).toBe("outbound");
    expect(points[0]?.doubles?.[2]).toBe(5);
  });

  it("refuses a private address with 403 and never calls out", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("secret"));
    const { d, points } = deps({ fetch });
    const res = await handleOutbound(new Request("http://169.254.169.254/latest/meta-data/"), d);
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
    expect(points[0]?.doubles?.[4]).toBe(1);
  });

  it("refuses a redirect to a private address", async () => {
    const { fetch, calls } = fakeFetch((r) =>
      r.url.startsWith("https://public.example")
        ? new Response(null, { status: 302, headers: { location: "http://10.0.0.5/admin" } })
        : new Response("internal"),
    );
    const { d } = deps({ fetch });
    const res = await handleOutbound(new Request("https://public.example/go"), d);
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it("follows a public redirect and drops credentials across origins", async () => {
    const { fetch, calls } = fakeFetch((r) =>
      r.url.startsWith("https://a.example")
        ? new Response(null, { status: 302, headers: { location: "https://b.example/next" } })
        : new Response("landed"),
    );
    const { d } = deps({ fetch });
    const res = await handleOutbound(
      new Request("https://a.example/start", { headers: { authorization: "Bearer theirs" } }),
      d,
    );
    expect(await res.text()).toBe("landed");
    expect(calls[1]?.request.headers.get("authorization")).toBeNull();
  });

  it("rate-limits per script", async () => {
    const keys: string[] = [];
    const { d } = deps({
      limiter: {
        limit: async ({ key }) => {
          keys.push(key);
          return { success: false };
        },
      },
    });
    const res = await handleOutbound(new Request("https://api.example.com/"), d);
    expect(res.status).toBe(429);
    expect(keys).toEqual(["s-r1"]);
  });
});
