/**
 * A commit graph in memory for the ref planners' tests (`mirror/plan.ts`,
 * `github/refs.ts`): real commit and tag objects, hashed as git hashes
 * them, read through a `CommitGraph` like the repository's own.
 */
import {
  type GitObject,
  type ObjectId,
  type ObjectReader,
  type Ref,
  hashObjectSync,
  serializeCommit,
  serializeTag,
  serializeTree,
} from "@infrawrench/git-core";
import { CommitGraph } from "@infrawrench/git-protocol";

export class MemoryGraph implements ObjectReader {
  readonly objects = new Map<ObjectId, GitObject>();
  private time = 1_700_000_000;
  private count = 0;
  readonly tree: ObjectId;

  constructor() {
    this.tree = this.put("tree", serializeTree([]));
  }

  put(type: GitObject["type"], data: Uint8Array): ObjectId {
    const oid = hashObjectSync(type, data);
    this.objects.set(oid, { type, data });
    return oid;
  }

  async read(oid: ObjectId): Promise<GitObject | null> {
    return this.objects.get(oid) ?? null;
  }

  async has(oid: ObjectId): Promise<boolean> {
    return this.objects.has(oid);
  }

  /** A new commit on top of `parents`, a minute after the last one. */
  commit(...parents: ObjectId[]): ObjectId {
    this.time += 60;
    const who = { name: "T", email: "t@example.com", timestamp: this.time, timezoneOffset: 0 };
    return this.put(
      "commit",
      serializeCommit({
        tree: this.tree,
        parents,
        author: who,
        committer: who,
        message: `commit ${++this.count}\n`,
        extraHeaders: [],
      }),
    );
  }

  /** A line of `length` commits on top of `parent`, oldest first. */
  line(parent: ObjectId | null, length: number): ObjectId[] {
    const out: ObjectId[] = [];
    let at = parent;
    for (let i = 0; i < length; i++) {
      at = at === null ? this.commit() : this.commit(at);
      out.push(at);
    }
    return out;
  }

  /** An annotated tag object pointing at `target`. */
  tag(name: string, target: ObjectId): ObjectId {
    return this.put(
      "tag",
      serializeTag({
        object: target,
        type: "commit",
        tag: name,
        tagger: { name: "T", email: "t@example.com", timestamp: this.time, timezoneOffset: 0 },
        message: `${name}\n`,
        extraHeaders: [],
      }),
    );
  }

  /** What the planners are given: a fresh walk (no cache from an earlier plan) and `has`. */
  input(refs: Record<string, ObjectId>): {
    graph: CommitGraph;
    refs: Ref[];
    has: (oid: ObjectId) => boolean;
  } {
    return {
      graph: new CommitGraph(this),
      refs: refsOf(refs),
      has: (oid) => this.objects.has(oid),
    };
  }
}

export const refsOf = (refs: Record<string, ObjectId>): Ref[] =>
  Object.entries(refs).map(([name, oid]) => ({ name, oid }));

export const remoteOf = (refs: Record<string, ObjectId>): Array<{ name: string; oid: ObjectId }> =>
  Object.entries(refs).map(([name, oid]) => ({ name, oid }));

/** An id no store here holds. */
export const UNKNOWN: ObjectId = "f".repeat(40);
