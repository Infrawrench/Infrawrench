/** Directories and files at a ref: the code page. */
import { SecretMarks } from "./secret-marks";
import type {
  CommitSummary,
  FileBlob,
  LatestCommit,
  ResolvedRef,
  TreeLastCommits,
  TreeListing,
} from "@infrawrench/git-contract";
import { countedLanguageOf, isCountedDirectory } from "@infrawrench/git-contract/languages";
import {
  GitError,
  type ObjectId,
  type TreeEntry,
  type TreeEntryMode,
  decodeTextStrict,
} from "@infrawrench/git-core";
import {
  type EntryRef,
  aheadBehind,
  isBinary,
  lastCommitsForEntries,
  lastCommitsFromIndex,
  log,
  splitLines,
  splitPath,
} from "@infrawrench/git-ops";
import {
  SNAPSHOT_LIMITS,
  type TerraformSnapshotFile,
  isSkippedDirectory,
  isTerraformScanFile,
} from "@infrawrench/git-terraform";
import {
  type RefInput,
  RepoReaderError,
  type RepositoryLanguages,
  type TerraformFiles,
} from "../reader";
import {
  type ReaderContext,
  type Session,
  boundedCache,
  cleanPath,
  openSession,
  rawUrl,
  resolve,
  summaries,
  summaryOf,
} from "./session";
import type { LastCommitsProgress } from "./state";

const TYPE_OF: Record<TreeEntryMode, "tree" | "blob" | "symlink" | "submodule"> = {
  "040000": "tree",
  "100644": "blob",
  "100755": "blob",
  "120000": "symlink",
  "160000": "submodule",
};

/** The names a README goes by, best first; compared without case. */
const README_NAMES = ["readme.md", "readme", "readme.txt", "readme.rst"];
/** Where else the root's README may be. */
const ROOT_README_PATHS = [".infrawrench/README.md", "docs/README.md"];

const SIZE_PROBES_AT_ONCE = 24;

/** Sizes of blobs, checked in memory and SQLite `blob_sizes` before probing pack headers. */
export async function sizesOf(
  session: Session,
  oids: readonly ObjectId[],
): Promise<Map<ObjectId, number>> {
  const { sizes } = session.cx.state;
  const commitIndex = (
    session.cx.repo as { readonly commitIndex?: typeof session.cx.repo.commitIndex }
  ).commitIndex;
  const out = new Map<ObjectId, number>();
  const missingMem: ObjectId[] = [];
  for (const oid of new Set(oids)) {
    const known = sizes.get(oid);
    if (known !== undefined) out.set(oid, known);
    else missingMem.push(oid);
  }
  if (missingMem.length === 0) return out;
  const fromSql = commitIndex ? commitIndex.getBlobSizes(missingMem) : new Map<ObjectId, number>();
  const todo: ObjectId[] = [];
  for (const oid of missingMem) {
    const stored = fromSql.get(oid);
    if (stored !== undefined) {
      sizes.set(oid, stored);
      out.set(oid, stored);
    } else {
      todo.push(oid);
    }
  }
  if (todo.length === 0) return out;
  const discovered: Array<readonly [ObjectId, number]> = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < todo.length) {
      const oid = todo[next++]!;
      const size = await session.objects.size(oid);
      if (size === null) continue;
      sizes.set(oid, size);
      out.set(oid, size);
      discovered.push([oid, size]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SIZE_PROBES_AT_ONCE, todo.length) }, worker));
  if (commitIndex && discovered.length > 0) commitIndex.saveBlobSizes(discovered);
  return out;
}

/** The entry at a path, with the refusals a page shows. */
async function entryAt(session: Session, tree: ObjectId, path: string): Promise<EntryRef> {
  const entry = await session.cache.entryAt(tree, splitPath(path));
  if (entry === null) {
    throw new RepoReaderError("path_not_found", `There is no ${JSON.stringify(path)} here`);
  }
  return entry;
}

