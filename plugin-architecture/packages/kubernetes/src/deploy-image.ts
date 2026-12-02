/**
 * Container images for the Kubernetes deploy target: read the build's OCI
 * image layout and push the image, unchanged, to a registry the cluster can
 * pull from, with the OCI Distribution API. Nothing needs a Docker daemon.
 *
 * The artifact is an OCI image layout as a tar (optionally gzipped): what
 * `docker save` (Docker 25 and later) and BuildKit's `--output type=oci` write.
 * https://github.com/opencontainers/image-spec/blob/main/image-layout.md
 *
 * The push follows the distribution spec
 * (https://github.com/opencontainers/distribution-spec/blob/main/spec.md, read
 * 2026-12-02): `HEAD /v2/<name>/blobs/<digest>` answers 200 for a blob the
 * registry holds; a monolithic upload is `POST /v2/<name>/blobs/uploads/`
 * (202 with a `Location`), then `PUT <location>?digest=<digest>` with the
 * bytes (201); the manifest goes last, `PUT /v2/<name>/manifests/<tag>` with
 * its own media type and its exact bytes (201). A registry that wants a token
 * answers 401 with `WWW-Authenticate: Bearer realm=...,service=...,scope=...`,
 * and the token comes from `GET <realm>?service=&scope=` with the registry
 * credentials as Basic auth (https://distribution.github.io/distribution/spec/auth/token/).
 */
import { readTarGz, sha256Hex } from "./deploy-archive.js";

const decoder = new TextDecoder();

export interface OciDescriptor {
  mediaType?: string;
  digest: string;
  size: number;
  platform?: { os?: string; architecture?: string };
}

/** One image, as read from a layout: its manifest's exact bytes and every blob it names. */
export interface OciImage {
  manifestBytes: Uint8Array;
  manifestMediaType: string;
  /** `sha256:<hex>` of `manifestBytes`: what the image is pulled by. */
  manifestDigest: string;
  architecture: string;
  /** Blob bytes by digest: the config first, then the layers. */
  blobs: Map<string, Uint8Array>;
}

const INDEX_TYPES = new Set([
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
]);
const OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json";

function parseJson(bytes: Uint8Array, what: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(decoder.decode(bytes));
    if (value && typeof value === "object") return value as Record<string, unknown>;
  } catch {
    // fall through to the error below
  }
  throw new Error(`The image's ${what} is not valid JSON`);
}

/** The descriptor to follow out of an index: the cluster's architecture first, then any linux one. */
function pickPlatform(
  manifests: readonly OciDescriptor[],
  prefer: string,
): OciDescriptor | undefined {
  const runnable = manifests.filter((m) => !m.platform || m.platform.os === "linux");
  return (
    runnable.find((m) => m.platform?.architecture === prefer) ??
    runnable.find((m) => !m.platform) ??
    runnable[0]
  );
}

/**
 * Read an OCI image layout archive, choosing the image for `prefer` (a
 * Kubernetes node architecture, `amd64` or `arm64`) out of a multi-platform
 * index. Throws a sentence the user can act on when it is not a layout.
 */
export async function readOciLayout(archive: Uint8Array, prefer: string): Promise<OciImage> {
  const files = await readTarGz(archive);
  const indexBytes = files.get("index.json");
  if (!indexBytes) {
    throw new Error(
      "The container image artifact is not an OCI image layout (no index.json); Kubernetes deploys need one",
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
    prefer,
  );
  for (let depth = 0; descriptor && depth < 4; depth++) {
    const bytes = blob(descriptor.digest);
    const body = parseJson(bytes, "manifest");
    const mediaType =
      descriptor.mediaType ?? (typeof body["mediaType"] === "string" ? body["mediaType"] : "");
    if (INDEX_TYPES.has(mediaType) || Array.isArray(body["manifests"])) {
      descriptor = pickPlatform((body["manifests"] as OciDescriptor[] | undefined) ?? [], prefer);
      continue;
    }
    const config = body["config"] as OciDescriptor | undefined;
    const layers = body["layers"] as OciDescriptor[] | undefined;
    if (!config || !Array.isArray(layers)) break;
    const configJson = parseJson(blob(config.digest), "config");
    if (configJson["os"] !== "linux") {
      throw new Error(`Kubernetes runs linux images; this one is ${String(configJson["os"])}`);
    }
    const blobs = new Map<string, Uint8Array>();
    blobs.set(config.digest, blob(config.digest));
    for (const layer of layers) blobs.set(layer.digest, blob(layer.digest));
    return {
      manifestBytes: bytes,
      manifestMediaType: mediaType || OCI_MANIFEST,
      manifestDigest: `sha256:${await sha256Hex(bytes)}`,
      architecture: String(configJson["architecture"] ?? ""),
      blobs,
    };
  }
  throw new Error("The image layout names no linux image");
}

// ---------------------------------------------------------------------------
// Registries
// ---------------------------------------------------------------------------

/** An HTTP call to a registry; the caller's transport (the host's service, or fetch). */
export type RegistryFetch = (
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: Uint8Array },
) => Promise<Response>;

export interface RegistryCredentials {
  username: string;
  password: string;
}

/**
 * Docker Hub is `docker.io` in an image reference, `index.docker.io` in a
 * Docker config, and `registry-1.docker.io` on the wire.
 */
const DOCKER_HUB = new Set(["docker.io", "index.docker.io", "registry-1.docker.io"]);

/** The host an image reference's first segment names, as a config's `auths` keys it. */
export function registryKey(host: string): string {
  const bare = host
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
  return DOCKER_HUB.has(bare) ? "docker.io" : bare;
}

