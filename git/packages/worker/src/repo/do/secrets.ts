/**
 * A repository's secret file store: what the pointers and tokens committed
 * at secret paths stand for (client-core `git-secret-files.ts` has the
 * formats). It lives in the repository's Durable Object, beside the refs,
 * because the push checks and the server's merges run there and the object
 * never opens Postgres.
 *
 * - **The catalogue** is `secret_objects` in the object's SQLite. A value or
 *   a file of up to {@link SECRET_STORE_LIMITS}'s `inlineBytes` is kept in
 *   its row; a larger file is in R2 at `repos/<repoId>/secrets/<id>`. Both
 *   are sealed with server-core's `encrypt` under `ENCRYPTION_MASTER_KEY`,
 *   bound to the repository and the id (`gitSecret:<repoId>:<id>`), so a
 *   sealed value copied to another row or repository does not open.
 * - **The HMAC key** ids are computed under is made on first use, kept
 *   sealed in `meta` (`gitSecretKey:<repoId>`), and never rotated: a new key
 *   would change every id, and every secret file would show a change.
 * - **An id is checked when it is stored**: the object's id must be the HMAC
 *   of what it holds under this repository's key. So an id names exactly one
 *   content, and an id from another repository is unknown here.
 * - **Nothing is copied to a fork** (the store is keyed by repository and a
 *   fork's object starts empty), and `destroy` takes the rows with the tables
 *   and the R2 objects with the repository's prefix.
 * - **Purging** forgets the contents and keeps the row, so the id is known to
 *   be purged (and refused) for good.
 * - **Uploads nobody committed** are deleted by the alarm: an object no push
 *   or merge has reached (`reached_at`) a week after it was stored.
 *
 * Plaintext only ever leaves this file as the answer to a reader method the
 * API's secret routes call after `secretAccess`; nothing here logs it.
 */
import type { SecretObject, SecretObjectKind } from "@infrawrench/client-core/git-secret-files";
import type { Bucket, RepoStorage, Sql } from "./platform";
import { getMeta, setMeta } from "./schema";

/**
 * The formats, loaded on first use: they bring the YAML parser, and this
 * module is evaluated with the Durable Object at the Worker's start-up.
 */
export const secretFormats = (): Promise<
  typeof import("@infrawrench/client-core/git-secret-files")
> => import("@infrawrench/client-core/git-secret-files");

/** `SECRET_FILE_LIMITS.maxValues` and `maxFileBytes` of the formats, restated so nothing here loads them. */
const MAX_VALUES = 10_000;
const MAX_FILE_BYTES = 1024 * 1024;

/** Seals and opens bytes under the server's master key, bound to `aad`. */
export interface SecretSealer {
  seal(plaintext: Uint8Array, aad: string): Promise<string>;
  open(sealed: string, aad: string): Promise<Uint8Array>;
}

export const SECRET_STORE_LIMITS = {
  /** Values, and files up to this size, are kept in their row; larger files go to R2. */
  inlineBytes: 16 * 1024,
  /** An object no ref has reached is deleted this long after it was stored. */
  unreachedGraceMs: 7 * 24 * 60 * 60 * 1000,
  /** Objects one call may store or read. A structured file has at most 10 000 values. */
  maxObjectsPerCall: MAX_VALUES + 1,
  /** Bytes one call may read back: an RPC answer is capped at 32 MiB. */
  maxBytesPerCall: 16 * 1024 * 1024,
} as const;

export type SecretState = "stored" | "purged" | "missing";

export type SecretRefusal = "invalid" | "id_mismatch" | "too_large" | "purged";

export type SecretLookup =
  | {
      readonly id: string;
      readonly state: "stored";
      readonly kind: SecretObjectKind;
      readonly content: Uint8Array;
    }
  | { readonly id: string; readonly state: "purged" | "missing" };

export interface StoredSecrets {
  /** Ids now held, including ones that already were. */
  readonly stored: readonly string[];
  readonly refused: ReadonlyArray<{ readonly id: string; readonly reason: SecretRefusal }>;
}

interface Row {
  id: string;
  kind: string;
  size: number;
  location: string;
  sealed: string | null;
  created_at: number;
  reached_at: number | null;
  purged_at: number | null;
}

const KEY_META = "secret_key";

export const secretKeyAad = (repoId: string): string => `gitSecretKey:${repoId}`;
export const secretObjectAad = (repoId: string, id: string): string => `gitSecret:${repoId}:${id}`;
export const secretObjectKey = (repoId: string, id: string): string =>
  `repos/${repoId}/secrets/${id}`;

