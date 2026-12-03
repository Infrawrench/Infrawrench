import { describe, expect, it } from "vitest";
import { scanRepositoryCommit } from "../scan";
import { FakeGithub, memoryCache } from "./fake-github";

const RSA_JS = `import { generateKeyPairSync } from "node:crypto";
export const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
`;
const EC_GO = `package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
)

func key() (*ecdsa.PrivateKey, error) {
	return ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
}
`;
const PRIVATE_KEY = `-----BEGIN RSA PRIVATE KEY-----
${"QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n".repeat(4)}-----END RSA PRIVATE KEY-----
`;

const target = { installationId: 7, repo: "acme/api", commitSha: "c1" };

function repo(files: Record<string, string | Uint8Array>) {
  const github = new FakeGithub();
  const fake = github.setRepo("acme/api", files, "c1");
  return { github, fake };
}

describe("scanRepositoryCommit", () => {
  it("scans the files the scanner has rules for and counts the rest by reason", async () => {
    const { github } = repo({
      "src/keys.js": RSA_JS,
      "cmd/key.go": EC_GO,
      "README.md": "nothing here",
      "node_modules/x/index.js": RSA_JS,
      "pnpm-lock.yaml": "lockfileVersion: 9",
      "logo.png": "not really a png",
    });
    const store = memoryCache();
    const out = await scanRepositoryCommit(target, { github, cache: store.cache });

    expect(out.complete).toBe(true);
    expect(
      out.assets.map((a) => [a.location.kind === "file" && a.location.path, a.algorithm]),
    ).toEqual(
      expect.arrayContaining([
        ["src/keys.js", "RSA"],
        ["cmd/key.go", "ECDSA"],
      ]),
    );
    expect(out.assets.every((a) => a.source === "static")).toBe(true);
    // Dependency directories, lockfiles and files with no rules are counted, never fetched.
    expect(out.skippedCounts["excluded-directory"]).toBe(1);
    expect(out.skippedCounts["lockfile"]).toBe(1);
    expect(out.skippedCounts["unsupported"]).toBeGreaterThanOrEqual(1);
    expect(github.calls.blob).toBe(out.stats.candidates);
    expect(out.capsHit).toEqual([]);
    expect(out.filesScanned).toBe(out.stats.candidates);
  });

  it("fetches nothing on a second scan of the same tree, and only the changed blob after a push", async () => {
    const { github, fake } = repo({ "src/keys.js": RSA_JS, "cmd/key.go": EC_GO });
    const store = memoryCache();
    const first = await scanRepositoryCommit(target, { github, cache: store.cache });
    expect(github.calls.blob).toBe(2);
    expect(store.saved).toBe(2);

    const again = await scanRepositoryCommit(target, { github, cache: store.cache });
    expect(github.calls.blob).toBe(2);
    expect(again.stats.cacheHits).toBe(2);
    expect(again.assets).toEqual(first.assets);

    // A push that changes one file and removes nothing else.
    fake.files.set("cmd/key.go", `${EC_GO}\n// a comment\n`);
    const pushed = await scanRepositoryCommit(
      { ...target, commitSha: "c2" },
      { github, cache: store.cache },
    );
    expect(github.calls.blob).toBe(3);
    expect(pushed.stats.cacheHits).toBe(1);
    // The old blob's result is dropped: the tree no longer has it.
    expect(store.removed).toBe(1);
    expect(store.rows.size).toBe(2);
  });

  it("keys the cache on the path as well as the blob", async () => {
    const { github } = repo({ "a/keys.js": RSA_JS, "b/keys.js": RSA_JS });
    const store = memoryCache();
    const out = await scanRepositoryCommit(target, { github, cache: store.cache });
    expect(store.rows.size).toBe(2);
    expect(
      out.assets.map((a) => (a.location.kind === "file" ? a.location.path : "")).sort(),
    ).toEqual(expect.arrayContaining(["a/keys.js", "b/keys.js"]));
  });

  it("reports every cap it hits and never reads past one", async () => {
    const { github, fake } = repo({
      "a.js": RSA_JS,
      "b.js": RSA_JS,
      "c.js": RSA_JS,
      "0huge.js": "x",
    });
    fake.statedSizes = new Map([["0huge.js", 5_000_000]]);
    fake.truncated = true;
    const store = memoryCache();
    const out = await scanRepositoryCommit(target, {
      github,
      cache: store.cache,
      limits: { maxFiles: 2, maxAssets: 1 },
    });
    expect(out.capsHit).toEqual(["assets", "file-count", "file-size", "tree"]);
    expect(out.skippedCounts["file-cap"]).toBe(1);
    expect(out.skippedCounts["too-large"]).toBe(1);
    expect(out.assets).toHaveLength(1);
    // Two files were inside the caps; nothing else was fetched.
    expect(github.calls.blob).toBe(2);
    expect(out.filesScanned).toBe(2);
  });

  it("reports the total bytes cap", async () => {
    const { github } = repo({ "a.js": RSA_JS, "b.js": RSA_JS });
    const out = await scanRepositoryCommit(target, {
      github,
      cache: memoryCache().cache,
      limits: { maxTotalBytes: RSA_JS.length + 10 },
    });
    expect(out.capsHit).toEqual(["total-bytes"]);
    expect(out.skippedCounts["total-bytes-cap"]).toBe(1);
  });

  it("reads many missing files from one archive download instead of blob by blob", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 12; i++) files[`src/k${i}.js`] = `${RSA_JS}// ${i}\n`;
    const { github } = repo(files);
    const store = memoryCache();
    const out = await scanRepositoryCommit(target, {
      github,
      cache: store.cache,
      limits: { maxBlobFetches: 5 },
    });
    expect(out.complete).toBe(true);
    expect(out.stats.usedArchive).toBe(true);
    expect(github.calls.archive).toBe(1);
    expect(github.calls.blob).toBe(0);
    expect(out.filesScanned).toBe(12);
    expect(store.rows.size).toBe(12);
  });

  it("does not take archive bytes that are not the blob the tree names", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 8; i++) files[`src/k${i}.js`] = `${RSA_JS}// ${i}\n`;
    const { github } = repo(files);
    // The archive rewrites one file (export-subst) and leaves one out (export-ignore).
    github.archiveRewrites.set("src/k0.js", "// substituted, with no key in it\n");
    github.archiveOmits.add("src/k1.js");
    const store = memoryCache();
    const out = await scanRepositoryCommit(target, {
      github,
      cache: store.cache,
      limits: { maxBlobFetches: 3 },
    });
    expect(out.complete).toBe(true);
    // Both were then read as blobs, so both are in the inventory as they are in the repository.
    expect(github.calls.blob).toBe(2);
    expect(out.filesScanned).toBe(8);
    const paths = new Set(
      out.assets.map((a) => (a.location.kind === "file" ? a.location.path : "")),
    );
    expect(paths.has("src/k0.js")).toBe(true);
    expect(paths.has("src/k1.js")).toBe(true);
  });

  it("counts a file GitHub would not give as unread and does not cache that", async () => {
    const { github, fake } = repo({ "a.js": RSA_JS });
    const original = github.getBlob.bind(github);
    github.getBlob = async () => null;
    const store = memoryCache();
    const out = await scanRepositoryCommit(target, { github, cache: store.cache });
    expect(out.skippedCounts["unread"]).toBe(1);
    expect(out.assets).toEqual([]);
    expect(store.rows.size).toBe(0);
    github.getBlob = original;
    expect(fake.files.size).toBe(1);
  });

  it("stops at its deadline, says so, and keeps what it scanned for the next step", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 6; i++) files[`src/k${i}.js`] = `${RSA_JS}// ${i}\n`;
    const { github } = repo(files);
    const store = memoryCache();
    let now = 0;
    // Every look at the clock is a second later; the step has three seconds.
    const clock = () => (now += 1000);
    const first = await scanRepositoryCommit(target, {
      github,
      cache: store.cache,
      limits: { deadlineMs: 3000, concurrency: 1 },
      clock,
    });
    expect(first.complete).toBe(false);
    expect(first.assets).toEqual([]);
    expect(store.rows.size).toBeGreaterThan(0);
    expect(store.rows.size).toBeLessThan(6);

    const fetched = github.calls.blob;
    const second = await scanRepositoryCommit(target, { github, cache: store.cache });
    expect(second.complete).toBe(true);
    expect(second.filesScanned).toBe(6);
    expect(github.calls.blob).toBe(fetched + (6 - second.stats.cacheHits));
  });

  it("records a committed private key by type and place, with nothing of the key", async () => {
    const { github } = repo({ "deploy/id_rsa.pem": PRIVATE_KEY });
    const store = memoryCache();
    const out = await scanRepositoryCommit(target, { github, cache: store.cache });
    const key = out.assets.find((a) => a.detail.leakedPrivateKey === true);
    expect(key).toBeDefined();
    expect(key!.algorithm).toBe("RSA");
    const stored = JSON.stringify([...store.rows.values()]);
    expect(stored).not.toContain("QUJDREVGR0hJ");
    expect(JSON.stringify(out.assets)).not.toContain("QUJDREVGR0hJ");
  });

  it("stores no file content, only the matched call", async () => {
    const secret = "do-not-store-this-line";
    const { github } = repo({ "src/keys.js": `${RSA_JS}const note = "${secret}";\n` });
    const store = memoryCache();
    await scanRepositoryCommit(target, { github, cache: store.cache });
    expect(JSON.stringify([...store.rows.values()])).not.toContain(secret);
  });
});
