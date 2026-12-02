/**
 * Container images for the Lambda deploy target: read the build's OCI image
 * layout, add AWS's Lambda Web Adapter as one more layer, and push the result
 * to an ECR repository through ECR's own layer-upload API, so an unmodified
 * HTTP app image runs on Lambda and nothing needs a Docker daemon.
 *
 * The artifact is an OCI image layout as a tar (optionally gzipped): what
 * `docker save` (Docker 25 and later) and BuildKit's `--output type=oci` write.
 * https://github.com/opencontainers/image-spec/blob/main/image-layout.md
 */
import { bytesToBase64 } from "@infrawrench/plugin-base";

import {
  gunzip,
  gzip,
  isGzip,
  readTar,
  readZipEntries,
  readZipEntry,
  sha256Hex,
  writeTar,
} from "./deploy-archive.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface OciDescriptor {
  mediaType?: string;
  digest: string;
  size: number;
  platform?: { os?: string; architecture?: string };
  annotations?: Record<string, string>;
}

/** One image, as read from a layout: its manifest, config and every blob it names. */
export interface OciImage {
  manifest: Record<string, unknown> & { config: OciDescriptor; layers: OciDescriptor[] };
  manifestMediaType: string;
  config: Record<string, unknown>;
  /** Lambda's name for the image's architecture. */
  architecture: "x86_64" | "arm64";
  /** Blob bytes by digest (`sha256:<hex>`): the layers and the config. */
  blobs: Map<string, Uint8Array>;
}

const INDEX_TYPES = new Set([
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
]);
const DOCKER_MANIFEST = "application/vnd.docker.distribution.manifest.v2+json";
const OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json";

const LAMBDA_ARCH: Record<string, "x86_64" | "arm64"> = { amd64: "x86_64", arm64: "arm64" };

function parseJson(bytes: Uint8Array, what: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(decoder.decode(bytes));
    if (value && typeof value === "object") return value as Record<string, unknown>;
  } catch {
    // fall through to the error below
  }
  throw new Error(`The image's ${what} is not valid JSON`);
}

/** The descriptor to follow out of an index: linux/amd64 first, then linux/arm64. */
function pickPlatform(manifests: readonly OciDescriptor[]): OciDescriptor | undefined {
  const runnable = manifests.filter(
    (m) =>
      !m.platform ||
      (m.platform.os === "linux" && LAMBDA_ARCH[m.platform.architecture ?? ""] !== undefined),
  );
  return (
    runnable.find((m) => m.platform?.architecture === "amd64") ??
    runnable.find((m) => m.platform?.architecture === "arm64") ??
    runnable[0]
  );
}

/** Read an OCI image layout archive. Throws a sentence the user can act on when it is not one. */
export async function readOciLayout(archive: Uint8Array): Promise<OciImage> {
  const files = readTar(isGzip(archive) ? await gunzip(archive) : archive);
  const indexBytes = files.get("index.json");
  if (!indexBytes) {
    throw new Error(
      "The container image artifact is not an OCI image layout (no index.json); Lambda deploys need one",
    );
  }
  const blob = (digest: string): Uint8Array => {
    const [algorithm, hex] = digest.split(":");
    const bytes = files.get(`blobs/${algorithm}/${hex}`);
    if (!bytes) throw new Error(`The image layout is missing blob ${digest}`);
    return bytes;
  };

  let descriptor = pickPlatform(
    (parseJson(indexBytes, "index.json")["manifests"] as OciDescriptor[] | undefined) ?? [],
  );
  for (let depth = 0; descriptor && depth < 4; depth++) {
    const body = parseJson(blob(descriptor.digest), "manifest");
    const mediaType =
      descriptor.mediaType ?? (typeof body["mediaType"] === "string" ? body["mediaType"] : "");
    if (INDEX_TYPES.has(mediaType) || Array.isArray(body["manifests"])) {
      descriptor = pickPlatform((body["manifests"] as OciDescriptor[] | undefined) ?? []);
      continue;
    }
    const manifest = body as OciImage["manifest"];
    if (!manifest.config || !Array.isArray(manifest.layers)) break;
    const config = parseJson(blob(manifest.config.digest), "config");
    const architecture = LAMBDA_ARCH[String(config["architecture"] ?? "")];
    if (!architecture || config["os"] !== "linux") {
      throw new Error(
        `Lambda runs linux/amd64 and linux/arm64 images; this one is ${String(config["os"])}/${String(config["architecture"])}`,
      );
    }
    const blobs = new Map<string, Uint8Array>();
    for (const layer of manifest.layers) blobs.set(layer.digest, blob(layer.digest));
    blobs.set(manifest.config.digest, blob(manifest.config.digest));
    return {
      manifest,
      manifestMediaType: mediaType || OCI_MANIFEST,
      config,
      architecture,
      blobs,
    };
  }
  throw new Error("The image layout names no linux/amd64 or linux/arm64 image");
}