/** SQLite takes at most this many bound values a statement; ids are asked for in pieces. */
const IN_CHUNK = 90;

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

export class SecretStore {
  private cryptoKey: CryptoKey | null = null;

  constructor(
    private readonly sql: Sql,
    private readonly storage: RepoStorage,
    private readonly bucket: Bucket,
    readonly repoId: string,
    private readonly sealer: SecretSealer | null,
    private readonly now: () => number,
  ) {}

  private get seal(): SecretSealer {
    if (!this.sealer) throw new Error("this repository's storage cannot seal secret files");
    return this.sealer;
  }

  /** The repository's HMAC key, made the first time it is asked for. */
  async rawKey(): Promise<Uint8Array> {
    const existing = getMeta(this.sql, KEY_META);
    if (existing !== null) return this.seal.open(existing, secretKeyAad(this.repoId));
    const fresh = (await secretFormats()).generateSecretKey();
    const sealed = await this.seal.seal(fresh, secretKeyAad(this.repoId));
    // Two first calls can both get here; the first to write wins and both use its key.
    const kept = this.storage.transactionSync(() => {
      const now = getMeta(this.sql, KEY_META);
      if (now !== null) return now;
      setMeta(this.sql, KEY_META, sealed);
      return sealed;
    });
    return kept === sealed ? fresh : this.seal.open(kept, secretKeyAad(this.repoId));
  }

  /** Whether anything has ever asked for the key: a repository that never used secret files has none. */
  hasKey(): boolean {
    return getMeta(this.sql, KEY_META) !== null;
  }

  async key(): Promise<CryptoKey> {
    this.cryptoKey ??= await (await secretFormats()).importSecretKey(await this.rawKey());
    return this.cryptoKey;
  }

  private rows(ids: readonly string[]): Map<string, Row> {
    const out = new Map<string, Row>();
    for (const piece of chunks([...new Set(ids)], IN_CHUNK)) {
      const rows = this.sql
        .exec<Row>(
          `SELECT id, kind, size, location, sealed, created_at, reached_at, purged_at FROM secret_objects WHERE id IN (${piece.map(() => "?").join(", ")})`,
          ...piece,
        )
        .toArray();
      for (const row of rows) out.set(row.id, row);
    }
    return out;
  }

  /** Stores objects whose ids check out. An id already held is left as it is. */
  async put(objects: readonly SecretObject[], createdBy: string | null): Promise<StoredSecrets> {
    if (objects.length > SECRET_STORE_LIMITS.maxObjectsPerCall) {
      throw new Error("too many secret objects in one call");
    }
    const { expectedSecretObjectId, isSecretId } = await secretFormats();
    const key = await this.key();
    const known = this.rows(objects.map((object) => object.id));
    const stored: string[] = [];
    const refused: Array<{ id: string; reason: SecretRefusal }> = [];
    const seen = new Set<string>();
    for (const object of objects) {
      if (seen.has(object.id)) continue;
      seen.add(object.id);
      if (!isSecretId(object.id) || (object.kind !== "file" && object.kind !== "value")) {
        refused.push({ id: object.id, reason: "invalid" });
        continue;
      }
      if (object.content.byteLength > MAX_FILE_BYTES) {
        refused.push({ id: object.id, reason: "too_large" });
        continue;
      }
      const row = known.get(object.id);
      if (row?.purged_at != null) {
        refused.push({ id: object.id, reason: "purged" });
        continue;
      }
      const expected = expectedSecretObjectId(key, object);
      if (expected === null || (await expected) !== object.id) {
        refused.push({ id: object.id, reason: "id_mismatch" });
        continue;
      }
      if (row) {
        stored.push(object.id);
        continue;
      }
      const sealed = await this.seal.seal(object.content, secretObjectAad(this.repoId, object.id));
      const inline = object.content.byteLength <= SECRET_STORE_LIMITS.inlineBytes;
      if (!inline) {
        await this.bucket.put(
          secretObjectKey(this.repoId, object.id),
          new TextEncoder().encode(sealed),
        );
      }
      this.sql.exec(
        "INSERT INTO secret_objects (id, kind, size, location, sealed, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
        object.id,
        object.kind,
        object.content.byteLength,
        inline ? "inline" : "r2",
        inline ? sealed : null,
        createdBy,
        this.now(),
      );
      stored.push(object.id);
    }
    return { stored, refused };
  }

