/**
 * A commit as a tar stream with one top-level directory, which is what
 * Infrawrench CI's cloud jobs unpack (`--strip-components=1`). Plain ustar
 * with pax records for names that do not fit, so any tar reads it.
 *
 * It lives here because CI needs it before `@infrawrench/git-ops` has an
 * archive of its own; it reads through an `ObjectReader` and nothing else,
 * so it can move there unchanged.
 */
import {
  GitError,
  type GitObject,
  type ObjectId,
  type ObjectReader,
  encodeText,
  parseCommit,
  parseTree,
  peelTags,
} from "@infrawrench/git-core";

const BLOCK = 512;

/** A number in a header field of `width` bytes: octal, NUL-terminated, clamped to what fits. */
function octal(value: number, width: number): string {
  const largest = 8 ** (width - 1) - 1;
  const fitted = Math.min(Math.max(Math.floor(value), 0), largest);
  return fitted.toString(8).padStart(width - 1, "0") + "\0";
}

/**
 * A tree entry name an archive may hold. Git's own checkout refuses the
 * rest, but a pushed tree is stored as it came, so a name that would climb
 * out of the archive's directory (`..`, a slash inside a name), plant a
 * repository (`.git`) or say nothing (`.`) is left out here. So is a name a
 * tree repeats: a symlink and a directory of one name would let a later
 * entry be written through the link.
 */
function safeName(name: Uint8Array, seen: Set<string>): boolean {
  if (name.length === 0 || name.includes(0x2f) || name.includes(0)) return false;
  const text = new TextDecoder().decode(name);
  // A backslash separates on Windows, so its pieces are held to the same rule.
  for (const piece of text.split("\\")) {
    const folded = piece.toLowerCase();
    if (folded === "." || folded === ".." || folded === ".git") return false;
  }
  if (seen.has(text)) return false;
  seen.add(text);
  return true;
}

