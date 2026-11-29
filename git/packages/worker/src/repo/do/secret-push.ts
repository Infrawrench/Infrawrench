/**
 * The push check for secret files, run in the repository's Durable Object
 * before any ref moves (`Repository.hooks`), so HTTPS and SSH pushes are
 * both covered.
 *
 * For every commit the push makes reachable, each blob it adds or changes
 * (against every parent: a blob equal to one parent's came from that parent,
 * which is either already here or checked as a new commit itself) is looked
 * at when the path is marked secret, `filter=iwsecret` under the commit's
 * own `.gitattributes` along the path (git-ops `attributes.ts`):
 *
 * - It must be a pointer or a skeleton (client-core `inspectSecretBlob`);
 *   plaintext is refused, saying how to set the filter up.
 * - Every id it names must be in this repository's store and not purged.
 *   An id from another repository is unknown here (its key is not ours),
 *   so it is refused the same way.
 *
 * A pointer or skeleton at a path that is not marked is allowed, and not
 * read: what protects a file is its content, not its path, and a push's
 * unmarked blobs can be large.
 *
 * Bounds: at most {@link SECRET_PUSH_LIMITS}'s commits are walked one by
 * one. A push that brings more (an import of a long history) has the files
 * of its tips checked against the old tips instead, which catches what the
 * branch ends up holding but not a plaintext an intermediate commit carried
 * and a later one replaced; NOTES.md says so. Only marked blobs are read.
 */
import {
  GitError,
  type ObjectId,
  type ObjectReader,
  ZERO_OID,
  peelTags,
} from "@infrawrench/git-core";
import { ObjectCache, diffTreeEntries, isBinary } from "@infrawrench/git-ops";
import { valuesOf } from "../../review/secret-values";
import { CommitGraph, type ReceiveUpdate, selectCommits } from "@infrawrench/git-protocol";
import { SecretPaths } from "./secret-paths";
import type { SecretStore } from "./secrets";
import { secretFormats } from "./secrets";

export const SECRET_PUSH_LIMITS = {
  /** New commits whose trees are each compared with their parents'. */
  maxCommits: 5_000,
  /** Changed paths looked at in one commit. */
  maxChangesPerCommit: 50_000,
  /** Marked blobs read in one push. */
  maxBlobs: 20_000,
} as const;

export const plaintextRefusal = (path: string): string =>
  `${path} is a secret file but was pushed in plaintext; run infrawrench git secret install`;

export const unknownIdRefusal = (path: string): string =>
  `${path} refers to a secret version this repository does not have; push with the filter installed so it is uploaded first`;

export const copiedRefusal = (path: string): string =>
  `${path} contains a value from one of this repository's secret files; an agent may not copy secret values into a file that is not secret`;

/** Files larger than this are not scanned for copied values. */
const MAX_COPY_SCAN_BYTES = 1024 * 1024;

const tooLargeRefusal =
  "this push changes too many secret files to check at once; push it in smaller pieces";

export interface SecretPushResult {
  /** A reason per refused ref. */
  readonly refused: Map<string, string>;
  /** Ids the push commits, for the store to keep. */
  readonly reached: readonly string[];
}

const FILE_MODES = new Set(["100644", "100755"]);