/** Where the registry's API answers. */
export function registryApiHost(host: string): string {
  return registryKey(host) === "docker.io" ? "registry-1.docker.io" : registryKey(host);
}

/**
 * The credentials for `host` in a `.dockerconfigjson`
 * (`{ auths: { "<host>": { username, password } | { auth: base64("user:pass") } } }`),
 * or null. An `identitytoken` (an OAuth refresh token) is not usable here.
 */
export function dockerConfigCredentials(config: unknown, host: string): RegistryCredentials | null {
  const auths = (config as { auths?: Record<string, Record<string, unknown>> } | null)?.auths;
  if (!auths || typeof auths !== "object") return null;
  for (const [key, entry] of Object.entries(auths)) {
    if (registryKey(key) !== registryKey(host) || !entry) continue;
    if (typeof entry["username"] === "string" && typeof entry["password"] === "string") {
      return { username: entry["username"], password: entry["password"] };
    }
    if (typeof entry["auth"] === "string") {
      const decoded = atob(entry["auth"]);
      const colon = decoded.indexOf(":");
      if (colon > 0) {
        return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
      }
    }
  }
  return null;
}

const basic = (c: RegistryCredentials) => `Basic ${btoa(`${c.username}:${c.password}`)}`;

/** `Bearer realm="...",service="..."` into its parameters. */
export function parseChallenge(header: string): { scheme: string; params: Record<string, string> } {
  const space = header.indexOf(" ");
  const scheme = (space === -1 ? header : header.slice(0, space)).toLowerCase();
  const params: Record<string, string> = {};
  const re = /(\w+)="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(header))) params[m[1]!] = m[2]!;
  return { scheme, params };
}

/**
 * The `Authorization` header for pushing to `repository`: a registry token
 * with `pull,push` scope, Basic auth for a registry that asks for it, or none
 * for one that asks for nothing. `GET /v2/` has no side effects, so preflight
 * calls this too.
 */
export async function registryAuthorization(
  fetchRegistry: RegistryFetch,
  host: string,
  repository: string,
  credentials: RegistryCredentials,
): Promise<string | null> {
  const api = registryApiHost(host);
  const probe = await fetchRegistry(`https://${api}/v2/`, { method: "GET" });
  await probe.body?.cancel();
  if (probe.status === 200) return null;
  if (probe.status !== 401) {
    throw new Error(`The registry ${api} answered ${probe.status} to GET /v2/`);
  }
  const challenge = parseChallenge(probe.headers.get("www-authenticate") ?? "");
  if (challenge.scheme === "basic") return basic(credentials);
  if (challenge.scheme !== "bearer" || !challenge.params["realm"]) {
    throw new Error(`The registry ${api} asked for authentication this plugin does not speak`);
  }
  const url = new URL(challenge.params["realm"]);
  if (url.protocol !== "https:") throw new Error(`The registry's token service is not HTTPS`);
  if (challenge.params["service"]) url.searchParams.set("service", challenge.params["service"]);
  url.searchParams.set("scope", `repository:${repository}:pull,push`);
  const res = await fetchRegistry(url.toString(), {
    method: "GET",
    headers: { Authorization: basic(credentials) },
  });
  if (!res.ok) {
    throw new Error(
      `The registry ${api} refused the cluster's credentials for ${repository}: ${res.status}`,
    );
  }
  const body = (await res.json()) as { token?: string; access_token?: string };
  const token = body.token ?? body.access_token;
  if (!token) throw new Error(`The registry ${api} answered no token`);
  return `Bearer ${token}`;
}

/**
 * Push `image` to `<host>/<repository>:<tag>`, sending only the blobs the
 * registry does not hold. Answers the manifest digest the image is pulled by.
 */
export async function pushImage(
  fetchRegistry: RegistryFetch,
  host: string,
  repository: string,
  tag: string,
  image: OciImage,
  credentials: RegistryCredentials,
): Promise<string> {
  const api = registryApiHost(host);
  const authorization = await registryAuthorization(fetchRegistry, host, repository, credentials);
  const auth: Record<string, string> = authorization ? { Authorization: authorization } : {};
  const base = `https://${api}/v2/${repository}`;
  const fail = async (what: string, res: Response) => {
    const text = (await res.text()).slice(0, 300);
    return new Error(`The registry ${api} refused ${what}: ${res.status} ${text}`);
  };

  for (const [digest, bytes] of image.blobs) {
    const head = await fetchRegistry(`${base}/blobs/${digest}`, { method: "HEAD", headers: auth });
    await head.body?.cancel();
    if (head.status === 200) continue;
    const start = await fetchRegistry(`${base}/blobs/uploads/`, { method: "POST", headers: auth });
    if (start.status !== 202) throw await fail(`an upload of ${digest}`, start);
    await start.body?.cancel();
    const location = start.headers.get("location");
    if (!location) throw new Error(`The registry ${api} started an upload with no Location`);
    const target = new URL(location, `https://${api}/`);
    if (target.protocol !== "https:") throw new Error(`The registry's upload URL is not HTTPS`);
    target.searchParams.set("digest", digest);
    const put = await fetchRegistry(target.toString(), {
      method: "PUT",
      headers: { ...auth, "Content-Type": "application/octet-stream" },
      body: bytes,
    });
    if (put.status !== 201) throw await fail(`blob ${digest}`, put);
    await put.body?.cancel();
  }

  const manifest = await fetchRegistry(`${base}/manifests/${tag}`, {
    method: "PUT",
    headers: { ...auth, "Content-Type": image.manifestMediaType },
    body: image.manifestBytes,
  });
  if (manifest.status !== 201) throw await fail(`the image manifest`, manifest);
  await manifest.body?.cancel();
  return image.manifestDigest;
}