function header(
  name: Uint8Array,
  prefix: Uint8Array,
  mode: number,
  size: number,
  mtime: number,
  type: string,
  link: Uint8Array,
): Uint8Array {
  const block = new Uint8Array(BLOCK);
  const text = (value: string, at: number): void => {
    block.set(encodeText(value), at);
  };
  block.set(name, 0);
  text(octal(mode, 8), 100);
  text(octal(0, 8), 108);
  text(octal(0, 8), 116);
  text(octal(size, 12), 124);
  text(octal(mtime, 12), 136);
  text("        ", 148);
  text(type, 156);
  block.set(link, 157);
  text("ustar\0", 257);
  text("00", 263);
  text("root", 265);
  text("root", 297);
  block.set(prefix, 345);
  let sum = 0;
  for (const byte of block) sum += byte;
  text(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

function padded(data: Uint8Array): Uint8Array {
  const rest = data.length % BLOCK;
  if (rest === 0) return data;
  const out = new Uint8Array(data.length + BLOCK - rest);
  out.set(data);
  return out;
}

/** A pax record: its own length, a space, `key=value`, a newline. */
function paxRecord(key: string, value: Uint8Array): Uint8Array {
  const body = encodeText(` ${key}=`);
  const base = body.length + value.length + 1;
  let length = base + String(base).length;
  // The length counts its own digits, which can add a digit.
  if (base + String(length).length !== length) length = base + String(length).length;
  const digits = encodeText(String(length));
  const out = new Uint8Array(length);
  out.set(digits, 0);
  out.set(body, digits.length);
  out.set(value, digits.length + body.length);
  out[length - 1] = 0x0a;
  return out;
}

/** The header blocks for one entry: a pax header first when the name or link does not fit ustar. */
function entryHeaders(
  path: Uint8Array,
  mode: number,
  size: number,
  mtime: number,
  type: string,
  link: Uint8Array,
): Uint8Array[] {
  let name = path;
  let prefix: Uint8Array = new Uint8Array(0);
  let fits = path.length <= 100;
  if (!fits) {
    // ustar splits a long path at a slash into a 155-byte prefix and a 100-byte name.
    // Not the last byte: a directory's own trailing slash is not a place to split.
    for (let at = Math.min(path.length - 2, 155); at > 0; at--) {
      if (path[at] === 0x2f && path.length - at - 1 <= 100) {
        prefix = path.subarray(0, at);
        name = path.subarray(at + 1);
        fits = name.length > 0;
        break;
      }
    }
  }
  const out: Uint8Array[] = [];
  if (!fits || link.length > 100) {
    const records: Uint8Array[] = [];
    if (!fits) records.push(paxRecord("path", path));
    if (link.length > 100) records.push(paxRecord("linkpath", link));
    let total = 0;
    for (const record of records) total += record.length;
    const body = new Uint8Array(total);
    let at = 0;
    for (const record of records) {
      body.set(record, at);
      at += record.length;
    }
    out.push(
      header(
        encodeText("pax_header"),
        new Uint8Array(0),
        0o644,
        total,
        mtime,
        "x",
        new Uint8Array(0),
      ),
    );
    out.push(padded(body));
    // Readers that follow pax ignore these; the rest see a truncated name rather than nothing.
    if (!fits) {
      name = path.subarray(0, 100);
      prefix = new Uint8Array(0);
    }
  }
  out.push(header(name, prefix, mode, size, mtime, type, link.subarray(0, 100)));
  return out;
}

/** The largest directory an archive reads, as git-ops' `maxTreeBytes`. */
const MAX_TREE_BYTES = 1024 * 1024;
/** The most files and directories one archive lists. The stream ends in an error past it. */
const MAX_ENTRIES = 500_000;
/**
 * Files the walk lists ahead of the one being written, each named to the
 * reader's `prefetch` as it is listed, which is the reader's to bound. Far
 * enough ahead that the directories they are in have been read by the time
 * the writing gets there: a walk that waits for each round trip to storage
 * in turn is most of an archive's time.
 */
const FILES_AHEAD = 512;
/** Directories being read ahead of the walk at once, at most. */
const TREES_IN_FLIGHT = 16;
/**
 * Directories already read and waiting for the walk hold at most this
 * (with up to `TREES_IN_FLIGHT` reads on their way on top of it).
 */
const TREE_BYTES_AHEAD = 8 * 1024 * 1024;

/**
 * What an archive reads through: objects, and optionally a hint of what it
 * will read next.
 */
export interface ArchiveReader extends ObjectReader {
  /**
   * The id of an object the archive will read soon, in the order it will.
   * A hint for storage to start fetching what reading it needs: it neither
   * waits nor fails, and what it fetches is the reader's to bound.
   */
  readonly prefetch?: (oid: ObjectId) => void;
}

/** One entry of the walk, in the order the archive lists it. */
type WalkItem =
  | { readonly kind: "dir"; readonly path: Uint8Array }
  | {
      readonly kind: "file";
      readonly path: Uint8Array;
      readonly mode: string;
      readonly oid: ObjectId;
    };

const join = (dir: Uint8Array, name: Uint8Array, slash: boolean): Uint8Array => {
  const out = new Uint8Array(dir.length + name.length + (slash ? 1 : 0));
  out.set(dir, 0);
  out.set(name, dir.length);
  if (slash) out[out.length - 1] = 0x2f;
  return out;
};

/**
 * The tree under `root`, depth-first in tree order, so the listing reads
 * like the repository. Submodules come out as directories.
 *
 * Directories are read ahead of the listing: each one read ahead is parsed
 * as soon as it is in and its subdirectories are read next, depth-first
 * like the listing, so the reads run ahead of where the listing is rather
 * than waiting for it to reach each directory. A directory's object may be
 * a long chain of deltas, one round trip a step, and a listing that waits
 * for each in turn waits for most of an archive's time.
 */
async function* walk(
  reader: ObjectReader,
  tree: ObjectId,
  root: Uint8Array,
): AsyncGenerator<WalkItem, void, void> {
  /** Directories read or being read ahead, and what each holds once in. */
  const ahead = new Map<
    ObjectId,
    {
      readonly read: Promise<GitObject | null>;
      /** What it holds, counted in `held`, while the walk has not taken it. */
      bytes: number;
      taken: boolean;
    }
  >();
  /** Directories to read ahead, the next first. */
  const next: ObjectId[] = [tree];
  let inFlight = 0;
  let held = 0;
  const readAhead = (): void => {
    while (inFlight < TREES_IN_FLIGHT && held < TREE_BYTES_AHEAD && next.length > 0) {
      const oid = next.shift()!;
      if (ahead.has(oid)) continue;
      inFlight++;
      const slot = { read: reader.read(oid), bytes: 0, taken: false };
      ahead.set(oid, slot);
      slot.read.then(
        (object) => {
          inFlight--;
          if (object?.type === "tree") {
            if (!slot.taken) {
              slot.bytes = object.data.length;
              held += slot.bytes;
            }
            if (object.data.length <= MAX_TREE_BYTES) {
              const subtrees: ObjectId[] = [];
              for (const entry of parseTree(object.data)) {
                if (entry.mode === "040000") subtrees.push(entry.oid);
              }
              next.unshift(...subtrees);
            }
          }
          readAhead();
        },
        () => {
          // Its failure is reported when the walk reaches it, and not before.
          inFlight--;
          readAhead();
        },
      );
    }
  };
  readAhead();
  const stack: Array<{ dir: Uint8Array; oid: ObjectId }> = [{ dir: root, oid: tree }];
  let entries = 0;
  while (stack.length > 0) {
    const { dir, oid } = stack.pop()!;
    const slot = ahead.get(oid);
    ahead.delete(oid);
    if (slot) slot.taken = true;
    const object = await (slot?.read ?? reader.read(oid));
    if (slot) held -= slot.bytes;
    readAhead();
    if (!object || object.type !== "tree") {
      throw new GitError("missing-object", `tree ${oid} is missing`);
    }
    // Parsing a directory costs several hundred bytes of memory a name.
    if (object.data.length > MAX_TREE_BYTES) {
      throw new GitError("limit", "a directory is too large to archive");
    }
    const subtrees: Array<{ dir: Uint8Array; oid: ObjectId }> = [];
    const seen = new Set<string>();
    for (const entry of parseTree(object.data)) {
      const name = entry.rawName ?? encodeText(entry.name);
      if (!safeName(name, seen)) continue;
      if (++entries > MAX_ENTRIES) throw new GitError("limit", "too many files to archive");
      if (entry.mode === "040000") {
        const path = join(dir, name, true);
        yield { kind: "dir", path };
        subtrees.push({ dir: path, oid: entry.oid });
      } else if (entry.mode === "160000") {
        yield { kind: "dir", path: join(dir, name, true) };
      } else {
        yield { kind: "file", path: join(dir, name, false), mode: entry.mode, oid: entry.oid };
      }
    }
    for (let i = subtrees.length - 1; i >= 0; i--) stack.push(subtrees[i]!);
  }
}

/**
 * Yields the tar for the tree of `commit` (or of a tag of one), every path
 * under `prefix/`. Submodules become empty directories.
 */
export async function* tarArchive(
  reader: ArchiveReader,
  commit: ObjectId,
  prefix: string,
): AsyncGenerator<Uint8Array, void, void> {
  const peeled = await peelTags(reader, commit);
  if (peeled.type !== "commit") throw new GitError("bad-object", `${commit} is not a commit`);
  const object = await reader.read(peeled.oid);
  if (!object) throw new GitError("missing-object", `commit ${commit} is missing`);
  const parsed = parseCommit(object.data);
  const mtime = parsed.committer.timestamp;
  const root = encodeText(`${prefix}/`);
  yield* entryHeaders(root, 0o755, 0, mtime, "5", new Uint8Array(0));

  const items = walk(reader, parsed.tree, root);
  // Listed and not yet written: up to FILES_AHEAD files, and the directories between them.
  const ahead: WalkItem[] = [];
  let filesAhead = 0;
  let walked = false;
  try {
    for (;;) {
      while (!walked && filesAhead < FILES_AHEAD) {
        const next = await items.next();
        if (next.done) {
          walked = true;
          break;
        }
        ahead.push(next.value);
        if (next.value.kind === "file") {
          filesAhead++;
          reader.prefetch?.(next.value.oid);
        }
      }
      const item = ahead.shift();
      if (!item) break;
      if (item.kind === "dir") {
        yield* entryHeaders(item.path, 0o755, 0, mtime, "5", new Uint8Array(0));
        continue;
      }
      filesAhead--;
      const blob = await reader.read(item.oid);
      if (!blob) throw new GitError("missing-object", `blob ${item.oid} is missing`);
      if (item.mode === "120000") {
        yield* entryHeaders(item.path, 0o777, 0, mtime, "2", blob.data);
      } else {
        const mode = item.mode === "100755" ? 0o755 : 0o644;
        yield* entryHeaders(item.path, mode, blob.data.length, mtime, "0", new Uint8Array(0));
        // The blob as it is and its padding apart: a copy of a large one would double what is held.
        if (blob.data.length > 0) yield blob.data;
        const rest = blob.data.length % BLOCK;
        if (rest > 0) yield new Uint8Array(BLOCK - rest);
      }
    }
  } finally {
    await items.return();
  }
  yield new Uint8Array(BLOCK * 2);
}