function readmeIn(entries: readonly TreeEntry[]): string | null {
  for (const wanted of README_NAMES) {
    const found = entries.find(
      (entry) =>
        entry.name.toLowerCase() === wanted && entry.mode !== "040000" && entry.mode !== "160000",
    );
    if (found) return found.name;
  }
  return null;
}

async function readmePathOf(
  session: Session,
  rootTree: ObjectId,
  path: string,
  entries: readonly TreeEntry[],
): Promise<string | null> {
  const here = readmeIn(entries);
  if (here !== null) return path === "" ? here : `${path}/${here}`;
  if (path !== "") return null;
  for (const candidate of ROOT_README_PATHS) {
    const entry = await session.cache.entryAt(rootTree, splitPath(candidate));
    if (entry !== null && entry.mode !== "040000" && entry.mode !== "160000") return candidate;
  }
  return null;
}

/**
 * Tries to resolve the last commit of every name in `dirPath` purely from
 * `reader_cache`, `commit_changes` and sharded R2 snapshots — zero tree walks.
 */
async function tryFastLastCommits(
  session: Session,
  commit: ObjectId,
  path: string,
  names: readonly string[],
  options: { readonly cacheWalk?: boolean } = {},
): Promise<{
  readonly resolved: Map<string, ObjectId>;
  readonly complete: boolean;
  readonly pending: ReadonlyArray<readonly [ObjectId, readonly string[]]>;
}> {
  const { state, repo } = session.cx;
  const sql = repo.database;
  const stored = state.answers(sql, commit, path);
  if (stored) return { resolved: stored, complete: true, pending: [] };
  const progress = state.walk(commit, path);
  if (progress && !progress.continuation) {
    return { resolved: progress.resolved, complete: true, pending: [] };
  }
  const index = (repo as { readonly commitIndex?: typeof repo.commitIndex }).commitIndex;
  if (!index) {
    return { resolved: progress?.resolved ?? new Map(), complete: false, pending: [] };
  }
  const snapExact = await index.loadSnapshotDir(commit, path);
  if (snapExact) {
    const resolved = new Map<string, ObjectId>();
    let allFound = true;
    for (const name of names) {
      const oid = snapExact.entries.get(name);
      if (oid !== undefined) resolved.set(name, oid);
      else allFound = false;
    }
    if (allFound) {
      if (options.cacheWalk) state.setWalk(commit, path, { resolved });
      return { resolved, complete: true, pending: [] };
    }
  }
  if (!index.getChange(commit)) {
    return { resolved: progress?.resolved ?? new Map(), complete: false, pending: [] };
  }
  const indexed = await lastCommitsFromIndex(
    commit,
    path,
    names,
    {
      getChange: async (oid) => index.getChange(oid),
      getSnapshotDir: async (at, dir) => {
        const cached = state.answers(sql, at, dir);
        if (cached) return cached;
        return (await index.loadSnapshotDir(at, dir))?.entries;
      },
    },
    { maxCommits: session.cx.limits.lastCommitsCommits },
  );
  if (indexed.complete && options.cacheWalk) {
    state.setWalk(commit, path, { resolved: indexed.resolved });
  }
  return {
    resolved: indexed.resolved,
    complete: indexed.complete,
    pending: indexed.pending,
  };
}

