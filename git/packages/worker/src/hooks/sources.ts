/**
 * Where a hook tool's code comes from, and nothing about running it.
 *
 * - **CI builtins** (gofmt, TypeScript, and any `wasi`/`wasix` builtin a
 *   repository names) are read from the CI runners' own store, the bucket
 *   ci-proxy binds (`CI_TOOLS`), as a runner reads them:
 *   `builtins/<name>/<version>.json`, then the module at
 *   `blobs/sha256/<hex>`, checked against its digest. So a push runs the
 *   same bytes CI does (`ci-runner/README.md`, "Builtins").
 * - **Prettier** is the npm package at one pinned version, fetched once
 *   from the registry, checked against the registry's integrity value and
 *   kept in the forge's bucket under `hooks/prettier/`.
 * - **A repository's module from an address** is fetched when the setting
 *   is saved (`api/handlers/hooks.ts`), checked against its digest and kept
 *   under `hooks/modules/<sha256>.wasm`. A push only reads the bucket.
 */
import type { R2Bucket } from "@cloudflare/workers-types/index";
import { untar } from "./tar";

const SHA256 = /^[0-9a-f]{64}$/;
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VERSION = /^\d+(\.\d+){0,3}$/;

/** The largest module a hook runs: a Dynamic Worker's code has to fit in its isolate beside its work. */
export const MAX_MODULE_BYTES = 48 * 1024 * 1024;