/** A layer's bytes and the descriptors a manifest and config name it by. */
export interface BuiltLayer {
  blob: Uint8Array;
  digest: string;
  diffId: string;
}

/**
 * The adapter as an image layer: `/opt/extensions/lambda-adapter` out of the
 * adapter's published Lambda layer (a zip holding `extensions/lambda-adapter`
 * and the `bootstrap` exec wrapper), as a gzipped tar. Lambda starts anything
 * in `/opt/extensions` as an extension, which is how the adapter runs in an
 * image built from any base. https://github.com/awslabs/aws-lambda-web-adapter
 */
export async function adapterLayer(layerZip: Uint8Array): Promise<BuiltLayer> {
  const entry = readZipEntries(layerZip).find(
    (e) => e.name === "extensions/lambda-adapter" || e.name.endsWith("/extensions/lambda-adapter"),
  );
  if (!entry) throw new Error("The Lambda Web Adapter layer has no extensions/lambda-adapter");
  const adapter = await readZipEntry(layerZip, entry);
  const tar = writeTar([
    { name: "opt/", mode: 0o755 },
    { name: "opt/extensions/", mode: 0o755 },
    { name: "opt/extensions/lambda-adapter", mode: 0o755, data: adapter },
  ]);
  const blob = await gzip(tar);
  return {
    blob,
    digest: `sha256:${await sha256Hex(blob)}`,
    diffId: `sha256:${await sha256Hex(tar)}`,
  };
}

/** The image with `layer` on top: a new config (diff ids, history) and a new manifest. */
export async function withLayer(
  image: OciImage,
  layer: BuiltLayer,
  createdBy: string,
): Promise<{ manifest: string; manifestDigest: string; blobs: Map<string, Uint8Array> }> {
  const rootfs = (image.config["rootfs"] ?? {}) as { type?: string; diff_ids?: string[] };
  const history = image.config["history"];
  const config = {
    ...image.config,
    rootfs: {
      ...rootfs,
      type: rootfs.type ?? "layers",
      diff_ids: [...(rootfs.diff_ids ?? []), layer.diffId],
    },
    ...(Array.isArray(history)
      ? { history: [...history, { created: "1970-01-01T00:00:00Z", created_by: createdBy }] }
      : {}),
  };
  const configBytes = encoder.encode(JSON.stringify(config));
  const configDigest = `sha256:${await sha256Hex(configBytes)}`;
  const docker = image.manifestMediaType === DOCKER_MANIFEST;
  const manifest = {
    ...image.manifest,
    config: { ...image.manifest.config, digest: configDigest, size: configBytes.length },
    layers: [
      ...image.manifest.layers,
      {
        mediaType: docker
          ? "application/vnd.docker.image.rootfs.diff.tar.gzip"
          : "application/vnd.oci.image.layer.v1.tar+gzip",
        digest: layer.digest,
        size: layer.blob.length,
      },
    ],
  };
  const manifestText = JSON.stringify(manifest);
  const blobs = new Map<string, Uint8Array>();
  for (const l of image.manifest.layers) {
    const bytes = image.blobs.get(l.digest);
    if (bytes) blobs.set(l.digest, bytes);
  }
  blobs.set(layer.digest, layer.blob);
  blobs.set(configDigest, configBytes);
  return {
    manifest: manifestText,
    manifestDigest: `sha256:${await sha256Hex(encoder.encode(manifestText))}`,
    blobs,
  };
}