/** The newest commit that changed a path, or null when not found within budget (or when `fastOnly` misses). */
async function lastChange(
  session: Session,
  commit: ObjectId,
  path: string,
  options: { readonly fastOnly?: boolean } = {},
): Promise<CommitSummary | null> {
  if (path === "") {
    const found = await summaries(session, [commit]);
    return found.get(commit) ?? summaryOf(commit, await session.cache.commit(commit));
  }
  const cacheKey = `last:${commit}:${path}`;
  const memoized = session.cx.state.memo.get(cacheKey) as Promise<CommitSummary | null> | undefined;
  if (memoized !== undefined) return memoized;

  // Fast path: look up `(parentDir, name)` in the commit-change index / sharded snapshot (0 tree reads).
  const slash = path.lastIndexOf("/");
  const parentDir = slash < 0 ? "" : path.slice(0, slash);
  const entryName = slash < 0 ? path : path.slice(slash + 1);
  const fast = await tryFastLastCommits(session, commit, parentDir, [entryName]);
  const hitOid = fast.resolved.get(entryName);
  if (hitOid !== undefined) {
    const found = (await summaries(session, [hitOid])).get(hitOid) ?? null;
    if (found !== null) {
      session.cx.state.memo.set(cacheKey, Promise.resolve(found));
      return found;
    }
  }
  if (options.fastOnly) {
    session.cx.repo.ensureCommitIndexInBackground(commit);
    return null;
  }
  session.cx.repo.ensureCommitIndexInBackground(commit);
  return session.cx.state.remember(cacheKey, async () => {
    const found = await log(
      boundedCache(session, { maxCommits: session.cx.limits.lastChangeCommits }),
      commit,
      { path, limit: 1 },
    );
    const entry = found.entries[0];
    return entry ? summaryOf(entry.oid, entry.commit) : null;
  });
}

/**
 * How many commits the ref reaches. Uses `reader_cache`, then `commit_meta`
 * (zero R2 reads when indexed), then incremental `aheadBehind`, and only walks
 * packs when unindexed.
 */
async function countCommits(
  session: Session,
  commit: ObjectId,
  options: { readonly fastOnly?: boolean } = {},
): Promise<number | null> {
  const { state, limits, repo, now } = session.cx;
  const key = `count:${commit}`;
  const known = state.memo.get(key) as number | undefined;
  if (known !== undefined) return known;
  const sql = repo.database;
  const done = (count: number): number => {
    state.memo.set(key, count);
    state.saveCount(sql, commit, count, now());
    return count;
  };
  const stored = state.counts(sql);
  for (const [at, count] of stored) {
    if (at === commit) {
      state.memo.set(key, count);
      return count;
    }
  }
  // Instant SQLite count when `commit_meta` holds the commit graph (0 R2 reads).
  const index = (repo as { readonly commitIndex?: typeof repo.commitIndex }).commitIndex;
  const parentsMap = index ? index.loadAllParents() : new Map<ObjectId, readonly ObjectId[]>();
  if (parentsMap.has(commit)) {
    const seen = new Set<ObjectId>([commit]);
    const stack = [commit];
    let complete = true;
    while (stack.length > 0) {
      const parents = parentsMap.get(stack.pop()!);
      if (parents === undefined) {
        complete = false;
        break;
      }
      for (const parent of parents) {
        if (seen.has(parent)) continue;
        if (seen.size >= limits.countCommits) {
          complete = false;
          break;
        }
        seen.add(parent);
        stack.push(parent);
      }
      if (!complete) break;
    }
    if (complete) return done(seen.size);
  }
  if (options.fastOnly) return null;
  for (const [at, count] of stored.slice(0, 2)) {
    if (!(await session.objects.has(at))) continue;
    try {
      const { ahead, behind } = await aheadBehind(session.cache, commit, at);
      // Only when everything counted then is still reached now.
      if (behind === 0) return done(count + ahead);
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
    }
  }
  const deadline = Date.now() + limits.countMillis;
  const seen = new Set<ObjectId>([commit]);
  const stack = [commit];
  for (let visited = 0; stack.length > 0; visited++) {
    if ((visited & 255) === 255 && Date.now() >= deadline) return null;
    const node = await session.cache.node(stack.pop()!);
    for (const parent of node.parents) {
      if (seen.has(parent)) continue;
      if (seen.size >= limits.countCommits) return null;
      seen.add(parent);
      stack.push(parent);
    }
  }
  return done(seen.size);
}