  /** Whether each id is held, purged, or unknown here. */
  states(ids: readonly string[]): Map<string, SecretState> {
    const rows = this.rows(ids);
    const out = new Map<string, SecretState>();
    for (const id of ids) {
      const row = rows.get(id);
      out.set(id, row === undefined ? "missing" : row.purged_at !== null ? "purged" : "stored");
    }
    return out;
  }

  /** The contents behind ids, in the order asked. Stops reading at the byte budget (the rest are `missing`). */
  async get(ids: readonly string[]): Promise<SecretLookup[]> {
    if (ids.length > SECRET_STORE_LIMITS.maxObjectsPerCall) {
      throw new Error("too many secret objects in one call");
    }
    const rows = this.rows(ids);
    const out: SecretLookup[] = [];
    let bytes = 0;
    for (const id of ids) {
      const row = rows.get(id);
      if (row === undefined) {
        out.push({ id, state: "missing" });
        continue;
      }
      if (row.purged_at !== null) {
        out.push({ id, state: "purged" });
        continue;
      }
      if (bytes + row.size > SECRET_STORE_LIMITS.maxBytesPerCall) {
        out.push({ id, state: "missing" });
        continue;
      }
      const sealed =
        row.location === "inline"
          ? row.sealed
          : await this.bucket
              .get(secretObjectKey(this.repoId, id))
              .then((object) => (object ? object.arrayBuffer() : null))
              .then((buffer) => (buffer ? new TextDecoder().decode(buffer) : null));
      if (sealed === null) {
        out.push({ id, state: "missing" });
        continue;
      }
      const content = await this.seal.open(sealed, secretObjectAad(this.repoId, id));
      bytes += content.byteLength;
      out.push({ id, state: "stored", kind: row.kind as SecretObjectKind, content });
    }
    return out;
  }

  /** Forgets an object's contents for good; the id stays known as purged. */
  async purge(ids: readonly string[]): Promise<string[]> {
    const rows = this.rows(ids);
    const purged: string[] = [];
    const now = this.now();
    for (const row of rows.values()) {
      if (row.purged_at !== null) continue;
      if (row.location === "r2") await this.bucket.delete(secretObjectKey(this.repoId, row.id));
      this.sql.exec(
        "UPDATE secret_objects SET sealed = NULL, purged_at = ? WHERE id = ?",
        now,
        row.id,
      );
      purged.push(row.id);
    }
    return purged;
  }

  /** Records that a ref reached these ids (a push or a merge committed them), so they are kept. */
  markReached(ids: readonly string[]): void {
    const now = this.now();
    for (const piece of chunks([...new Set(ids)], IN_CHUNK)) {
      this.sql.exec(
        `UPDATE secret_objects SET reached_at = ? WHERE reached_at IS NULL AND id IN (${piece.map(() => "?").join(", ")})`,
        now,
        ...piece,
      );
    }
  }

  /** When the next unreached upload expires, for the alarm. */
  nextExpiry(): number | null {
    const [row] = this.sql
      .exec<{ at: number | null }>(
        "SELECT MIN(created_at) AS at FROM secret_objects WHERE reached_at IS NULL AND purged_at IS NULL",
      )
      .toArray();
    return row?.at == null ? null : row.at + SECRET_STORE_LIMITS.unreachedGraceMs;
  }

  /** Deletes uploads no ref reached within the grace period. */
  async collect(): Promise<number> {
    const before = this.now() - SECRET_STORE_LIMITS.unreachedGraceMs;
    const rows = this.sql
      .exec<{ id: string; location: string }>(
        "SELECT id, location FROM secret_objects WHERE reached_at IS NULL AND purged_at IS NULL AND created_at <= ? LIMIT 1000",
        before,
      )
      .toArray();
    const r2 = rows
      .filter((row) => row.location === "r2")
      .map((row) => secretObjectKey(this.repoId, row.id));
    if (r2.length > 0) await this.bucket.delete(r2);
    for (const piece of chunks(
      rows.map((row) => row.id),
      IN_CHUNK,
    )) {
      this.sql.exec(
        `DELETE FROM secret_objects WHERE reached_at IS NULL AND id IN (${piece.map(() => "?").join(", ")})`,
        ...piece,
      );
    }
    return rows.length;
  }

  /** Objects held and not purged. */
  count(): number {
    const [row] = this.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM secret_objects WHERE purged_at IS NULL")
      .toArray();
    return row?.n ?? 0;
  }
}
