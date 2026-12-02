import { describe, expect, it } from "vitest";

import {
  deploySha256Hex,
  parseAuthChallenge,
  pushOciImage,
  readOciImageLayout,
  verifiedArtifact,
  type RegistryFetch,
} from "../deploy-image.js";

const encoder = new TextEncoder();

function tar(entries: [string, Uint8Array][]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, data] of entries) {
    const header = new Uint8Array(512);
    const put = (text: string, at: number) => header.set(encoder.encode(text), at);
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

async function blob(json: unknown | Uint8Array): Promise<[string, Uint8Array]> {
  const bytes = json instanceof Uint8Array ? json : encoder.encode(JSON.stringify(json));
  return [`sha256:${await deploySha256Hex(bytes)}`, bytes];
}

/** A layout whose index lists an arm64 and an amd64 image. */
async function layout(platforms: string[] = ["linux/arm64", "linux/amd64"]) {
  const files: [string, Uint8Array][] = [];
  const manifests = [];
  const add = ([digest, bytes]: [string, Uint8Array]) => {
    files.push([`blobs/sha256/${digest.slice(7)}`, bytes]);
    return digest;
  };
  const images: Record<string, { manifest: string; layer: string; config: string }> = {};
  for (const platform of platforms) {
    const [os, architecture] = platform.split("/");
    const layer = add(await blob(encoder.encode(`layer for ${platform}`)));
    const config = add(await blob({ os, architecture, config: {} }));
    const manifestBlob = await blob({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: { mediaType: "application/vnd.oci.image.config.v1+json", digest: config, size: 1 },
      layers: [
        { mediaType: "application/vnd.oci.image.layer.v1.tar+gzip", digest: layer, size: 1 },
      ],
    });
    const manifest = add(manifestBlob);
    images[platform] = { manifest, layer, config };
    manifests.push({
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      digest: manifest,
      size: manifestBlob[1].length,
      platform: { os, architecture },
    });
  }
  files.push(["index.json", encoder.encode(JSON.stringify({ schemaVersion: 2, manifests }))]);
  files.push(["oci-layout", encoder.encode('{"imageLayoutVersion":"1.0.0"}')]);
  return { archive: tar(files), images };
}

describe("readOciImageLayout", () => {
  it("picks the first platform asked for and checks every blob", async () => {
    const { archive, images } = await layout();
    const image = await readOciImageLayout(archive, ["linux/amd64"], "Cloud Run");
    expect(image.platform).toBe("linux/amd64");
    expect(image.manifestDigest).toBe(images["linux/amd64"]!.manifest);
    expect([...image.blobs.keys()].sort()).toEqual(
      [images["linux/amd64"]!.layer, images["linux/amd64"]!.config].sort(),
    );
  });

  it("refuses a layout with no image for the target", async () => {
    const { archive } = await layout(["linux/arm64"]);
    await expect(readOciImageLayout(archive, ["linux/amd64"], "Fly Machines")).rejects.toThrow(
      /no linux\/amd64 image/,
    );
  });

  it("refuses something that is not a layout", async () => {
    await expect(
      readOciImageLayout(tar([["a.txt", encoder.encode("x")]]), ["linux/amd64"], "Cloud Run"),
    ).rejects.toThrow(/not an OCI image layout/);
  });
});

describe("parseAuthChallenge", () => {
  it("reads a Bearer challenge", () => {
    expect(
      parseAuthChallenge(
        'Bearer realm="https://reg.example/v2/token",service="reg.example",scope="repository:a/b:pull"',
      ),
    ).toEqual({
      scheme: "bearer",
      params: {
        realm: "https://reg.example/v2/token",
        service: "reg.example",
        scope: "repository:a/b:pull",
      },
    });
  });
});

/** An in-memory registry with the token flow. */
function fakeRegistry(opts: { has?: string[] } = {}) {
  const blobs = new Map<string, Uint8Array>();
  for (const d of opts.has ?? []) blobs.set(d, new Uint8Array());
  const manifests = new Map<string, { type: string; bytes: Uint8Array }>();
  const uploads = new Map<string, Uint8Array[]>();
  const calls: string[] = [];
  let uploadId = 0;
  const fetchFn: RegistryFetch = async (url, init) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const auth = new Headers(init.headers).get("authorization");
    calls.push(`${method} ${u.pathname}`);
    if (u.pathname === "/token") {
      expect(auth).toBe(`Basic ${btoa("x:secret")}`);
      expect(u.searchParams.get("scope")).toBe("repository:app/web:pull,push");
      return Response.json({ token: "tok" });
    }
    if (auth !== "Bearer tok") {
      return new Response(null, {
        status: 401,
        headers: {
          "www-authenticate": `Bearer realm="https://reg.example/token",service="reg.example"`,
        },
      });
    }
    const body = init.body ? new Uint8Array(await new Response(init.body).arrayBuffer()) : null;
    const blobMatch = /^\/v2\/app\/web\/blobs\/(sha256:[0-9a-f]+)$/.exec(u.pathname);
    if (method === "HEAD" && blobMatch) {
      return new Response(null, { status: blobs.has(blobMatch[1]!) ? 200 : 404 });
    }
    if (method === "POST" && u.pathname === "/v2/app/web/blobs/uploads/") {
      const id = String(++uploadId);
      uploads.set(id, []);
      return new Response(null, { status: 202, headers: { location: `/upload/${id}?state=0` } });
    }
    const up = /^\/upload\/(\d+)$/.exec(u.pathname);
    if (up) {
      const parts = uploads.get(up[1]!)!;
      if (body && body.length > 0) parts.push(body);
      if (method === "PATCH") {
        return new Response(null, {
          status: 202,
          headers: { location: `https://reg.example/upload/${up[1]}?state=${parts.length}` },
        });
      }
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        all.set(p, at);
        at += p.length;
      }
      const digest = u.searchParams.get("digest")!;
      if (`sha256:${await deploySha256Hex(all)}` !== digest) {
        return new Response("digest", { status: 400 });
      }
      blobs.set(digest, all);
      return new Response(null, { status: 201 });
    }
    const man = /^\/v2\/app\/web\/manifests\/(.+)$/.exec(u.pathname);
    if (method === "PUT" && man) {
      manifests.set(man[1]!, {
        type: new Headers(init.headers).get("content-type")!,
        bytes: body!,
      });
      return new Response(null, {
        status: 201,
        headers: { "docker-content-digest": `sha256:${await deploySha256Hex(body!)}` },
      });
    }
    return new Response("unexpected", { status: 500 });
  };
  return { fetchFn, blobs, manifests, calls };
}

