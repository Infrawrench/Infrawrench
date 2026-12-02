/**
 * Which way each branch and tag goes between a repository here and the
 * GitHub repository it is linked to: a three-way comparison of what each
 * side has now against what both had when they last agreed (`syncedRefs`
 * on the link).
 *
 * - Equal on both sides: nothing to do.
 * - Only GitHub's moved since they agreed: it is brought here (`pull`),
 *   a creation, an update or a deletion.
 * - Only this repository's moved: it is sent to GitHub (`push`). Creations
 *   and fast-forwards are what a push mirror run without force does; an
 *   overwrite or a deletion is named in `overwrite` or `remove`, so the
 *   mirror does exactly those and nothing else of the kind.
 * - Both moved: when one side's commit contains the other's, the side that
 *   is behind is fast-forwarded. Otherwise the ref is a conflict, left alone
 *   on both sides until a person makes them agree.
 *
 * With nothing agreed yet (a new link) every difference is "both moved",
 * so a repository and the GitHub repository it was mirrored to agree at
 * once wherever one is ahead of the other.
 *
 * It runs in the repository's Durable Object beside the commit graph, once
 * GitHub's new objects are stored (`job.ts` fetches them first): a decision
 * about a commit this repository does not have is a conflict that says so.
 * Pure over a `CommitGraph`, so the tests run it in Node.
 */
import { type ObjectId, type Ref, ZERO_OID } from "@infrawrench/git-core";
import { type CommitGraph, isAncestor, peelWant } from "@infrawrench/git-protocol";
import type { GitGithubConflict } from "@infrawrench/server-core/db/schema";
import { excluder, isMirroredNamespace } from "../mirror/refs";

export interface TwoWayPlanOptions {
  /** GitHub's branches and tags, as its advertisement gave them. */
  readonly remote: ReadonlyArray<{ readonly name: string; readonly oid: ObjectId }>;
  /** What both sides last agreed on. */
  readonly synced: Readonly<Record<string, string>>;
  /** Ref patterns left alone on both sides. */
  readonly exclude: readonly string[];
}

export interface TwoWayPlanInput {
  readonly graph: CommitGraph;
  /** This repository's refs, all of them. */
  readonly refs: readonly Ref[];
  /** Whether an object is stored here. */
  readonly has: (oid: ObjectId) => boolean;
}

export interface PullUpdate {
  readonly name: string;
  /** What the ref is here now (zeros when it is not here): the update is refused if it moved. */
  readonly oldOid: ObjectId;
  /** What GitHub has (zeros to delete it here). */
  readonly newOid: ObjectId;
}

export interface TwoWayPlan {
  /** Refs to move here, to GitHub's value. */
  readonly pull: readonly PullUpdate[];
  /** Refs the push to GitHub may overwrite though GitHub's is not behind, with GitHub's value as the plan saw it. */
  readonly overwrite: Readonly<Record<string, ObjectId>>;
  /** Refs the push to GitHub may delete. */
  readonly remove: Readonly<Record<string, ObjectId>>;
  /** Refs that differ and that no side may move. */
  readonly conflicts: readonly GitGithubConflict[];
  /** GitHub's values this repository does not have, which a fetch has to bring first. */
  readonly missing: readonly ObjectId[];
}

const BOTH_MOVED = "changed here and on GitHub since they last agreed";
const DELETED_AND_MOVED = "deleted on one side and changed on the other";
const TAG_DIFFERS = "the tag points somewhere else on each side";
const NOT_FETCHED = "GitHub's commit is not here yet";

/** What a ref's value peels to, when it is a commit stored here. */
const commitOf = async (input: TwoWayPlanInput, oid: ObjectId): Promise<ObjectId | null> => {
  if (!input.has(oid)) return null;
  const peeled = await peelWant(input.graph.reader, oid);
  return peeled?.type === "commit" ? peeled.oid : null;
};

