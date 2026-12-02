import { describe, expect, it } from "vitest";
import type { BackendCall } from "../backends";
import { IMMUTABLE, REVALIDATE, assetPath, looksHashed, serveStatic } from "../backends/static";
import { HOST, MemoryBucket, backendDeps, bundle, route, target } from "./fixtures";

const RELEASE = "p/proj1/r/r1/";
const SHARED = "p/proj1/shared/";

function call(
  path: string,
  spa: boolean,
  headers: Record<string, string> = {},
  method = "GET",
): BackendCall {
  const t = target({ kind: "static", prefix: RELEASE, spa });
  const url = new URL(`https://${HOST}${path}`);
  return {
    request: new Request(url, { method, headers }),
    url,
    bundle: bundle(),
    releaseId: "r1",
    route: route("all", "/*", [t]),
    target: t,
    traceId: "0".repeat(31) + "1",
  };
}

function serve(assets: MemoryBucket, c: BackendCall) {
  return serveStatic(c, backendDeps({ assets }));
}

describe("static lookup order", () => {
  it("reads the release prefix first", async () => {
    const assets = new MemoryBucket()
      .add(`${RELEASE}app.js`, "release")
      .add(`${SHARED}app.js`, "shared");
    const res = await serve(assets, call("/app.js", false));
    expect(await res.text()).toBe("release");
    expect(assets.gets).toEqual([`${RELEASE}app.js`]);
  });

  it("then the project's shared prefix, so an old page's hashed assets still load", async () => {
    const assets = new MemoryBucket().add(`${SHARED}assets/index-3f9a2c1b.js`, "old build");
    const res = await serve(assets, call("/assets/index-3f9a2c1b.js", false));
    expect(await res.text()).toBe("old build");
    expect(res.headers.get("cache-control")).toBe(IMMUTABLE);
    expect(assets.gets).toEqual([
      `${RELEASE}assets/index-3f9a2c1b.js`,
      `${SHARED}assets/index-3f9a2c1b.js`,
    ]);
  });

  it("serves a directory's index.html", async () => {
    const assets = new MemoryBucket()
      .add(`${RELEASE}index.html`, "home")
      .add(`${RELEASE}docs/index.html`, "docs");
    expect(await (await serve(assets, call("/", false))).text()).toBe("home");
    expect(await (await serve(assets, call("/docs/", false))).text()).toBe("docs");
    expect(await (await serve(assets, call("/docs", false))).text()).toBe("docs");
  });

  it("falls back to the SPA index for a document when spa is on", async () => {
    const assets = new MemoryBucket().add(`${RELEASE}index.html`, "spa shell");
    const res = await serve(assets, call("/settings/profile", true, { accept: "text/html" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("spa shell");
    expect(res.headers.get("cache-control")).toBe(REVALIDATE);
  });

  it("does not answer a missing script with the SPA index", async () => {
    const assets = new MemoryBucket().add(`${RELEASE}index.html`, "spa shell");
    const res = await serve(assets, call("/missing.js", true, { accept: "*/*" }));
    expect(res.status).toBe(404);
  });

  it("uses the release's 404.html when spa is off", async () => {
    const assets = new MemoryBucket()
      .add(`${RELEASE}index.html`, "home")
      .add(`${RELEASE}404.html`, "custom 404");
    const res = await serve(assets, call("/nope", false, { accept: "text/html" }));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("custom 404");
  });

  it("answers the router's 404 when there is no 404.html", async () => {
    const res = await serve(new MemoryBucket(), call("/nope", false));
    expect(res.status).toBe(404);
  });

  it("never looks outside the prefixes", async () => {
    const assets = new MemoryBucket();
    const res = await serve(assets, call("/%2e%2e/%2e%2e/secret", false));
    expect(res.status).toBe(404);
    expect(assets.gets.every((k) => k.startsWith(RELEASE) || k.startsWith(SHARED))).toBe(true);
    expect(assetPath("/a/%2e%2e/b")).toBeNull();
    expect(assetPath("/a%2Fb")).toBeNull();
  });
});

describe("static caching and conditionals", () => {
  it("revalidates unhashed files and HTML", async () => {
    const assets = new MemoryBucket().add(`${RELEASE}about.html`, "about");
    const res = await serve(assets, call("/about.html", false));
    expect(res.headers.get("cache-control")).toBe(REVALIDATE);
    expect(res.headers.get("etag")).toBeTruthy();
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("tells hashed names from plain ones", () => {
    expect(looksHashed("assets/index-3f9a2c1b.js")).toBe(true);
    expect(looksHashed("assets/chunk.a1b2c3d4e5.css")).toBe(true);
    expect(looksHashed("assets/my-component-library.js")).toBe(false);
    expect(looksHashed("report-final.pdf")).toBe(false);
    expect(looksHashed("logo.svg")).toBe(false);
  });

  it("answers 304 to a matching If-None-Match", async () => {
    const assets = new MemoryBucket().add(`${RELEASE}app.css`, "body{}");
    const first = await serve(assets, call("/app.css", false));
    const etag = first.headers.get("etag") ?? "";
    const res = await serve(assets, call("/app.css", false, { "if-none-match": etag }));
    expect(res.status).toBe(304);
    expect(res.body).toBeNull();
  });

  it("answers 412 to a failed If-Match", async () => {
    const assets = new MemoryBucket().add(`${RELEASE}app.css`, "body{}");
    const res = await serve(assets, call("/app.css", false, { "if-match": '"other"' }));
    expect(res.status).toBe(412);
  });

  it("answers 206 with Content-Range for a range", async () => {
    const assets = new MemoryBucket().add(`${RELEASE}video.mp4`, "0123456789");
    const res = await serve(assets, call("/video.mp4", false, { range: "bytes=2-5" }));
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await res.text()).toBe("2345");
  });

  it("answers HEAD without a body and refuses other methods", async () => {
    const assets = new MemoryBucket().add(`${RELEASE}app.js`, "x");
    const head = await serve(assets, call("/app.js", false, {}, "HEAD"));
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    expect((await serve(assets, call("/app.js", false, {}, "POST"))).status).toBe(405);
  });

  it("refuses a WebSocket upgrade", async () => {
    await expect(
      serve(new MemoryBucket(), call("/", false, { upgrade: "websocket" })),
    ).rejects.toMatchObject({
      status: 426,
    });
  });
});