/** Carries a directory's walk on within a budget, using the sharded commit index first. */
async function advanceWalk(
  session: Session,
  commit: ObjectId,
  path: string,
  names: readonly string[],
  budget: {
    readonly maxCommits: number;
    readonly maxMillis: number;
    readonly maxEntries: number;
  },
): Promise<LastCommitsProgress> {
  const { state, repo, now } = session.cx;
  const sql = repo.database;
  const stored = state.answers(sql, commit, path);
  if (stored) return { resolved: stored };
  let progress = state.walk(commit, path);
  if (progress && !progress.continuation) return progress;

  // Try the persistent commit-change index & sharded snapshots first (0 tree reads).
  const fast = await tryFastLastCommits(session, commit, path, names, { cacheWalk: true });
  if (fast.complete) return { resolved: fast.resolved };

  // Kick off sharded background indexing so subsequent browsing is instant.
  repo.ensureCommitIndexInBackground(commit);

  // If the index partially resolved some commits before hitting unindexed history,
  // carry on from there; otherwise resume any existing in-memory walk continuation.
  if (!progress && fast.resolved.size > 0 && fast.pending.length > 0) {
    progress = {
      resolved: new Map(fast.resolved),
      continuation: { dirPath: path, pending: fast.pending },
    };
  }

  const result = await lastCommitsForEntries(
    session.cache,
    progress?.continuation ?? commit,
    path,
    names,
    {
      ...budget,
      // An answer worked out for an older commit settles whatever reaches it.
      known: (at) => (at === commit ? undefined : state.answers(sql, at, path)),
    },
  );
  progress ??= { resolved: new Map() };
  for (const [name, oid] of result.resolved) progress.resolved.set(name, oid);
  if (result.continuation) progress.continuation = result.continuation;
  else delete progress.continuation;
  state.setWalk(commit, path, progress);
  if (!progress.continuation) state.saveAnswers(sql, commit, path, progress.resolved, now());
  return progress;
}

interface Directory {
  readonly ref: ResolvedRef;
  readonly path: string;
  readonly rootTree: ObjectId;
  readonly oid: ObjectId;
  readonly entries: readonly TreeEntry[];
}

async function directory(session: Session, ref: RefInput, rawPath: string): Promise<Directory> {
  const resolved = await resolve(session, ref);
  const path = cleanPath(rawPath);
  const rootTree = (await session.cache.node(resolved.commitOid)).tree;
  const at = await entryAt(session, rootTree, path);
  if (at.mode !== "040000") {
    throw new RepoReaderError("not_a_directory", `${JSON.stringify(path)} is a file`);
  }
  return {
    ref: resolved,
    path,
    rootTree,
    oid: at.oid,
    entries: await session.cache.tree(at.oid),
  };
}

/**
 * The entries a file table shows: directories first, then by name, at most
 * `maxTreeEntries`. The last-commit walk follows these names only, so a
 * directory of tens of thousands costs what its first page does, and the
 * answer written down stays one small row.
 */
