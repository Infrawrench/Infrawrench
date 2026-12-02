/**
 * Container images for deploy targets (`deploy-target.ts`): read the build's
 * OCI image layout and push one image of it to a registry that speaks the OCI
 * Distribution API (Artifact Registry, Fly's registry, any Docker registry),
 * with no Docker daemon and no SDK.
 *
 * The artifact is an OCI image layout as a tar, optionally gzipped: what
 * `docker save` (Docker 25 and later) and BuildKit's `--output type=oci` write.
 * https://github.com/opencontainers/image-spec/blob/main/image-layout.md
 *
 * The push is the Distribution spec's: `HEAD /v2/<name>/blobs/<digest>` to
 * skip what the registry has, `POST /v2/<name>/blobs/uploads/` then one `PUT`
 * (or `PATCH` chunks and a closing `PUT`) per missing blob, and
 * `PUT /v2/<name>/manifests/<tag>`. Authentication is the registry token flow:
 * a 401 names a Bearer `realm`, `service` and `scope`, and the realm answers
 * a token for the username and password; a registry that asks for Basic gets
 * them directly.
 * https://github.com/opencontainers/distribution-spec/blob/main/spec.md
 * https://distribution.github.io/distribution/spec/auth/token/
 *
 * Built on WebCrypto and `DecompressionStream`, so it runs the same in Node, a
 * Worker and the desktop. No Effect runtime: this is the root entry.
 */

const BLOCK = 512;
const decoder = new TextDecoder();

/** Lowercase hex SHA-256 of `bytes`. */
export async function deploySha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function cString(bytes: Uint8Array, at: number, length: number): string {
  const field = bytes.subarray(at, at + length);
  const end = field.indexOf(0);
  return decoder.decode(end === -1 ? field : field.subarray(0, end));
}

/**
 * The regular files of a tar archive (ustar, GNU long names, pax `path`
 * records) by name without a leading `./`. Everything else is skipped.
 */
export function readDeployTar(bytes: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  let longName: string | null = null;
  while (offset + BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + BLOCK);
    if (header.every((b) => b === 0)) break;
    const sizeText = cString(header, 124, 12).trim();
    const size = sizeText ? parseInt(sizeText, 8) : 0;
    const type = String.fromCharCode(header[156] ?? 0);
    const start = offset + BLOCK;
    const data = bytes.subarray(start, start + size);
    offset = start + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "L") {
      longName = cString(data, 0, data.length);
      continue;
    }
    if (type === "x") {
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(decoder.decode(data))?.[1];
      if (path) longName = path;
      continue;
    }
    const prefix = cString(header, 345, 155);
    const name =
      longName ?? (prefix ? `${prefix}/${cString(header, 0, 100)}` : cString(header, 0, 100));
    longName = null;
    if (type === "0" || type === "\0" || type === "7") {
      files.set(name.replace(/^\.\//, "").replace(/^\/+/, ""), data);
    }
  }
  return files;
}

export interface OciDescriptor {
  mediaType?: string;
  digest: string;
  size: number;
  platform?: { os?: string; architecture?: string; variant?: string };
}

/** One image out of a layout: its manifest exactly as stored, its config and every blob it names. */
export interface OciLayoutImage {
  /** The manifest's bytes as the layout holds them, so its digest stays the same. */
  manifestBytes: Uint8Array;
  manifestDigest: string;
  manifestMediaType: string;
  manifest: { config: OciDescriptor; layers: OciDescriptor[] };
  config: Record<string, unknown>;
  /** `linux/amd64`, `linux/arm64`, ... from the image's config. */
  platform: string;
  /** Blob bytes by digest (`sha256:<hex>`): the layers and the config. */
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
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // The error below says what was wrong.
  }
  throw new Error(`The image's ${what} is not valid JSON`);
}

/**
 * Read an OCI image layout archive and pick the image for one of `platforms`
 * (`os/architecture`, in order of preference) out of its index. Every blob's
 * digest is checked. Throws a sentence the user can act on.
 */
