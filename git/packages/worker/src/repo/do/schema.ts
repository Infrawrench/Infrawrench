/**
 * The repository's tables in its Durable Object's SQLite.
 *
 * There is no row per object. An object is found through the `.idx` of each
 * pack, which lives in R2 beside the pack and is held in memory while the
 * object is awake (28 bytes an object). A row per object would cost a
 * billed row write for every object of every push and again at every
 * repack (a million-object import is a million writes, twice), and about 70
 * bytes of the object's 10 GB each; the `.idx` costs one R2 write per pack.
 * NOTES.md has the numbers.
 */
import type { RepoStorage, Sql } from "./platform";

const MIGRATIONS: readonly string[] = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
   CREATE TABLE refs (
     name TEXT PRIMARY KEY,
     oid TEXT NOT NULL,
     -- What an annotated tag finally names, so an advertisement reads no objects.
     peeled TEXT
   ) WITHOUT ROWID;
   CREATE TABLE packs (
     id TEXT PRIMARY KEY,
     -- Publication order. An object stored in several packs is read from the
     -- lowest, which is what keeps delta chains across packs free of cycles.
     seq INTEGER NOT NULL DEFAULT 0,
     -- incoming: being received, not readable. live: part of the repository.
     -- garbage: replaced by a repack or dropped, its files deleted after a grace period.
     state TEXT NOT NULL,
     checksum TEXT,
     size INTEGER NOT NULL DEFAULT 0,
     idx_size INTEGER NOT NULL DEFAULT 0,
     objects INTEGER NOT NULL DEFAULT 0,
     -- No delta in it leans on an object in another pack.
     self_contained INTEGER NOT NULL DEFAULT 0,
     -- The multipart upload while incoming, so an abandoned one can be aborted.
     upload_id TEXT,
     created_at INTEGER NOT NULL,
     state_at INTEGER NOT NULL
   ) WITHOUT ROWID;`,
  // Answers the reader worked out by walking history, kept so an object that
  // has just woken does not walk it again: the file table's "last commit"
  // column per directory (`last`, keyed by path) and the number of commits a
  // ref reaches (`count`). A row per directory and commit looked at, a few
  // dozen at most: the reader prunes the oldest (`queries/state.ts`). Also a
  // tree's secret files (`secret-files`, keyed by the root tree in
  // `commit_oid`), a walk of every directory, pruned on their own.
  `CREATE TABLE reader_cache (
     kind TEXT NOT NULL,
     key TEXT NOT NULL,
     commit_oid TEXT NOT NULL,
     -- JSON.
     value TEXT NOT NULL,
     at INTEGER NOT NULL,
     PRIMARY KEY (kind, key, commit_oid)
   ) WITHOUT ROWID;`,
  // Versions of branches (`versions.ts`): one row per push to a branch that
  // is not the default branch, and per branch the lineage and number given
  // out last, which outlive the versions so neither is ever reused.
  `CREATE TABLE versions (
     branch TEXT NOT NULL,
     lineage INTEGER NOT NULL,
     number INTEGER NOT NULL,
     tip TEXT NOT NULL,
     previous TEXT,
     forced INTEGER NOT NULL DEFAULT 0,
     at INTEGER NOT NULL,
     PRIMARY KEY (branch, lineage, number)
   ) WITHOUT ROWID;
   CREATE TABLE version_branches (
     branch TEXT PRIMARY KEY,
     lineage INTEGER NOT NULL,
     number INTEGER NOT NULL,
     tip TEXT
   ) WITHOUT ROWID;`,
  // Secret files' contents (`secrets.ts`): one row per stored file or value,
  // named by its HMAC id. `sealed` holds the sealed bytes of an inline
  // object; an `r2` one is at `repos/<repoId>/secrets/<id>`. A purged row
  // keeps its id and loses its contents. `reached_at` is set once a push or
  // a merge committed something that names it; an upload without one is
  // deleted after a week.
  `CREATE TABLE secret_objects (
     id TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     size INTEGER NOT NULL,
     location TEXT NOT NULL,
     sealed TEXT,
     created_by TEXT,
     created_at INTEGER NOT NULL,
     reached_at INTEGER,
     purged_at INTEGER
   ) WITHOUT ROWID;`,
  // What each commit adds to its parents (`@infrawrench/git-protocol`
  // `adds.ts`): its parents, space separated, and the 20-byte ids of the
  // trees and blobs its tree has that no parent's has at the same place. A
  // full clone reads these rows instead of every tree in the history. Never
  // wrong once written, since a commit's id names its content, so nothing
  // updates or prunes them. A record longer than a row may be is split
  // into parts, written together.
  `CREATE TABLE commit_adds (
     oid TEXT NOT NULL,
     part INTEGER NOT NULL,
     parents TEXT NOT NULL,
     adds BLOB NOT NULL,
     PRIMARY KEY (oid, part)
   ) WITHOUT ROWID;`,
  // Commit graph + compact summaries (`commit_meta`), exact per-commit
  // directory/entry change records (`commit_changes`, `@infrawrench/git-ops`
  // `commit-index.ts`), sharded R2 directory last-commit snapshots
  // (`commit_snapshots`), and cached blob sizes (`blob_sizes`) so browsing a
  // repository's directories and files never walks history or re-reads commits
  // and size headers from R2.
  `CREATE TABLE commit_meta (
     oid TEXT PRIMARY KEY,
     tree TEXT NOT NULL,
     parents TEXT NOT NULL,
     committer_time INTEGER NOT NULL,
     summary_json TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE commit_changes (
     oid TEXT PRIMARY KEY,
     flags INTEGER NOT NULL DEFAULT 0,
     data BLOB NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE commit_snapshots (
     commit_oid TEXT PRIMARY KEY,
     snapshot_id TEXT NOT NULL,
     shard_count INTEGER NOT NULL,
     created_at INTEGER NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE blob_sizes (
     oid TEXT PRIMARY KEY,
     size INTEGER NOT NULL
   ) WITHOUT ROWID;`,
];

/** Brings the schema up to date. Synchronous, so it runs in the constructor. */
export function migrate(storage: RepoStorage): void {
  const sql = storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const [row] = sql.exec<{ version: number }>("SELECT version FROM schema_version").toArray();
  let version = row?.version ?? 0;
  if (row === undefined) sql.exec("INSERT INTO schema_version (version) VALUES (0)");
  while (version < MIGRATIONS.length) {
    const next = version + 1;
    storage.transactionSync(() => {
      // One statement a call: `exec` takes several, but a failure is easier to place this way.
      for (const statement of MIGRATIONS[version]!.split(";")) {
        if (statement.trim() !== "") sql.exec(statement);
      }
      sql.exec("UPDATE schema_version SET version = ?", next);
    });
    version = next;
  }
}

export function getMeta(sql: Sql, key: string): string | null {
  const [row] = sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray();
  return row?.value ?? null;
}

export function setMeta(sql: Sql, key: string, value: string): void {
  sql.exec(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}