/** One ECR JSON 1.1 call (`AmazonEC2ContainerRegistry_V20150921.<action>`) in a region. */
export type EcrCall = <T>(region: string, action: string, body: object) => Promise<T>;

/** ECR's layer parts are at most 20 MiB of base64; 10 MiB of bytes stays well inside. */
const MAX_PART_BYTES = 10 * 1024 * 1024;

const errorCode = (err: unknown): string | undefined =>
  err && typeof err === "object" && "code" in err && typeof err.code === "string"
    ? err.code
    : undefined;

/**
 * Push blobs and a manifest to an ECR repository with ECR's layer-upload API
 * (BatchCheckLayerAvailability, InitiateLayerUpload, UploadLayerPart,
 * CompleteLayerUpload, PutImage): what the Docker CLI does through ECR's
 * proxy, signed with the connection's own keys.
 * https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_UploadLayerPart.html
 */
export async function pushImage(
  ecr: EcrCall,
  region: string,
  repositoryName: string,
  pushed: { manifest: string; blobs: Map<string, Uint8Array> },
  manifestMediaType: string,
  tag: string,
): Promise<void> {
  const digests = [...pushed.blobs.keys()];
  const missing = new Set<string>();
  for (let i = 0; i < digests.length; i += 100) {
    const answer = await ecr<{
      layers?: { layerDigest?: string; layerAvailability?: string }[];
      failures?: { layerDigest?: string }[];
    }>(region, "BatchCheckLayerAvailability", {
      repositoryName,
      layerDigests: digests.slice(i, i + 100),
    });
    for (const layer of answer.layers ?? []) {
      if (layer.layerDigest && layer.layerAvailability !== "AVAILABLE")
        missing.add(layer.layerDigest);
    }
    for (const failure of answer.failures ?? []) {
      if (failure.layerDigest) missing.add(failure.layerDigest);
    }
  }
  for (const digest of digests) {
    if (!missing.has(digest)) continue;
    const bytes = pushed.blobs.get(digest)!;
    const { uploadId, partSize } = await ecr<{ uploadId: string; partSize?: number }>(
      region,
      "InitiateLayerUpload",
      { repositoryName },
    );
    const step = Math.min(partSize && partSize > 0 ? partSize : MAX_PART_BYTES, MAX_PART_BYTES);
    for (let first = 0; first < bytes.length; first += step) {
      const part = bytes.subarray(first, Math.min(first + step, bytes.length));
      await ecr(region, "UploadLayerPart", {
        repositoryName,
        uploadId,
        partFirstByte: first,
        partLastByte: first + part.length - 1,
        layerPartBlob: bytesToBase64(part),
      });
    }
    try {
      await ecr(region, "CompleteLayerUpload", {
        repositoryName,
        uploadId,
        layerDigests: [digest],
      });
    } catch (err) {
      if (errorCode(err) !== "LayerAlreadyExistsException") throw err;
    }
  }
  try {
    await ecr(region, "PutImage", {
      repositoryName,
      imageManifest: pushed.manifest,
      imageManifestMediaType: manifestMediaType,
      imageTag: tag,
    });
  } catch (err) {
    // The same manifest under the same tag: a repeat of a push that finished.
    if (errorCode(err) !== "ImageAlreadyExistsException") throw err;
  }
}
