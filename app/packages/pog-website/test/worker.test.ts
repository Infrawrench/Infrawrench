import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contentType, handle, type DownloadObject, type Env } from "../src/worker.ts";

function env(files: Record<string, string>): Env {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    DOWNLOADS: {
      get: async (key: string): Promise<DownloadObject | null> => {
        const text = files[key];
        if (text === undefined) return null;
        return { body: new Response(text).body!, size: text.length, httpEtag: '"e"' };
      },
    },
  };
}

test("wrangler.jsonc binds everything the Worker reads and owns the custom domain", () => {
  const source = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  // JSONC: drop line comments and trailing commas.
  const config = JSON.parse(source.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"));
  assert.equal(config.assets.binding, "ASSETS");
  assert.deepEqual(config.assets.run_worker_first, ["/download/*"]);
  assert.deepEqual(
    config.r2_buckets.map((b: { binding: string }) => b.binding),
    ["DOWNLOADS"],
  );
  assert.deepEqual(config.routes, [{ pattern: "pog.infrawrench.com", custom_domain: true }]);
});

test("serves a build as an attachment", async () => {
  const res = await handle(
    new Request("https://pog.infrawrench.com/download/pog-linux-x64.tar.gz"),
    env({ "pog-linux-x64.tar.gz": "bytes" }),
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/gzip");
  assert.equal(
    res.headers.get("content-disposition"),
    'attachment; filename="pog-linux-x64.tar.gz"',
  );
  assert.equal(await res.text(), "bytes");
});

test("checksums are shown, not downloaded", async () => {
  const res = await handle(
    new Request("https://pog.infrawrench.com/download/pog-linux-x64.tar.gz.sha256"),
    env({ "pog-linux-x64.tar.gz.sha256": "abc  pog-linux-x64.tar.gz\n" }),
  );
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(res.headers.get("content-disposition"), null);
});

test("HEAD has headers and no body", async () => {
  const res = await handle(
    new Request("https://pog.infrawrench.com/download/pog-windows-x64.zip", { method: "HEAD" }),
    env({ "pog-windows-x64.zip": "zip" }),
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-length"), "3");
  assert.equal(await res.text(), "");
});

test("refuses folders, dot files, missing files and writes", async () => {
  const files = env({ "a/b": "x", ".env": "x" });
  for (const path of ["/download/a/b", "/download/.env", "/download/", "/download/missing.zip"]) {
    const res = await handle(new Request(`https://pog.infrawrench.com${path}`), files);
    assert.equal(res.status, 404, path);
  }
  const put = await handle(
    new Request("https://pog.infrawrench.com/download/x.zip", { method: "PUT", body: "x" }),
    files,
  );
  assert.equal(put.status, 405);
});

test("everything else is a static asset", async () => {
  const res = await handle(new Request("https://pog.infrawrench.com/"), env({}));
  assert.equal(await res.text(), "asset");
});

test("content types", () => {
  assert.equal(contentType("pog-macos-arm64.tar.gz"), "application/gzip");
  assert.equal(contentType("pog-windows-x64.zip"), "application/zip");
  assert.equal(contentType("version.txt"), "text/plain; charset=utf-8");
  assert.equal(contentType("pog"), "application/octet-stream");
});