export async function readOciImageLayout(
  archive: Uint8Array,
  platforms: readonly string[],
  /** Names the target in errors, e.g. "Cloud Run". */
  target: string,
): Promise<OciLayoutImage> {
  const tar = archive[0] === 0x1f && archive[1] === 0x8b ? await gunzip(archive) : archive;
  const files = readDeployTar(tar);
  const indexBytes = files.get("index.json");
  if (!indexBytes) {
    throw new Error(
      `The container image artifact is not an OCI image layout (no index.json); ${target} deploys need one`,
    );
  }
  const blob = async (digest: string): Promise<Uint8Array> => {
    const [algorithm, hex] = digest.split(":");
    const bytes = files.get(`blobs/${algorithm}/${hex}`);
    if (!bytes) throw new Error(`The image layout is missing blob ${digest}`);
    if (algorithm !== "sha256" || (await deploySha256Hex(bytes)) !== hex) {
      throw new Error(`Blob ${digest} in the image layout does not match its digest`);
    }
    return bytes;
  };
  const platformOf = (d: OciDescriptor) =>
    d.platform?.os && d.platform.architecture
      ? `${d.platform.os}/${d.platform.architecture}`
      : null;
  const pick = (manifests: readonly OciDescriptor[]): OciDescriptor | undefined => {
    for (const wanted of platforms) {
      const found = manifests.find((m) => platformOf(m) === wanted);
      if (found) return found;
    }
    // An entry with no platform is an image (or an index) to look inside.
    return manifests.find((m) => platformOf(m) === null);
  };

  let descriptor = pick(
    (parseJson(indexBytes, "index.json")["manifests"] as OciDescriptor[] | undefined) ?? [],
  );
  for (let depth = 0; descriptor && depth < 4; depth++) {
    const bytes = await blob(descriptor.digest);
    const body = parseJson(bytes, "manifest");
    const mediaType =
      descriptor.mediaType ?? (typeof body["mediaType"] === "string" ? body["mediaType"] : "");
    if (INDEX_TYPES.has(mediaType) || Array.isArray(body["manifests"])) {
      descriptor = pick((body["manifests"] as OciDescriptor[] | undefined) ?? []);
      continue;
    }
    const manifest = body as unknown as OciLayoutImage["manifest"];
    if (!manifest.config || !Array.isArray(manifest.layers)) break;
    const config = parseJson(await blob(manifest.config.digest), "config");
    const platform = `${String(config["os"])}/${String(config["architecture"])}`;
    if (!platforms.includes(platform)) {
      throw new Error(`${target} runs ${platforms.join(" and ")} images; this one is ${platform}`);
    }
    const blobs = new Map<string, Uint8Array>();
    for (const layer of manifest.layers) blobs.set(layer.digest, await blob(layer.digest));
    blobs.set(manifest.config.digest, await blob(manifest.config.digest));
    return {
      manifestBytes: bytes,
      manifestDigest: descriptor.digest,
      manifestMediaType: mediaType || OCI_MANIFEST,
      manifest,
      config,
      platform,
      blobs,
    };
  }
  throw new Error(`The image layout names no ${platforms.join(" or ")} image`);
}

// ---------------------------------------------------------------------------
// Push
// ---------------------------------------------------------------------------

/** Where an image goes and who may put it there. */
export interface RegistryPushTarget {
  /** The registry's host, e.g. `europe-west1-docker.pkg.dev` or `registry.fly.io`. */
  registry: string;
  /** The repository path in it, e.g. `my-project/iw-hosting/web` or `my-app`. */
  repository: string;
  /** The tag the manifest is put under. */
  tag: string;
  username: string;
  password: string;
}

/** `fetch`, or the host's transport standing in for it. */
export type RegistryFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Uploads at most this much in one request; bigger blobs go up in chunks. */
export const REGISTRY_CHUNK_BYTES = 32 * 1024 * 1024;

/** The `WWW-Authenticate` challenge's scheme and parameters. */
export function parseAuthChallenge(
  header: string | null,
): { scheme: string; params: Record<string, string> } | null {
  if (!header) return null;
  const match = /^\s*(\w+)\s*(.*)$/s.exec(header);
  if (!match) return null;
  const params: Record<string, string> = {};
  for (const p of (match[2] ?? "").matchAll(/(\w+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))/g)) {
    params[p[1]!.toLowerCase()] = p[2] !== undefined ? p[2].replace(/\\(.)/g, "$1") : (p[3] ?? "");
  }
  return { scheme: match[1]!.toLowerCase(), params };
}

class RegistryError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RegistryError";
  }
}

/** One registry session: authenticates on the first 401 and keeps the token. */
class RegistrySession {
  private authorization: string | null = null;

  constructor(
    private readonly fetchFn: RegistryFetch,
    private readonly target: RegistryPushTarget,
  ) {}

  private get basic(): string {
    const raw = `${this.target.username}:${this.target.password}`;
    const bytes = new TextEncoder().encode(raw);
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return `Basic ${btoa(s)}`;
  }

  private async authenticate(challenge: string | null): Promise<void> {
    const parsed = parseAuthChallenge(challenge);
    if (parsed?.scheme === "basic" || !parsed) {
      this.authorization = this.basic;
      return;
    }
    if (parsed.scheme !== "bearer" || !parsed.params["realm"]) {
      throw new Error(`${this.target.registry} asked for ${parsed.scheme} authentication`);
    }
    const realm = new URL(parsed.params["realm"]);
    if (realm.protocol !== "https:") {
      throw new Error(`${this.target.registry} named a token service that is not https`);
    }
    if (parsed.params["service"]) realm.searchParams.set("service", parsed.params["service"]);
    realm.searchParams.set("scope", `repository:${this.target.repository}:pull,push`);
    const res = await this.fetchFn(realm.toString(), {
      method: "GET",
      headers: { Authorization: this.basic },
    });
    if (!res.ok) {
      throw new RegistryError(
        res.status,
        `${this.target.registry} refused the credentials for ${this.target.repository} (${res.status})`,
      );
    }
    const body = (await res.json()) as { token?: unknown; access_token?: unknown };
    const token =
      typeof body.token === "string"
        ? body.token
        : typeof body.access_token === "string"
          ? body.access_token
          : null;
    if (!token) throw new Error(`${this.target.registry}'s token service answered no token`);
    this.authorization = `Bearer ${token}`;
  }

