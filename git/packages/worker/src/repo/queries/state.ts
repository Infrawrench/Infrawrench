/**
 * What the reader keeps between requests, for as long as the Durable Object
 * is awake: the commit graph, sizes, and the answers that cost a history
 * walk. All of it can be thrown away at any time. Three answers are also
 * written down (`reader_cache`, `do/schema.ts`): the file table's "last
 * commit" column and how many commits a ref reaches, because working them
 * out walks the whole history and they are on a repository's front page, and
 * a tree's secret files, because listing them walks every directory and
 * recording a trace or a finding waits on it (`secretFiles`).
 */
import type { ObjectId } from "@infrawrench/git-core";
import type { CommitGraphSource, CommitNode, LastCommitsContinuation } from "@infrawrench/git-ops";
import type { Sql } from "../do/platform";

/** A small least-recently-used map. */
export class Lru<V> {
  private readonly entries = new Map<string, V>();

  constructor(private readonly max: number) {}

  get(key: string): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  /** Every key that starts with `prefix`, dropped. */
  deletePrefix(prefix: string): void {
    for (const key of [...this.entries.keys()])
      if (key.startsWith(prefix)) this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * Parents, tree and commit time of every commit a walk has visited. About
 * 200 bytes a commit, so the cap is some 40 MB of a Durable Object's 128;
 * past it the older half goes.
 */
class GraphCache implements CommitGraphSource {
  private readonly nodes = new Map<ObjectId, CommitNode>();

  constructor(private readonly max: number) {}

  get size(): number {
    return this.nodes.size;
  }

  get(oid: ObjectId): CommitNode | undefined {
    return this.nodes.get(oid);
  }

  set(node: CommitNode): void {
    if (this.nodes.size >= this.max) {
      let drop = this.nodes.size >> 1;
      for (const key of this.nodes.keys()) {
        if (drop-- <= 0) break;
        this.nodes.delete(key);
      }
    }
    this.nodes.set(node.oid, node);
  }

  clear(): void {
    this.nodes.clear();
  }
}

/** A walk for one directory at one commit: what is settled, and where to carry on. */
export interface LastCommitsProgress {
  readonly resolved: Map<string, ObjectId>;
  /** Absent once every name is settled. */
  continuation?: LastCommitsContinuation;
}

/** Rows of `reader_cache` kept per repository for history walks; the oldest go first. */
const CACHE_ROWS = 128;

/**
 * Trees whose secret files are kept in `reader_cache`, apart from
 * {@link CACHE_ROWS}: a page of directories browsed would otherwise push
 * them out, and each is a walk of a whole tree to work out again.
 */
const SECRET_FILE_ROWS = 64;

/** The `reader_cache` kind a tree's secret files are kept under. */
const SECRET_FILES = "secret-files";

const walkKey = (commit: ObjectId, path: string): string => `${commit}\0${path}`;

export class ReaderState {
  readonly graph = new GraphCache(200_000);
  /** Object sizes: a blob's never changes. */
  readonly sizes = new Lru<number>(50_000);
  /** Whatever else is worth keeping, by a key that names its inputs' ids. */
  readonly memo = new Lru<unknown>(256);
  /** Changed-file lists with their counts: few, because one can be thousands of entries. */
  readonly diffs = new Lru<unknown>(8);
  /** Terraform snapshots by tree: very few, because one can hold megabytes of text. */
  readonly terraform = new Lru<unknown>(4);
  private readonly walks = new Lru<LastCommitsProgress>(128);
  /** Per directory: the commits `reader_cache` has a finished answer for. */
  private readonly finished = new Lru<Set<ObjectId>>(128);

  /**
   * Calls `compute` unless the answer for `key` is still here or on its way:
   * callers that ask while it is computed wait for that one computation
   * rather than each starting their own (a page polling while the same walk
   * runs for a request). One that fails is forgotten, so the next asks again.
   */
  remember<T>(key: string, compute: () => Promise<T>): Promise<T> {
    const known = this.memo.get(key);
    if (known !== undefined) return known as Promise<T>;
    const made = compute();
    this.memo.set(key, made);
    made.catch(() => {
      if (this.memo.get(key) === made) this.memo.delete(key);
    });
    return made;
  }

  /** The walk in flight (or finished) for a directory at a commit. */
  walk(commit: ObjectId, path: string): LastCommitsProgress | undefined {
    return this.walks.get(walkKey(commit, path));
  }

  setWalk(commit: ObjectId, path: string, progress: LastCommitsProgress): void {
    this.walks.set(walkKey(commit, path), progress);
  }

  /** A finished answer for a directory at exactly this commit, from memory or the table. */
  answers(sql: Sql, commit: ObjectId, path: string): Map<string, ObjectId> | undefined {
    const walk = this.walks.get(walkKey(commit, path));
    if (walk && !walk.continuation) return walk.resolved;
    if (!this.stored(sql, path).has(commit)) return undefined;
    const value = this.load(sql, "last", path, commit);
    if (value === undefined) return undefined;
    const resolved = new Map(Object.entries(value as Record<string, ObjectId>));
    this.walks.set(walkKey(commit, path), { resolved });
    return resolved;
  }

  private stored(sql: Sql, path: string): Set<ObjectId> {
    let known = this.finished.get(path);
    if (!known) {
      known = new Set(
        sql
          .exec<{
            commit_oid: string;
          }>("SELECT commit_oid FROM reader_cache WHERE kind = 'last' AND key = ?", path)
          .toArray()
          .map((row) => row.commit_oid),
      );
      this.finished.set(path, known);
    }
    return known;
  }

  /** Writes a finished walk down. */
  saveAnswers(
    sql: Sql,
    commit: ObjectId,
    path: string,
    resolved: Map<string, ObjectId>,
    now: number,
  ): void {
    if (this.stored(sql, path).has(commit)) return;
    this.save(sql, "last", path, commit, Object.fromEntries(resolved), now);
    this.stored(sql, path).add(commit);
  }

  /** The newest commit counts written down, newest first: `[commit, count]`. */
  counts(sql: Sql): Array<readonly [ObjectId, number]> {
    return sql
      .exec<{
        commit_oid: string;
        value: string;
      }>("SELECT commit_oid, value FROM reader_cache WHERE kind = 'count' ORDER BY at DESC LIMIT 8")
      .toArray()
      .map((row) => [row.commit_oid, Number(row.value)] as const);
  }

  saveCount(sql: Sql, commit: ObjectId, count: number, now: number): void {
    this.save(sql, "count", "", commit, count, now);
  }

  /** How many times {@link forgetSecretFiles} has run: a walk begun before one is not written down. */
  secretFilesGeneration = 0;

  /** The secret files written down for a tree, when they are. */
  secretFiles(sql: Sql, tree: ObjectId): unknown {
    return this.load(sql, SECRET_FILES, "", tree);
  }

  saveSecretFiles(sql: Sql, tree: ObjectId, value: unknown, now: number): void {
    this.save(sql, SECRET_FILES, "", tree, value, now);
  }

  /**
   * Every tree's secret files forgotten, here and in the table: a purge
   * changes what they say (`purged`), and which tree holds the purged file
   * is not worth working out.
   */
  forgetSecretFiles(sql: Sql): void {
    this.secretFilesGeneration++;
    this.memo.deletePrefix(`${SECRET_FILES}:`);
    sql.exec("DELETE FROM reader_cache WHERE kind = ?", SECRET_FILES);
  }

  private load(sql: Sql, kind: string, key: string, commit: ObjectId): unknown {
    const [row] = sql
      .exec<{
        value: string;
      }>(
        "SELECT value FROM reader_cache WHERE kind = ? AND key = ? AND commit_oid = ?",
        kind,
        key,
        commit,
      )
      .toArray();
    return row ? (JSON.parse(row.value) as unknown) : undefined;
  }

  /** One row, and the oldest rows dropped past the cap. */
  private save(
    sql: Sql,
    kind: string,
    key: string,
    commit: ObjectId,
    value: unknown,
    now: number,
  ): void {
    sql.exec(
      "INSERT INTO reader_cache (kind, key, commit_oid, value, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (kind, key, commit_oid) DO UPDATE SET value = excluded.value, at = excluded.at",
      kind,
      key,
      commit,
      JSON.stringify(value),
      now,
    );
    // Secret files are counted on their own, and history walks without them.
    const secret = kind === SECRET_FILES;
    const [count] = sql
      .exec<{
        n: number;
      }>(`SELECT COUNT(*) AS n FROM reader_cache WHERE kind ${secret ? "=" : "<>"} ?`, SECRET_FILES)
      .toArray();
    const over = (count?.n ?? 0) - (secret ? SECRET_FILE_ROWS : CACHE_ROWS);
    if (over <= 0) return;
    sql.exec(
      `DELETE FROM reader_cache WHERE (kind, key, commit_oid) IN (SELECT kind, key, commit_oid FROM reader_cache WHERE kind ${secret ? "=" : "<>"} ? ORDER BY at ASC LIMIT ?)`,
      SECRET_FILES,
      over,
    );
    if (!secret) this.finished.clear();
  }

  /** Everything, after the repository is destroyed. */
  clear(): void {
    this.graph.clear();
    this.sizes.clear();
    this.memo.clear();
    this.diffs.clear();
    this.walks.clear();
    this.finished.clear();
  }
}