const TARGET = {
  registry: "reg.example",
  repository: "app/web",
  tag: "r-1",
  username: "x",
  password: "secret",
};

describe("pushOciImage", () => {
  it("authenticates through the token realm, uploads missing blobs and the manifest", async () => {
    const { archive } = await layout(["linux/amd64"]);
    const image = await readOciImageLayout(archive, ["linux/amd64"], "Cloud Run");
    const config = image.manifest.config.digest;
    const reg = fakeRegistry({ has: [config] });
    const { digest } = await pushOciImage(reg.fetchFn, TARGET, image);
    expect(digest).toBe(image.manifestDigest);
    const layer = image.manifest.layers[0]!.digest;
    expect(reg.blobs.get(layer)).toEqual(image.blobs.get(layer));
    expect(reg.manifests.get("r-1")?.bytes).toEqual(image.manifestBytes);
    expect(reg.manifests.get("r-1")?.type).toBe("application/vnd.oci.image.manifest.v1+json");
    // The config was there already: no upload for it.
    expect(reg.calls.filter((c) => c.startsWith("POST")).length).toBe(1);
  });

  it("uploads a large blob in chunks", async () => {
    const big = new Uint8Array(32 * 1024 * 1024 + 10).fill(7);
    const digest = `sha256:${await deploySha256Hex(big)}`;
    const manifestBytes = encoder.encode("{}");
    const reg = fakeRegistry();
    await pushOciImage(reg.fetchFn, TARGET, {
      blobs: new Map([[digest, big]]),
      manifestBytes,
      manifestMediaType: "application/vnd.oci.image.manifest.v1+json",
    });
    expect(reg.calls.filter((c) => c.startsWith("PATCH")).length).toBe(2);
    expect(reg.blobs.get(digest)?.length).toBe(big.length);
  });

  it("says when the registry refuses the credentials", async () => {
    const fetchFn: RegistryFetch = async (url) =>
      new URL(url).pathname === "/token"
        ? new Response("no", { status: 403 })
        : new Response(null, {
            status: 401,
            headers: { "www-authenticate": `Bearer realm="https://reg.example/token"` },
          });
    const { archive } = await layout(["linux/amd64"]);
    const image = await readOciImageLayout(archive, ["linux/amd64"], "Cloud Run");
    await expect(pushOciImage(fetchFn, TARGET, image)).rejects.toThrow(/refused the credentials/);
  });
});

describe("verifiedArtifact", () => {
  it("checks size and digest", async () => {
    const bytes = encoder.encode("hello");
    const sha256 = await deploySha256Hex(bytes);
    await expect(verifiedArtifact(bytes, { sha256, sizeBytes: 5 })).resolves.toBe(bytes);
    await expect(verifiedArtifact(bytes, { sha256, sizeBytes: 6 })).rejects.toThrow(/5 bytes/);
    await expect(verifiedArtifact(bytes, { sha256: "00", sizeBytes: 5 })).rejects.toThrow(
      /SHA-256/,
    );
  });
});