  async send(url: string, init: RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const headers = new Headers(init.headers);
      if (this.authorization) headers.set("Authorization", this.authorization);
      const res = await this.fetchFn(url, { ...init, headers });
      if (res.status !== 401 || attempt > 0) return res;
      await this.authenticate(res.headers.get("www-authenticate"));
    }
  }
}

function resolveLocation(base: string, res: Response): string {
  const location = res.headers.get("location");
  if (!location) throw new Error("The registry started an upload without saying where");
  return new URL(location, base).toString();
}

function withDigest(location: string, digest: string): string {
  const url = new URL(location);
  url.searchParams.set("digest", digest);
  return url.toString();
}

async function failure(res: Response, what: string): Promise<RegistryError> {
  const text = (await res.text().catch(() => "")).slice(0, 300);
  return new RegistryError(res.status, `${what} failed (${res.status})${text ? `: ${text}` : ""}`);
}

/**
 * Push `image`'s blobs and manifest to `target`, skipping blobs the registry
 * has. Answers the manifest's digest, to pin the image by
 * (`<registry>/<repository>@<digest>`). Repeating a push that finished
 * writes only the manifest again, which is the same bytes.
 */
export async function pushOciImage(
  fetchFn: RegistryFetch,
  target: RegistryPushTarget,
  image: Pick<OciLayoutImage, "blobs" | "manifestBytes" | "manifestMediaType">,
): Promise<{ digest: string }> {
  const session = new RegistrySession(fetchFn, target);
  const base = `https://${target.registry}/v2/${target.repository}`;
  for (const [digest, bytes] of image.blobs) {
    const head = await session.send(`${base}/blobs/${digest}`, { method: "HEAD" });
    if (head.ok) continue;
    if (head.status !== 404) throw await failure(head, `Checking blob ${digest}`);
    const started = await session.send(`${base}/blobs/uploads/`, { method: "POST" });
    if (started.status !== 202) throw await failure(started, "Starting an upload");
    let location = resolveLocation(base, started);
    if (bytes.length <= REGISTRY_CHUNK_BYTES) {
      const put = await session.send(withDigest(location, digest), {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes as BodyInit,
      });
      if (put.status !== 201) throw await failure(put, `Uploading blob ${digest}`);
      continue;
    }
    for (let first = 0; first < bytes.length; first += REGISTRY_CHUNK_BYTES) {
      const chunk = bytes.subarray(first, Math.min(first + REGISTRY_CHUNK_BYTES, bytes.length));
      const patched = await session.send(location, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Range": `${first}-${first + chunk.length - 1}`,
        },
        body: chunk as BodyInit,
      });
      if (patched.status !== 202) throw await failure(patched, `Uploading blob ${digest}`);
      location = resolveLocation(location, patched);
    }
    const closed = await session.send(withDigest(location, digest), { method: "PUT" });
    if (closed.status !== 201) throw await failure(closed, `Finishing blob ${digest}`);
  }
  const put = await session.send(`${base}/manifests/${encodeURIComponent(target.tag)}`, {
    method: "PUT",
    headers: { "Content-Type": image.manifestMediaType },
    body: image.manifestBytes as BodyInit,
  });
  if (put.status !== 201 && put.status !== 200) throw await failure(put, "Putting the manifest");
  const digest = `sha256:${await deploySha256Hex(image.manifestBytes)}`;
  const answered = put.headers.get("docker-content-digest");
  if (answered && answered !== digest) {
    throw new Error(`The registry stored the manifest as ${answered}, not ${digest}`);
  }
  return { digest };
}

/** The HTTP status a registry error carries, if any. */
export function registryErrorStatus(err: unknown): number | undefined {
  return err instanceof RegistryError ? err.status : undefined;
}

/**
 * A downloaded build artifact, checked against what the build recorded: its
 * size and SHA-256. Throws when either differs.
 */
export async function verifiedArtifact(
  bytes: Uint8Array,
  expected: { sha256: string; sizeBytes: number },
): Promise<Uint8Array> {
  if (bytes.length !== expected.sizeBytes) {
    throw new Error(
      `The artifact is ${bytes.length} bytes, not the ${expected.sizeBytes} the build recorded`,
    );
  }
  const digest = await deploySha256Hex(bytes);
  if (digest !== expected.sha256.replace(/^sha256:/, "").toLowerCase()) {
    throw new Error("The artifact does not match the build's SHA-256");
  }
  return bytes;
}