function listedOf(cx: ReaderContext, entries: readonly TreeEntry[]): readonly TreeEntry[] {
  const sorted = [...entries].sort(
    (a, b) =>
      Number(b.mode === "040000") - Number(a.mode === "040000") ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
  return sorted.slice(0, cx.limits.maxTreeEntries);
}

export async function tree(
  cx: ReaderContext,
  input: {
    readonly ref: RefInput;
    readonly path: string;
    readonly lastCommits: boolean | "cached";
  },
): Promise<TreeListing> {
  const session = await openSession(cx);
  const dir = await directory(session, input.ref, input.path);
  const { limits } = cx;
  const listed = listedOf(cx, dir.entries);
  const listedNames = listed.map((entry) => entry.name);
  const blobOids = listed
    .filter((entry) => entry.mode !== "040000" && entry.mode !== "160000")
    .map((entry) => entry.oid);

  const walkWork = async (): Promise<{
    readonly resolved: Map<string, ObjectId>;
    readonly complete: boolean;
  }> => {
    if (input.lastCommits === false) return { resolved: new Map(), complete: false };
    if (input.lastCommits === "cached") {
      const fast = await tryFastLastCommits(session, dir.ref.commitOid, dir.path, listedNames, {
        cacheWalk: true,
      });
      if (!fast.complete) cx.repo.ensureCommitIndexInBackground(dir.ref.commitOid);
      return { resolved: fast.resolved, complete: fast.complete };
    }
    const progress = await advanceWalk(session, dir.ref.commitOid, dir.path, listedNames, {
      maxCommits: limits.treeWalkCommits,
      maxMillis: limits.treeWalkMillis,
      maxEntries: limits.treeWalkEntries,
    });
    return { resolved: progress.resolved, complete: !progress.continuation };
  };

  const [sizes, walkResult, dirLastCommit, commitCount, readmePath] = await Promise.all([
    sizesOf(session, blobOids),
    walkWork(),
    input.lastCommits === false
      ? Promise.resolve(null)
      : lastChange(session, dir.ref.commitOid, dir.path, {
          fastOnly: input.lastCommits === "cached",
        }),
    dir.path === ""
      ? countCommits(session, dir.ref.commitOid, { fastOnly: input.lastCommits === "cached" })
      : Promise.resolve(null),
    readmePathOf(session, dir.rootTree, dir.path, dir.entries),
  ]);

  const { resolved, complete } = walkResult;
  const commits = await summaries(
    session,
    listed.flatMap((entry) => resolved.get(entry.name) ?? []),
  );
  const prefix = dir.path === "" ? "" : `${dir.path}/`;
  return {
    ref: dir.ref,
    path: dir.path,
    oid: dir.oid,
    entries: await new SecretMarks(session).entries(
      dir.rootTree,
      listed.map((entry) => ({
        name: entry.name,
        path: prefix + entry.name,
        type: TYPE_OF[entry.mode],
        mode: entry.mode,
        oid: entry.oid,
        size: sizes.get(entry.oid) ?? null,
        lastCommit: commits.get(resolved.get(entry.name) ?? "") ?? null,
      })),
    ),
    truncated: dir.entries.length > listed.length,
    lastCommit: dirLastCommit,
    lastCommitsComplete: complete,
    commitCount,
    readmePath,
  };
}

export async function treeLastCommits(
  cx: ReaderContext,
  input: { readonly ref: RefInput; readonly path: string },
): Promise<TreeLastCommits> {
  const session = await openSession(cx);
  const dir = await directory(session, input.ref, input.path);
  const progress = await advanceWalk(
    session,
    dir.ref.commitOid,
    dir.path,
    listedOf(cx, dir.entries).map((entry) => entry.name),
    {
      maxCommits: cx.limits.lastCommitsCommits,
      maxMillis: cx.limits.lastCommitsMillis,
      maxEntries: cx.limits.lastCommitsEntries,
    },
  );
  const present = new Set(dir.entries.map((entry) => entry.name));
  const commits = await summaries(session, progress.resolved.values());
  const byName: Record<string, CommitSummary> = {};
  for (const [name, oid] of progress.resolved) {
    const commit = commits.get(oid);
    if (commit && present.has(name)) byName[name] = commit;
  }
  return {
    commitOid: dir.ref.commitOid,
    path: dir.path,
    commits: byName,
    complete: !progress.continuation,
  };
}

const LFS_POINTER =
  /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([0-9a-f]{64})\nsize (\d+)\n/;

async function fileAt(
  session: Session,
  ref: ResolvedRef,
  path: string,
  options: { readonly lastCommit: boolean | "cached" },
): Promise<FileBlob> {
  const { limits, locator } = session.cx;
  const rootTree = (await session.cache.node(ref.commitOid)).tree;
  const entry = await entryAt(session, rootTree, path);
  if (entry.mode === "040000" || entry.mode === "160000") {
    throw new RepoReaderError(
      "not_a_file",
      entry.mode === "040000"
        ? `${JSON.stringify(path)} is a directory`
        : `${JSON.stringify(path)} is a submodule`,
    );
  }
  const size = (await sizesOf(session, [entry.oid])).get(entry.oid);
  let binary = false;
  let truncated = false;
  let text: string | null = null;
  let lineCount: number | null = null;
  let lfs: FileBlob["lfs"] = null;
  let bytes = size ?? 0;
  // A file past the sniffing bound is never read: it is shown by its link alone.
  if (size !== undefined && size > limits.blobSniffBytes) {
    truncated = true;
  } else {
    const data = await session.cache.blob(entry.oid);
    bytes = data.length;
    const decoded = isBinary(data) ? null : decodeTextStrict(data);
    if (decoded === null) binary = true;
    else if (data.length > limits.blobTextBytes) truncated = true;
    else {
      text = decoded;
      lineCount = splitLines(data).count;
      const pointer = data.length < 1024 ? LFS_POINTER.exec(decoded) : null;
      if (pointer) lfs = { oid: pointer[1]!, size: Number(pointer[2]) };
    }
  }
  const [fileLastCommit, secret] = await Promise.all([
    options.lastCommit === false
      ? Promise.resolve(null)
      : lastChange(session, ref.commitOid, path, { fastOnly: options.lastCommit === "cached" }),
    new SecretMarks(session).of(rootTree, path, entry, bytes),
  ]);
  return {
    ref,
    path,
    name: path.slice(path.lastIndexOf("/") + 1),
    oid: entry.oid,
    mode: entry.mode,
    size: bytes,
    binary,
    truncated,
    text,
    lineCount,
    lfs,
    rawUrl: rawUrl(locator, ref.commitOid, path),
    lastCommit: fileLastCommit,
    secret,
  };
}

/** A file at a ref, on a session a caller already has (blame shows the file beside its ranges). */
export const blobIn = (session: Session, ref: ResolvedRef, path: string): Promise<FileBlob> =>
  fileAt(session, ref, cleanPath(path), { lastCommit: true });

export async function blob(
  cx: ReaderContext,
  input: {
    readonly ref: RefInput;
    readonly path: string;
    readonly lastCommit?: boolean | "cached";
  },
): Promise<FileBlob> {
  const session = await openSession(cx);
  const path = cleanPath(input.path);
  if (path === "") throw new RepoReaderError("not_a_file", "The root is a directory");
  return fileAt(session, await resolve(session, input.ref), path, {
    lastCommit: input.lastCommit ?? true,
  });
}

/**
 * A path's newest commit, and the commit count at the root: what a folder's
 * or a file's header shows. Apart from `tree` and `blob`, so those answer
 * without walking history and the page shows at once.
 */
/** Most files and directories a language count looks at before it stops. */
export const LANGUAGE_LIMITS = { maxFiles: 100_000, maxDirectories: 20_000 } as const;

/**
 * Bytes of each language at a ref (the default branch when none is named),
 * most first: every file `countedLanguageOf` names, outside the directories
 * `isCountedDirectory` leaves out, sized without being read. For the push
 * consumer, which writes the answer down; a page never waits on it.
 */
export async function languages(
  cx: ReaderContext,
  input: { readonly ref: RefInput },
): Promise<RepositoryLanguages> {
  const session = await openSession(cx);
  const ref = await resolve(session, input.ref);
  const rootTree = (await session.cache.node(ref.commitOid)).tree;
  const files: { readonly oid: ObjectId; readonly language: string }[] = [];
  const pending: ObjectId[] = [rootTree];
  let directories = 0;
  let truncated = false;
  while (pending.length > 0) {
    if (directories >= LANGUAGE_LIMITS.maxDirectories || files.length >= LANGUAGE_LIMITS.maxFiles) {
      truncated = true;
      break;
    }
    directories++;
    for (const entry of await session.cache.tree(pending.pop()!)) {
      if (entry.mode === "040000") {
        if (isCountedDirectory(entry.name)) pending.push(entry.oid);
      } else if (entry.mode === "100644" || entry.mode === "100755") {
        const language = countedLanguageOf(entry.name);
        if (language !== null) files.push({ oid: entry.oid, language });
      }
    }
  }
  const sizes = await sizesOf(
    session,
    files.map((file) => file.oid),
  );
  const bytes = new Map<string, number>();
  for (const file of files) {
    bytes.set(file.language, (bytes.get(file.language) ?? 0) + (sizes.get(file.oid) ?? 0));
  }
  return {
    commitOid: ref.commitOid,
    languages: [...bytes]
      .filter(([, total]) => total > 0)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .map(([name, total]) => ({ name, bytes: total })),
    truncated,
  };
}

/**
 * Every Terraform file at a ref, with its text, in one walk beside the data:
 * a Terraform scan's input. Bounded by `SNAPSHOT_LIMITS`; past any bound the
 * answer says `truncated`. Kept by tree, so asking again for a commit with the
 * same tree (another branch, a push that changed no file) reads nothing.
 */
export async function terraformFiles(
  cx: ReaderContext,
  input: { readonly ref: RefInput },
): Promise<TerraformFiles> {
  const session = await openSession(cx);
  const ref = await resolve(session, input.ref);
  const treeOid = (await session.cache.node(ref.commitOid)).tree;
  const known = cx.state.terraform.get(treeOid) as Omit<TerraformFiles, "commitOid"> | undefined;
  if (known) return { commitOid: ref.commitOid, ...known };

  const found: { readonly path: string; readonly oid: ObjectId }[] = [];
  const pending: { readonly oid: ObjectId; readonly path: string }[] = [{ oid: treeOid, path: "" }];
  let directories = 0;
  let truncated = false;
  while (pending.length > 0) {
    if (directories >= SNAPSHOT_LIMITS.maxDirectories) {
      truncated = true;
      break;
    }
    directories++;
    const here = pending.pop()!;
    for (const entry of await session.cache.tree(here.oid)) {
      const path = here.path === "" ? entry.name : `${here.path}/${entry.name}`;
      if (entry.mode === "040000") {
        if (!isSkippedDirectory(entry.name)) pending.push({ oid: entry.oid, path });
      } else if (
        (entry.mode === "100644" || entry.mode === "100755") &&
        isTerraformScanFile(entry.name)
      ) {
        if (found.length >= SNAPSHOT_LIMITS.maxFiles) truncated = true;
        else found.push({ path, oid: entry.oid });
      }
    }
  }
  found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const sizes = await sizesOf(
    session,
    found.map((file) => file.oid),
  );
  const files: TerraformSnapshotFile[] = [];
  let total = 0;
  for (const file of found) {
    const size = sizes.get(file.oid) ?? 0;
    let text: string | null = null;
    if (size <= SNAPSHOT_LIMITS.maxFileBytes) {
      if (total + size > SNAPSHOT_LIMITS.maxTotalBytes) truncated = true;
      else {
        const data = await session.cache.blob(file.oid);
        total += data.length;
        text = isBinary(data) ? null : decodeTextStrict(data);
      }
    }
    files.push({ path: file.path, text, size });
  }
  const answer = { treeOid, snapshot: { files, truncated } };
  cx.state.terraform.set(treeOid, answer);
  return { commitOid: ref.commitOid, ...answer };
}

export async function latestCommit(
  cx: ReaderContext,
  input: { readonly ref: RefInput; readonly path: string },
): Promise<LatestCommit> {
  const session = await openSession(cx);
  const ref = await resolve(session, input.ref);
  const path = cleanPath(input.path);
  const [commit, count] = await Promise.all([
    lastChange(session, ref.commitOid, path),
    path === "" ? countCommits(session, ref.commitOid) : Promise.resolve(null),
  ]);
  return { commit, count };
}

export async function readme(
  cx: ReaderContext,
  input: { readonly ref: RefInput; readonly path: string },
): Promise<FileBlob | null> {
  const session = await openSession(cx);
  let dir: Directory;
  try {
    dir = await directory(session, input.ref, input.path);
  } catch (error) {
    // No README where there is no directory, or nothing at all yet.
    if (
      error instanceof RepoReaderError &&
      (error.code === "path_not_found" || error.code === "repository_empty")
    ) {
      return null;
    }
    throw error;
  }
  const path = await readmePathOf(session, dir.rootTree, dir.path, dir.entries);
  // Shown under the file table, which already says when things changed: no walk for it.
  return path === null ? null : fileAt(session, dir.ref, path, { lastCommit: false });
}
