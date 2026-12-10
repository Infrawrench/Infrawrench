import { describe, expect, it } from "vitest";
import {
  handleRegistryRequest,
  parseRegistryRepositoryName,
  sha256Digest,
  type RegistryBlobStore,
  type RegistryDeps,
  type RegistryMetadataStore,
} from "../src/handler";

function makeMemoryRegistry(opts: { visibility?: "public" | "private"; canPush?: boolean } = {}) {
  const blobs = new Map<string, { data: Uint8Array; contentType?: string }>();
  const uploads = new Map<string, Uint8Array[]>();
  const tags = new Map<string, string>();
  const recorded: Array<{
    imageName: string;
    reference: string;
    digest: string;
    totalLayerBytes: number;
  }> = [];

  const blobStore: RegistryBlobStore = {
    async headBlob(key) {
      const b = blobs.get(key);
      return b ? { size: b.data.byteLength, contentType: b.contentType } : null;
    },
    async getBlob(key) {
      const b = blobs.get(key);
      return b ? { body: b.data, size: b.data.byteLength, contentType: b.contentType } : null;
    },
    async putBlob(key, data, contentType) {
      blobs.set(key, { data, ...(contentType ? { contentType } : {}) });
    },
    async deleteBlob(key) {
      blobs.delete(key);
    },
    async appendUpload(uploadId, chunk) {
      const list = uploads.get(uploadId) ?? [];
      list.push(chunk);
      uploads.set(uploadId, list);
      return list.reduce((sum, c) => sum + c.byteLength, 0);
    },
    async finishUpload(uploadId) {
      const list = uploads.get(uploadId);
      if (!list) return null;
      uploads.delete(uploadId);
      const total = list.reduce((sum, c) => sum + c.byteLength, 0);
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of list) {
        merged.set(c, off);
        off += c.byteLength;
      }
      return merged;
    },
    async cancelUpload(uploadId) {
      uploads.delete(uploadId);
    },
  };

  const metadata: RegistryMetadataStore = {
    async recordManifest(p) {
      recorded.push({
        imageName: p.imageName,
        reference: p.reference,
        digest: p.digest,
        totalLayerBytes: p.totalLayerBytes,
      });
      if (!p.reference.startsWith("sha256:")) {
        tags.set(`${p.repositoryId}:${p.imageName}:${p.reference}`, p.digest);
      }
    },
    async listTags(repoId, imageName) {
      const prefix = `${repoId}:${imageName}:`;
      return [...tags.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length));
    },
    async resolveTagDigest(repoId, imageName, tag) {
      return tags.get(`${repoId}:${imageName}:${tag}`) ?? null;
    },
    async deleteManifest(repoId, imageName, reference) {
      return tags.delete(`${repoId}:${imageName}:${reference}`);
    },
  };

  const deps: RegistryDeps = {
    registryHost: "registry.ombud.io",
    tokenSecret: "test-secret",
    blobs: blobStore,
    metadata,
    async authorize(req, owner, repo, action) {
      const visibility = opts.visibility ?? "public";
      const hasAuth = Boolean(req.headers.get("authorization"));
      if (action === "pull" && visibility === "public") {
        return {
          repositoryId: "repo-1",
          owner,
          repo,
          visibility,
          canPull: true,
          canPush: false,
          userId: null,
        };
      }
      if (!hasAuth) return null;
      return {
        repositoryId: "repo-1",
        owner,
        repo,
        visibility,
        canPull: true,
        canPush: opts.canPush ?? true,
        userId: "user-1",
      };
    },
  };

  return { deps, recorded };
}