export async function planTwoWay(
  input: TwoWayPlanInput,
  options: TwoWayPlanOptions,
): Promise<TwoWayPlan> {
  const excluded = excluder(options.exclude);
  const carried = (name: string): boolean => isMirroredNamespace(name) && !excluded(name);

  const ours = new Map<string, ObjectId>();
  for (const ref of input.refs) if (carried(ref.name)) ours.set(ref.name, ref.oid);
  const theirs = new Map<string, ObjectId>();
  for (const ref of options.remote) if (carried(ref.name)) theirs.set(ref.name, ref.oid);
  const base = new Map<string, ObjectId>();
  for (const [name, oid] of Object.entries(options.synced)) if (carried(name)) base.set(name, oid);

  const names = [...new Set([...ours.keys(), ...theirs.keys(), ...base.keys()])].sort();
  const pull: PullUpdate[] = [];
  const overwrite: Record<string, ObjectId> = {};
  const remove: Record<string, ObjectId> = {};
  const conflicts: GitGithubConflict[] = [];
  const missing = new Set<ObjectId>();

  const takeTheirs = (name: string, o: ObjectId | undefined, t: ObjectId | undefined): void => {
    if (t !== undefined && !input.has(t)) {
      missing.add(t);
      conflicts.push({ ref: name, reason: NOT_FETCHED });
      return;
    }
    pull.push({ name, oldOid: o ?? ZERO_OID, newOid: t ?? ZERO_OID });
  };

  /** Ours to GitHub. A creation or a fast-forward needs no word: the mirror makes those. */
  const sendOurs = async (
    name: string,
    o: ObjectId | undefined,
    t: ObjectId | undefined,
  ): Promise<void> => {
    if (o === undefined) {
      if (t !== undefined) remove[name] = t;
      return;
    }
    if (t === undefined) return;
    const isTag = name.startsWith("refs/tags/");
    const from = await commitOf(input, t);
    const to = await commitOf(input, o);
    const forward =
      !isTag && from !== null && to !== null && (await isAncestor(input.graph, from, to));
    if (!forward) overwrite[name] = t;
  };

  for (const name of names) {
    const o = ours.get(name);
    const t = theirs.get(name);
    const b = base.get(name);
    if (o === t) continue;
    if (o === b) {
      takeTheirs(name, o, t);
      continue;
    }
    if (t === b) {
      await sendOurs(name, o, t);
      continue;
    }
    // Both moved since they agreed (or nothing was agreed yet).
    if (o === undefined || t === undefined) {
      conflicts.push({ ref: name, reason: DELETED_AND_MOVED });
      continue;
    }
    if (name.startsWith("refs/tags/")) {
      conflicts.push({ ref: name, reason: TAG_DIFFERS });
      continue;
    }
    if (!input.has(t)) {
      missing.add(t);
      conflicts.push({ ref: name, reason: NOT_FETCHED });
      continue;
    }
    const mine = await commitOf(input, o);
    const yours = await commitOf(input, t);
    if (mine !== null && yours !== null) {
      if (await isAncestor(input.graph, mine, yours)) {
        pull.push({ name, oldOid: o, newOid: t });
        continue;
      }
      if (await isAncestor(input.graph, yours, mine)) continue; // The mirror fast-forwards GitHub's.
    }
    conflicts.push({ ref: name, reason: BOTH_MOVED });
  }

  return { pull, overwrite, remove, conflicts, missing: [...missing] };
}

/**
 * GitHub's values this repository lacks, for the refs a run may bring here:
 * those that differ from ours. Read before the plan, so the fetch can bring
 * them and the plan can walk them.
 */
export const wantedFrom = (
  ours: readonly Ref[],
  remote: ReadonlyArray<{ readonly name: string; readonly oid: ObjectId }>,
  exclude: readonly string[],
): ObjectId[] => {
  const excluded = excluder(exclude);
  const here = new Map(ours.map((ref) => [ref.name, ref.oid]));
  const wants = new Set<ObjectId>();
  for (const ref of remote) {
    if (!isMirroredNamespace(ref.name) || excluded(ref.name)) continue;
    if (here.get(ref.name) !== ref.oid) wants.add(ref.oid);
  }
  return [...wants];
};

/**
 * What both sides agree on after a run: every carried ref whose value is
 * the same on each, and for the rest the base they had, so a conflict stays
 * one until somebody resolves it.
 */
export const agreedRefs = (
  ours: readonly Ref[],
  remote: ReadonlyArray<{ readonly name: string; readonly oid: ObjectId }>,
  previous: Readonly<Record<string, string>>,
  exclude: readonly string[],
): Record<string, string> => {
  const excluded = excluder(exclude);
  const carried = (name: string): boolean => isMirroredNamespace(name) && !excluded(name);
  const here = new Map<string, ObjectId>();
  for (const ref of ours) if (carried(ref.name)) here.set(ref.name, ref.oid);
  const there = new Map<string, ObjectId>();
  for (const ref of remote) if (carried(ref.name)) there.set(ref.name, ref.oid);
  const agreed: Record<string, string> = {};
  for (const name of [...new Set([...here.keys(), ...there.keys()])].sort()) {
    const o = here.get(name);
    const t = there.get(name);
    if (o !== undefined && o === t) agreed[name] = o;
    else if (previous[name] !== undefined && (o !== undefined || t !== undefined)) {
      agreed[name] = previous[name]!;
    }
  }
  return agreed;
};