export async function checkSecretPush(input: {
  readonly reader: ObjectReader;
  readonly updates: readonly ReceiveUpdate[];
  /** Every ref's commit before the push. */
  readonly existing: readonly ObjectId[];
  readonly store: SecretStore;
  readonly limits?: Partial<typeof SECRET_PUSH_LIMITS>;
  /**
   * The push is an agent session's (a branch-bound token): also refuse a
   * file that is not secret gaining a value of the tip's secret files.
   */
  readonly agent?: boolean;
}): Promise<SecretPushResult> {
  const limits = { ...SECRET_PUSH_LIMITS, ...input.limits };
  const formats = await secretFormats();
  const cache = new ObjectCache(input.reader, { maxDiffEntries: limits.maxChangesPerCommit });
  const graph = new CommitGraph(input.reader);
  const refused = new Map<string, string>();
  const reached = new Set<string>();
  const paths = new SecretPaths(cache);
  let blobsRead = 0;

  /** Blobs an agent's push brings to paths that are not marked, checked against the tip's values. */
  let unmarked: Array<{ path: string; oid: ObjectId }> = [];

  /** The reason a blob at a path of a commit is refused, or null. Only marked paths are read. */
  const judge = async (root: ObjectId, path: string, blob: ObjectId): Promise<string | null> => {
    if (!(await paths.isMarked(root, path))) {
      if (input.agent && unmarked.length < limits.maxBlobs) unmarked.push({ path, oid: blob });
      return null;
    }
    if (++blobsRead > limits.maxBlobs) return tooLargeRefusal;
    const inspected = formats.inspectSecretBlob(path, await cache.blob(blob));
    if (inspected === null) return plaintextRefusal(path);
    const states = input.store.states(inspected.ids);
    if (![...states.values()].every((state) => state === "stored")) return unknownIdRefusal(path);
    for (const id of inspected.ids) reached.add(id);
    return null;
  };

  /** Blob-level changes from `parents` to `tree`: the paths whose blob is new to every parent. */
  const introduced = async (
    tree: ObjectId,
    parents: readonly ObjectId[],
  ): Promise<Array<{ path: string; oid: ObjectId }> | null> => {
    const sides = parents.length === 0 ? [null] : parents;
    let common: Map<string, ObjectId> | null = null;
    for (const parentTree of sides) {
      const diff = await diffTreeEntries(cache, parentTree, tree, limits.maxChangesPerCommit);
      if (diff.truncated) return null;
      const changed = new Map<string, ObjectId>();
      for (const change of diff.changes) {
        if (change.new && FILE_MODES.has(change.new.mode)) changed.set(change.path, change.new.oid);
      }
      if (common === null) common = changed;
      else for (const path of [...common.keys()]) if (!changed.has(path)) common.delete(path);
    }
    return [...(common ?? new Map<string, ObjectId>())].map(([path, oid]) => ({ path, oid }));
  };

  const tips = new Map<string, ObjectId>();
  for (const update of input.updates) {
    if (update.kind === "delete" || update.newOid === ZERO_OID) continue;
    const peeled = await peelTags(input.reader, update.newOid).catch(() => null);
    if (peeled?.type === "commit") tips.set(update.name, peeled.oid);
  }
  if (tips.size === 0) return { refused, reached: [] };

  for (const [ref, tip] of tips) {
    try {
      const reason = await checkTip(tip);
      if (reason !== null) refused.set(ref, reason);
    } catch (error) {
      // A tree too large to list, a walk past git-ops' bounds: the push cannot be checked.
      // A repository that has secret files refuses it; one that never used them (no key
      // was ever made, so no pointer could name anything) takes it unchecked.
      if (!(error instanceof GitError) || error.code !== "limit") throw error;
      if (input.store.hasKey()) refused.set(ref, tooLargeRefusal);
    }
  }
  return { refused, reached: [...reached] };

  async function checkTip(tip: ObjectId): Promise<string | null> {
    unmarked = [];
    const reason = await checkCommits(tip);
    if (reason !== null || !input.agent || unmarked.length === 0) return reason;
    return copiedValue(tip);
  }

  /**
   * An agent's push may not copy a value of a secret file at its tip into a
   * file that is not secret. The refusal names the file, never the value.
   */
  async function copiedValue(tip: ObjectId): Promise<string | null> {
    const tipNode = await graph.get(tip);
    if (!tipNode) return null;
    const values = await valuesAtTip(tipNode.tree);
    if (values.length === 0) return null;
    for (const file of unmarked) {
      if (await cache.overTextLimit(file.oid)) continue;
      const data = await cache.blob(file.oid);
      if (data.length > MAX_COPY_SCAN_BYTES || isBinary(data)) continue;
      const text = new TextDecoder().decode(data);
      if (values.some((value) => text.includes(value))) return copiedRefusal(file.path);
    }
    return null;
  }

  /** The plaintext values of the secret files a tree holds (at most 100 files). */
  async function valuesAtTip(root: ObjectId): Promise<string[]> {
    const found: Array<{ path: string; oid: ObjectId }> = [];
    const pending: Array<{ oid: ObjectId; prefix: string }> = [{ oid: root, prefix: "" }];
    let directories = 0;
    while (pending.length > 0 && directories < 20_000 && found.length < 100) {
      directories++;
      const dir = pending.pop()!;
      for (const entry of await cache.tree(dir.oid)) {
        const path = dir.prefix + entry.name;
        if (entry.mode === "040000") pending.push({ oid: entry.oid, prefix: `${path}/` });
        else if (FILE_MODES.has(entry.mode) && (await paths.isMarked(root, path)))
          found.push({ path, oid: entry.oid });
      }
    }
    const values = new Set<string>();
    for (const file of found) {
      const blob = await cache.blob(file.oid);
      const inspected = formats.inspectSecretBlob(file.path, blob);
      if (!inspected) continue;
      const held = new Map<string, Uint8Array>();
      for (const lookup of await input.store.get(inspected.ids)) {
        if (lookup.state === "stored") held.set(lookup.id, lookup.content);
      }
      const plain = formats.smudgeSecretFile(file.path, blob, (id) => held.get(id));
      for (const value of valuesOf(inspected.mode, new TextDecoder().decode(plain.content)))
        values.add(value);
    }
    return [...values];
  }

  async function checkCommits(tip: ObjectId): Promise<string | null> {
    const { commits } = await selectCommits(graph, [tip], input.existing, new Set(), new Set());
    let reason: string | null = null;
    if (commits.length <= limits.maxCommits) {
      walk: for (const oid of commits) {
        const node = await graph.get(oid);
        if (!node) continue;
        const parentTrees: ObjectId[] = [];
        for (const parent of node.parents) {
          const parentNode = await graph.get(parent);
          if (parentNode) parentTrees.push(parentNode.tree);
        }
        const changes = await introduced(node.tree, parentTrees);
        if (changes === null) {
          reason = tooLargeRefusal;
          break;
        }
        for (const change of changes) {
          reason = await judge(node.tree, change.path, change.oid);
          if (reason !== null) break walk;
        }
      }
    } else {
      // Too many commits to look at each: what the tip holds, against what the old tips held.
      const tipNode = await graph.get(tip);
      const oldTrees: ObjectId[] = [];
      for (const oid of input.existing) {
        const node = await graph.get(oid);
        if (node) oldTrees.push(node.tree);
      }
      const changes = tipNode ? await introduced(tipNode.tree, oldTrees.slice(0, 8)) : [];
      if (changes === null) reason = tooLargeRefusal;
      else if (tipNode) {
        for (const change of changes) {
          reason = await judge(tipNode.tree, change.path, change.oid);
          if (reason !== null) break;
        }
      }
    }
    return reason;
  }
}
