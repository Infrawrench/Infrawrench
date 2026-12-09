// Secrets and variables, set per organisation or per repository and handed
// to the runners with each run. Variables are stored as written. Secrets are
// sealed with AES-GCM under SECRETS_KEY, with their kind, owner, repository
// and name as associated data, so a stored value cannot be moved to another
// name or repository; they are never returned by the API, only their names.

import type { D1Database } from "@cloudflare/workers-types/index";
import { isId } from "./identity";

/**
 * Previous hostnames of the forge (`server-core/src/ci/source.ts`
 * `LEGACY_GIT_HOSTS`). Values stored before the move to `ombud.io` live
 * under `git.infrawrench.com-<namespace>`, and each secret's AES-GCM
 * associated data names that owner, so reads fall back to it and writes
 * replace it under the current owner.
 */
const CURRENT_FORGE_PREFIX = "ombud.io-";
const LEGACY_FORGE_PREFIXES: readonly string[] = ["git.infrawrench.com-"];

/** Legacy owner keys whose stored values also belong to `owner`, oldest first. */
export function legacyOwnersOf(owner: string): string[] {
  if (!owner.toLowerCase().startsWith(CURRENT_FORGE_PREFIX)) return [];
  const suffix = owner.slice(CURRENT_FORGE_PREFIX.length);
  if (suffix.length === 0) return [];
  return LEGACY_FORGE_PREFIXES.map((prefix) => `${prefix}${suffix}`).filter(isId);
}

/** The owners to read for `owner`, lowest precedence first (`owner` last). */
export function ownerReadOrder(owner: string): string[] {
  return [...legacyOwnersOf(owner), owner];
}

export type Kind = "secret" | "var";

/** The AES-GCM key secrets are sealed with (what `importKey` gives back). */
export type SecretsKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

export interface StoredValue {
  name: string;
  /** Plain text for a variable; sealed for a secret. */
  value: string;
  updatedAt: number;
}

/** The most values one organisation or repository may set, per kind. */
export const MAX_PER_SCOPE = 100;
/** The largest one value may be; the runner refuses more. */
export const MAX_VALUE_BYTES = 48 << 10;

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export function isName(name: string): boolean {
  return NAME.test(name);
}

export interface ValueStore {
  /** `repoId` is `""` for the organisation's own. */
  list(kind: Kind, owner: string, repoId: string): Promise<StoredValue[]>;
  /** False when the scope is full and `name` is new. */
  put(
    kind: Kind,
    owner: string,
    repoId: string,
    name: string,
    value: string,
    now: number,
  ): Promise<boolean>;
  remove(kind: Kind, owner: string, repoId: string, name: string): Promise<boolean>;
}

interface Row {
  name: string;
  value: string;
  updated_at: number;
}

export class D1Values implements ValueStore {
  constructor(private readonly db: D1Database) {}

  async list(kind: Kind, owner: string, repoId: string): Promise<StoredValue[]> {
    const { results } = await this.db
      .prepare(
        "SELECT name, value, updated_at FROM named_values WHERE kind = ? AND owner = ? AND repo_id = ? ORDER BY name",
      )
      .bind(kind, owner, repoId)
      .all<Row>();
    return results.map((r) => ({ name: r.name, value: r.value, updatedAt: r.updated_at }));
  }