export const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const sha256Hex = async (data: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> =>
  hex(await crypto.subtle.digest("SHA-256", data));

/** A published CI builtin, as its manifest names it. */
export interface Builtin {
  readonly name: string;
  readonly version: string;
  readonly abi: string;
  readonly sha256: string;
  readonly size: number;
  /** The manifest's own arguments, which come before a run's. */
  readonly args: readonly string[];
}

const compareVersions = (a: string, b: string): number => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

/** `1.27` matches `1.27` and `1.27.3`, never `1.270`. */
const matches = (version: string, wanted: string): boolean =>
  version === wanted || version.startsWith(`${wanted}.`);

interface Cached<T> {
  readonly value: T;
  readonly at: number;
}
/** Resolutions are kept a few minutes per isolate: a publish shows up without a deploy. */
const RESOLVE_TTL_MS = 5 * 60_000;
const resolved = new Map<string, Cached<Builtin | null>>();

/**
 * The newest published version of a CI builtin that matches `wanted`, or
 * null when there is none (or the store is not bound here).
 */
export async function resolveBuiltin(
  store: R2Bucket | undefined,
  name: string,
  wanted: string,
): Promise<Builtin | null> {
  if (!store || !NAME.test(name) || !VERSION.test(wanted)) return null;
  const key = `${name}@${wanted}`;
  const cached = resolved.get(key);
  if (cached && Date.now() - cached.at < RESOLVE_TTL_MS) return cached.value;

  const prefix = `builtins/${name}/`;
  const versions: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const object of page.objects) {
      const version = object.key.slice(prefix.length).replace(/\.json$/, "");
      if (object.key.endsWith(".json") && VERSION.test(version) && matches(version, wanted)) {
        versions.push(version);
      }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  versions.sort(compareVersions);

  let value: Builtin | null = null;
  const newest = versions.at(-1);
  if (newest !== undefined) {
    const object = await store.get(`${prefix}${newest}.json`);
    const manifest = object ? ((await object.json()) as Record<string, unknown>) : null;
    const module = manifest?.module as { sha256?: unknown; size?: unknown } | undefined;
    if (
      manifest &&
      typeof manifest.abi === "string" &&
      typeof module?.sha256 === "string" &&
      SHA256.test(module.sha256) &&
      typeof module.size === "number"
    ) {
      value = {
        name,
        version: newest,
        abi: manifest.abi,
        sha256: module.sha256,
        size: module.size,
        args: Array.isArray(manifest.args)
          ? manifest.args.filter((arg): arg is string => typeof arg === "string")
          : [],
      };
    }
  }
  resolved.set(key, { value, at: Date.now() });
  return value;
}

/** A module from the CI store by its digest, checked. Null when it is missing or does not match. */
export async function readBlob(
  store: R2Bucket | undefined,
  sha256: string,
): Promise<ArrayBuffer | null> {
  if (!store || !SHA256.test(sha256)) return null;
  const object = await store.get(`blobs/sha256/${sha256}`);
  if (!object || object.size > MAX_MODULE_BYTES) return null;
  const bytes = await object.arrayBuffer();
  return (await sha256Hex(bytes)) === sha256 ? bytes : null;
}

/** Where a repository's module from an address is kept once it has been fetched and checked. */
export const urlModuleKey = (sha256: string): string => `hooks/modules/${sha256}.wasm`;

/** A kept module, checked again on the way out. */
export async function readUrlModule(bucket: R2Bucket, sha256: string): Promise<ArrayBuffer | null> {
  if (!SHA256.test(sha256)) return null;
  const object = await bucket.get(urlModuleKey(sha256));
  if (!object) return null;
  const bytes = await object.arrayBuffer();
  return (await sha256Hex(bytes)) === sha256 ? bytes : null;
}

/** The Prettier every push formats with. */
export const PRETTIER = {
  version: "3.9.6",
  tarball: "https://registry.npmjs.org/prettier/-/prettier-3.9.6.tgz",
  integrity:
    "sha512-OpN0zzVdiaiAhxpuuj5efpIS4sY9j7bY6uR5mnj5yPzGkdkjNKSJeUThPb60Jw29QuAZgA4o+/iB49kFiaBX6g==",
} as const;

/** Prettier's standalone build and its plugins: `standalone.mjs` and `plugins/<name>.mjs`. */
export type PrettierFiles = Readonly<Record<string, string>>;

const prettierKey = `hooks/prettier/${PRETTIER.version}.json`;
const MAX_TARBALL_BYTES = 32 * 1024 * 1024;

/** The files of Prettier's package the isolate needs, from a tarball's entries. */
export function prettierFilesOf(entries: ReadonlyMap<string, Uint8Array>): PrettierFiles {
  const decoder = new TextDecoder();
  const files: Record<string, string> = {};
  for (const [path, data] of entries) {
    const name = path.replace(/^package\//, "");
    if (name === "standalone.mjs" || /^plugins\/[a-z]+\.mjs$/.test(name)) {
      files[name] = decoder.decode(data);
    }
  }
  if (!files["standalone.mjs"] || !files["plugins/estree.mjs"]) {
    throw new Error("the Prettier package has no standalone build");
  }
  return files;
}

/**
 * Prettier's files: from the bucket, or fetched from npm the first time,
 * checked against {@link PRETTIER}'s integrity and then kept.
 */
export async function prettierFiles(
  bucket: R2Bucket,
  fetcher: typeof fetch = fetch,
): Promise<PrettierFiles> {
  const kept = await bucket.get(prettierKey);
  if (kept) return (await kept.json()) as PrettierFiles;

  // Workers refuse `redirect: "error"` without a compatibility flag; a redirect is a non-2xx here.
  const response = await fetcher(PRETTIER.tarball, { redirect: "manual" });
  if (!response.ok || !response.body) throw new Error(`npm answered ${response.status}`);
  const tarball = await response.arrayBuffer();
  if (tarball.byteLength > MAX_TARBALL_BYTES) throw new Error("the Prettier tarball is too large");
  const digest = btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-512", tarball))),
  );
  if (`sha512-${digest}` !== PRETTIER.integrity) {
    throw new Error("the Prettier tarball does not match its integrity value");
  }
  const tar = await new Response(
    new Blob([tarball]).stream().pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  const files = prettierFilesOf(untar(new Uint8Array(tar)));
  await bucket.put(prettierKey, JSON.stringify(files), {
    httpMetadata: { contentType: "application/json" },
  });
  return files;
}