describe("Ombud OCI container registry (Workers + R2)", () => {
  it("parses multi-tenant <owner>/<repo>/<image> names", () => {
    expect(parseRegistryRepositoryName("acme/shop/lambda")).toEqual({
      owner: "acme",
      repo: "shop",
      imageName: "lambda",
    });
    expect(parseRegistryRepositoryName("acme/shop")).toEqual({
      owner: "acme",
      repo: "shop",
      imageName: "app",
    });
    expect(parseRegistryRepositoryName("only-one")).toBeNull();
  });

  it("supports full OCI v2 chunked blob upload, manifest push, anonymous public pull, and tag listing", async () => {
    const { deps, recorded } = makeMemoryRegistry({ visibility: "public", canPush: true });
    const authHeaders = { Authorization: "Bearer test-token" };

    // 1. Start chunked upload
    const start = await handleRegistryRequest(
      new Request("https://registry.ombud.io/v2/acme/shop/lambda/blobs/uploads/", {
        method: "POST",
        headers: authHeaders,
      }),
      deps,
    );
    expect(start.status).toBe(202);
    const uploadLocation = start.headers.get("location")!;
    expect(uploadLocation).toContain("/v2/acme/shop/lambda/blobs/uploads/");

    // 2. PATCH two chunks + PUT final digest
    const part1 = new TextEncoder().encode("layer-bytes-part-1-");
    const part2 = new TextEncoder().encode("layer-bytes-part-2");
    const combined = new Uint8Array(part1.byteLength + part2.byteLength);
    combined.set(part1, 0);
    combined.set(part2, part1.byteLength);
    const layerDigest = await sha256Digest(combined);

    const patch = await handleRegistryRequest(
      new Request(`https://registry.ombud.io${uploadLocation}`, {
        method: "PATCH",
        headers: authHeaders,
        body: part1,
      }),
      deps,
    );
    expect(patch.status).toBe(202);

    const finish = await handleRegistryRequest(
      new Request(`https://registry.ombud.io${uploadLocation}?digest=${layerDigest}`, {
        method: "PUT",
        headers: authHeaders,
        body: part2,
      }),
      deps,
    );
    expect(finish.status).toBe(201);
    expect(finish.headers.get("docker-content-digest")).toBe(layerDigest);

    // 3. Push OCI manifest
    const manifestJson = JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: { digest: layerDigest, size: 120 },
      layers: [{ digest: layerDigest, size: combined.byteLength }],
    });
    const putManifest = await handleRegistryRequest(
      new Request("https://registry.ombud.io/v2/acme/shop/lambda/manifests/v1", {
        method: "PUT",
        headers: {
          ...authHeaders,
          "Content-Type": "application/vnd.oci.image.manifest.v1+json",
        },
        body: manifestJson,
      }),
      deps,
    );
    expect(putManifest.status).toBe(201);
    expect(recorded[0]?.reference).toBe("v1");
    expect(recorded[0]?.totalLayerBytes).toBe(120 + combined.byteLength);

    // 4. Anonymous pull of manifest & blob works for public repo
    const getManifest = await handleRegistryRequest(
      new Request("https://registry.ombud.io/v2/acme/shop/lambda/manifests/v1"),
      deps,
    );
    expect(getManifest.status).toBe(200);
    expect(await getManifest.text()).toBe(manifestJson);

    const getBlob = await handleRegistryRequest(
      new Request(`https://registry.ombud.io/v2/acme/shop/lambda/blobs/${layerDigest}`),
      deps,
    );
    expect(getBlob.status).toBe(200);
    expect(await getBlob.text()).toBe("layer-bytes-part-1-layer-bytes-part-2");

    // 5. Tag listing
    const tagsRes = await handleRegistryRequest(
      new Request("https://registry.ombud.io/v2/acme/shop/lambda/tags/list"),
      deps,
    );
    expect(tagsRes.status).toBe(200);
    expect(await tagsRes.json()).toEqual({ name: "acme/shop/lambda", tags: ["v1"] });
  });

  it("blocks unauthenticated pulls on private repositories with WWW-Authenticate Bearer challenge", async () => {
    const { deps } = makeMemoryRegistry({ visibility: "private", canPush: false });
    const res = await handleRegistryRequest(
      new Request("https://registry.ombud.io/v2/acme/secret-app/lambda/manifests/latest"),
      deps,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      'Bearer realm="https://registry.ombud.io/v2/token"',
    );
  });
});