  async put(
    kind: Kind,
    owner: string,
    repoId: string,
    name: string,
    value: string,
    now: number,
  ): Promise<boolean> {
    // One statement, so two writers cannot both slip under the limit: it
    // inserts only while the scope has room, and always updates in place.
    const result = await this.db
      .prepare(
        `INSERT INTO named_values (kind, owner, repo_id, name, value, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6
         WHERE EXISTS (SELECT 1 FROM named_values WHERE kind = ?1 AND owner = ?2 AND repo_id = ?3 AND name = ?4)
            OR (SELECT COUNT(*) FROM named_values WHERE kind = ?1 AND owner = ?2 AND repo_id = ?3) < ?7
         ON CONFLICT (kind, owner, repo_id, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(kind, owner, repoId, name, value, now, MAX_PER_SCOPE)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  async remove(kind: Kind, owner: string, repoId: string, name: string): Promise<boolean> {
    const result = await this.db
      .prepare("DELETE FROM named_values WHERE kind = ? AND owner = ? AND repo_id = ? AND name = ?")
      .bind(kind, owner, repoId, name)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }
}

export class MemoryValues implements ValueStore {
  rows = new Map<string, StoredValue>();

  private scope(kind: Kind, owner: string, repoId: string): string {
    return `${kind}\n${owner}\n${repoId}\n`;
  }

  async list(kind: Kind, owner: string, repoId: string): Promise<StoredValue[]> {
    const prefix = this.scope(kind, owner, repoId);
    return [...this.rows.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v)
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  async put(
    kind: Kind,
    owner: string,
    repoId: string,
    name: string,
    value: string,
    now: number,
  ): Promise<boolean> {
    const key = this.scope(kind, owner, repoId) + name;
    if (!this.rows.has(key) && (await this.list(kind, owner, repoId)).length >= MAX_PER_SCOPE)
      return false;
    this.rows.set(key, { name, value, updatedAt: now });
    return true;
  }

  async remove(kind: Kind, owner: string, repoId: string, name: string): Promise<boolean> {
    return this.rows.delete(this.scope(kind, owner, repoId) + name);
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** The AES-GCM key from SECRETS_KEY (32 bytes, base64), or `null` if unset or malformed. */
export async function secretsKey(base64: string | undefined): Promise<SecretsKey | null> {
  if (!base64) return null;
  let raw: Uint8Array;
  try {
    raw = fromBase64(base64.trim());
  } catch {
    return null;
  }
  if (raw.length !== 32) return null;
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function associated(owner: string, repoId: string, name: string): Uint8Array {
  return new TextEncoder().encode(`secret\n${owner}\n${repoId}\n${name}`);
}

export async function seal(
  key: SecretsKey,
  owner: string,
  repoId: string,
  name: string,
  value: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: associated(owner, repoId, name) },
    key,
    new TextEncoder().encode(value),
  );
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

/** The secret's value, or `null` when it cannot be opened (wrong key, moved row). */
export async function open(
  key: SecretsKey,
  owner: string,
  repoId: string,
  name: string,
  sealed: string,
): Promise<string | null> {
  const [version, iv, data] = sealed.split(".");
  if (version !== "v1" || !iv || !data) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(iv), additionalData: associated(owner, repoId, name) },
      key,
      fromBase64(data),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

export interface RunValues {
  vars: Record<string, string>;
  secrets: Record<string, string>;
  /** Secrets that are stored but could not be opened. */
  unreadable: string[];
}

/** Lists `owner`'s values merged with any legacy owners' (canonical wins). */
export async function listValues(
  store: ValueStore,
  kind: Kind,
  owner: string,
  repoId: string,
): Promise<StoredValue[]> {
  const owners = ownerReadOrder(owner);
  if (owners.length === 1) return store.list(kind, owner, repoId);
  const byName = new Map<string, StoredValue>();
  for (const candidate of owners) {
    for (const row of await store.list(kind, candidate, repoId)) {
      byName.set(row.name, row);
    }
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The variables and (when `withSecrets`) secrets a run of `owner`'s
 * `repoId` gets: the organisation's, overridden by the repository's.
 * For a moved forge owner (`ombud.io-<namespace>`), values still stored
 * under a legacy owner (`git.infrawrench.com-<namespace>`) are included in
 * each scope, overridden by anything set under the current owner.
 */
export async function forRun(
  store: ValueStore,
  key: SecretsKey | null,
  owner: string,
  repoId: string,
  withSecrets: boolean,
): Promise<RunValues> {
  const out: RunValues = { vars: {}, secrets: {}, unreadable: [] };
  const owners = ownerReadOrder(owner);
  const scopes = repoId ? ["", repoId] : [""];
  for (const scope of scopes) {
    for (const candidate of owners) {
      for (const v of await store.list("var", candidate, scope)) out.vars[v.name] = v.value;
    }
    if (!withSecrets || key === null) continue;
    const winners = new Map<string, { owner: string; value: string }>();
    for (const candidate of owners) {
      for (const s of await store.list("secret", candidate, scope)) {
        winners.set(s.name, { owner: candidate, value: s.value });
      }
    }
    for (const [name, entry] of winners) {
      const value = await open(key, entry.owner, scope, name, entry.value);
      if (value === null) out.unreadable.push(name);
      else out.secrets[name] = value;
    }
  }
  return out;
}
