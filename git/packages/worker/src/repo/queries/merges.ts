/**
 * Merging: the trial that says whether a pull request merges, the merge
 * itself in its three ways, and bringing a head branch up to date.
 *
 * A merge is computed against the base as it was read, its objects are
 * written, and the base branch is moved only if it is still there
 * (`applyUpdates` compares). Losing that race costs nothing but the work:
 * the objects written are unreachable, and the merge is computed once more
 * against the new base before the caller is told the base moved.
 */
import { GitError, type ObjectId, type Signature, isObjectId } from "@infrawrench/git-core";
import {
  type MergeOutcome as OpsOutcome,
  type ObjectCache,
  type Landing,
  aheadBehind,
  changeId,
  changedPaths,
  landedIn,
  mergeBases,
  mergeWithCommit,
  normalizeMessage,
  rebaseMerge,
  signature,
  squashMerge,
} from "@infrawrench/git-ops";
import type { GitEventActor } from "../../env";
import {
  type CommitIdentity,
  LANDED_SEARCH,
  MAX_LANDED_HEADS,
  type MergeInput,
  type MergeOutcome,
  type ReaderLanded,
  type ReaderMergeability,
  RepoReaderError,
  type UpdateBranchInput,
  type UpdateBranchOutcome,
} from "../reader";
import type { SecretMerger } from "@infrawrench/git-ops";
import { secretMerger } from "../do/secret-merge";
import { trialMerge } from "./diffs";
import { moveRef } from "./refs";
import {
  BRANCH,
  type ReaderContext,
  type Session,
  boundedCache,
  branchTip,
  openSession,
} from "./session";

/** The base moved under a merge this many times before the caller hears of it. */
const MERGE_ATTEMPTS = 2;
/**
 * Largest file `landed` merges as text, one version of it: four times the
 * usual bound, as a single file's view has. A file a branch changed and the
 * base changed again is merged to tell, and three versions of it are held.
 */
const LANDED_TEXT_BYTES = 8 * 1024 * 1024;
/** How far back along the base's first-parent line `landed` compares commits with a branch's change. */
const SQUASH_SEARCH = 1_000;

const who = (cx: ReaderContext, identity: CommitIdentity): Signature => {
  const name = identity.name.trim() !== "" ? identity.name : identity.email.split("@")[0] || "user";
  try {
    return signature({ name, email: identity.email }, cx.now);
  } catch (error) {
    // A name made only of characters git strips.
    if (error instanceof GitError)
      return signature({ name: "user", email: identity.email }, cx.now);
    throw error;
  }
};

const limited = (error: unknown): never => {
  if (error instanceof GitError && error.code === "limit") {
    throw new RepoReaderError("too_large", error.message);
  }
  throw error;
};

const pathsOf = (outcome: Extract<OpsOutcome, { status: "conflicts" }>): string[] => [
  ...new Set(outcome.conflicts.map((conflict) => conflict.path)),
];

/** A session that has `headOid`, copied in from its repository when that is another one. */
async function withHead(
  cx: ReaderContext,
  headRepositoryId: string,
  headOid: ObjectId,
): Promise<Session> {
  if (!(await cx.repo.importFrom(headRepositoryId, [headOid]))) {
    throw new RepoReaderError("ref_not_found", "The head commit is not there");
  }
  const session = await openSession(cx);
  if (!(await session.objects.has(headOid))) {
    throw new RepoReaderError("ref_not_found", "The head commit is not there");
  }
  return session;
}

const baseTip = (session: Session, name: string): ObjectId => {
  const oid = branchTip(session, name);
  if (oid === null) {
    throw new RepoReaderError("ref_not_found", `There is no branch ${JSON.stringify(name)}`);
  }
  return oid;
};

export async function mergeability(
  cx: ReaderContext,
  input: { readonly baseRef: string; readonly headRepositoryId: string; readonly headOid: string },
): Promise<ReaderMergeability> {
  const session = await withHead(cx, input.headRepositoryId, input.headOid);
  const baseOid = baseTip(session, input.baseRef);
  const trial = await trialMerge(session, baseOid, input.headOid);
  let counts = { ahead: 0, behind: 0 };
  try {
    counts = await aheadBehind(session.cache, input.headOid, baseOid);
  } catch (error) {
    limited(error);
  }
  return {
    state: trial.conflictFiles.length > 0 ? "conflicting" : "clean",
    conflictFiles: trial.conflictFiles,
    baseOid,
    headOid: input.headOid,
    mergeBaseOid: trial.mergeBaseOid,
    aheadBy: counts.ahead,
    behindBy: counts.behind,
  };
}

export async function landed(
  cx: ReaderContext,
  input: {
    readonly baseRef: string;
    readonly heads: readonly string[];
    readonly since?: string | undefined;
  },
): Promise<ReaderLanded> {
  if (input.heads.length > MAX_LANDED_HEADS) {
    throw new RepoReaderError("too_large", `At most ${MAX_LANDED_HEADS} heads at a time`);
  }
  // One session for every head: the base's history is walked once and read from the cache after.
  const session = await openSession(cx);
  const baseOid = baseTip(session, input.baseRef);
  // Larger files merged as text than elsewhere: a file a branch changed and the base changed
  // again since (a long KNOWLEDGE.md) is otherwise a `too-large` conflict, and never landed.
  const cache = boundedCache(session, { maxTextBytes: LANDED_TEXT_BYTES });
  // The base's first-parent line, newest first, read as far back as a head needs it.
  const line = new FirstParents(cache, baseOid);
  const changes = new ChangesOnLine(cache, line);
  const heads: Array<ReaderLanded["heads"][number]> = [];
  for (const head of input.heads) {
    if (!isObjectId(head) || !(await session.objects.has(head))) {
      heads.push(null);
      continue;
    }
    let landing: Landing | null;
    try {
      landing = await landedIn(cache, baseOid, head, {
        secretMerger: secretMerger(cx.repo.secrets, { store: false }),
      });
    } catch (error) {
      // Over the limits, or something of it missing: this head cannot be told, the others still can.
      if (!(error instanceof GitError)) throw error;
      landing = null;
    }
    heads.push(
      landing
        ? await landedAt(
            cache,
            line,
            head,
            landing,
            secretMerger(cx.repo.secrets, { store: false }),
          )
        : await squashedAs(cache, changes, baseOid, head, input.since),
    );
  }
  return { baseOid, heads };
}

/**
 * A base's first-parent line, newest first, read one commit at a time as far
 * back as it is asked for, up to `LANDED_SEARCH` commits. Not stopped at the
 * tip before a push: a page whose branch went before a push to the base is
 * settled by that push, and the commit it landed in can be weeks older.
 */
class FirstParents {
  private readonly oids: ObjectId[];
  private ended = false;

  constructor(
    private readonly cache: ObjectCache,
    tip: ObjectId,
  ) {
    this.oids = [tip];
  }

  /** The commit `index` first parents back from the tip, or null past the root or the limit. */
  async at(index: number): Promise<ObjectId | null> {
    while (this.oids.length <= index) {
      if (this.ended || this.oids.length >= LANDED_SEARCH) return null;
      const parent = (await this.cache.node(this.oids.at(-1)!)).parents[0];
      if (parent === undefined) {
        this.ended = true;
        return null;
      }
      this.oids.push(parent);
    }
    return this.oids[index]!;
  }

  /** How many commits of the line have been read. */
  get length(): number {
    return this.oids.length;
  }
}

/** Each commit of a first-parent line's own change, read once however many heads ask. */
class ChangesOnLine {
  private readonly paths = new Map<ObjectId, string | null>();
  private readonly ids = new Map<ObjectId, string | null>();

  constructor(
    private readonly cache: ObjectCache,
    readonly line: FirstParents,
  ) {}

  /** The paths the commit changes against its parent; null for a merge, a root or too many. */
  async pathsOf(oid: ObjectId): Promise<string | null> {
    if (!this.paths.has(oid)) {
      const node = await this.cache.node(oid);
      this.paths.set(
        oid,
        node.parents.length === 1
          ? await changedPaths(
              this.cache,
              (await this.cache.node(node.parents[0]!)).tree,
              node.tree,
            )
          : null,
      );
    }
    return this.paths.get(oid)!;
  }

  async idOf(oid: ObjectId): Promise<string | null> {
    if (!this.ids.has(oid)) {
      const node = await this.cache.node(oid);
      const parent = (await this.cache.node(node.parents[0]!)).tree;
      this.ids.set(oid, await changeId(this.cache, parent, node.tree));
    }
    return this.ids.get(oid)!;
  }
}

/**
 * A head that does not merge cleanly into the base, or would still change
 * it, can have been squashed into it all the same: the base edited the
 * squash's lines again since. It is `applied` when one commit of the base's
 * first-parent line makes the same change as the whole branch (`changeId` in
 * git-ops: the same files, the same lines removed and added), as `git
 * cherry` tells a picked commit. Looked for after `since` (the commits a
 * push brought) when given, else back to the head's merge base, at most
 * `SQUASH_SEARCH` commits; the oldest match is the squash.
 */
async function squashedAs(
  cache: ObjectCache,
  changes: ChangesOnLine,
  baseOid: ObjectId,
  head: ObjectId,
  since: string | undefined,
): Promise<{ readonly landing: Landing; readonly commitOid: string } | null> {
  try {
    const bases = await mergeBases(cache, baseOid, head);
    if (bases.length !== 1) return null;
    const mergeBase = bases[0]!;
    const before = (await cache.node(mergeBase)).tree;
    const after = (await cache.node(head)).tree;
    const paths = await changedPaths(cache, before, after);
    if (paths === null) return null;
    let id: string | null | undefined;
    let found: ObjectId | null = null;
    for (let index = 0; index < SQUASH_SEARCH; index++) {
      const oid = await changes.line.at(index);
      if (oid === null || oid === since || oid === mergeBase) break;
      if ((await changes.pathsOf(oid)) !== paths) continue;
      id ??= await changeId(cache, before, after);
      if (id !== null && (await changes.idOf(oid)) === id) found = oid;
    }
    return found === null ? null : { landing: "applied", commitOid: found };
  } catch (error) {
    // Over the limits, or something missing: not known to have landed.
    if (!(error instanceof GitError)) throw error;
    return null;
  }
}

/**
 * The oldest commit of the base's first-parent line that has the head, its
 * tip known to: back 1, 2, 4, 8 commits... until one does not have it (or
 * the line ends), then halving between the two. A change that is in stays
 * in, unless someone reverted it, and then any commit that has it will do.
 * Looking back by doubling costs a handful of trial merges for a branch
 * merged in the push being handled and finds one merged weeks before.
 */
async function landedAt(
  cache: ObjectCache,
  line: FirstParents,
  head: ObjectId,
  atTip: Landing,
  merger: SecretMerger,
): Promise<{ readonly landing: Landing; readonly commitOid: string }> {
  let found: { readonly landing: Landing; readonly commitOid: string } = {
    landing: atTip,
    commitOid: (await line.at(0))!,
  };
  // `lo` has it; `hi` is the first index known not to, or one past the end of the line.
  let lo = 0;
  let hi: number | null = null;
  try {
    for (let back = 1; hi === null; back *= 2) {
      const oid = await line.at(back);
      if (oid === null) {
        hi = line.length;
        break;
      }
      const landing = await landedIn(cache, oid, head, { secretMerger: merger });
      if (landing) {
        lo = back;
        found = { landing, commitOid: oid };
      } else hi = back;
    }
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      const oid = (await line.at(mid))!;
      const landing = await landedIn(cache, oid, head, { secretMerger: merger });
      if (landing) {
        lo = mid;
        found = { landing, commitOid: oid };
      } else hi = mid;
    }
  } catch (error) {
    // A commit of the line that cannot be read, or a merge over the limits: the newest found stands.
    if (!(error instanceof GitError)) throw error;
  }
  return found;
}

/** Writes what a merge made and moves the branch, if it is still where the merge read it. */
async function land(
  cx: ReaderContext,
  outcome: Extract<OpsOutcome, { status: "merged" | "fast-forward" }>,
  ref: string,
  from: ObjectId,
  actor: GitEventActor | null,
): Promise<"moved" | "stale" | "missing"> {
  if (outcome.status === "merged") {
    await cx.repo.writeObjects(outcome.objects.map(({ type, data }) => ({ type, data })));
  }
  const moved = await moveRef(
    cx,
    { name: ref, oldOid: from, newOid: outcome.commit },
    { actor, notify: true },
  );
  return moved === "exists" ? "stale" : moved;
}

export async function merge(cx: ReaderContext, input: MergeInput): Promise<MergeOutcome> {
  const committer = who(cx, input.committer);
  const title = input.title.trim() !== "" ? input.title : `Merge ${input.headOid.slice(0, 7)}`;
  const message = normalizeMessage(`${title}\n\n${input.message}`);

  for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
    const session = await withHead(cx, input.headRepositoryId, input.headOid);
    const baseOid = baseTip(session, input.baseRef);
    let outcome: OpsOutcome;
    try {
      if (input.method === "merge") {
        outcome = await mergeWithCommit(
          session.cache,
          baseOid,
          input.headOid,
          { author: committer, committer, message },
          {
            fastForward: "never",
            theirs: input.headOid.slice(0, 7),
            ours: input.baseRef,
            secretMerger: secretMerger(cx.repo.secrets, { store: true }),
          },
        );
      } else if (input.method === "squash") {
        const head = await session.cache.commit(input.headOid);
        const author: Signature = {
          name: head.author.name,
          email: head.author.email,
          timestamp: committer.timestamp,
          timezoneOffset: 0,
        };
        outcome = await squashMerge(
          session.cache,
          baseOid,
          input.headOid,
          { author, committer, message },
          {
            theirs: input.headOid.slice(0, 7),
            ours: input.baseRef,
            secretMerger: secretMerger(cx.repo.secrets, { store: true }),
          },
        );
      } else {
        outcome = await rebaseMerge(session.cache, baseOid, input.headOid, committer, {
          maxCommits: cx.limits.rebaseCommits,
          secretMerger: secretMerger(cx.repo.secrets, { store: true }),
        });
      }
    } catch (error) {
      return limited(error);
    }
    if (outcome.status === "conflicts") {
      return { merged: false, reason: "conflicts", conflictFiles: pathsOf(outcome) };
    }
    // The base already has everything the head has: nothing to write, nothing to move.
    if (outcome.status === "up-to-date") return { merged: true, commitOid: baseOid };
    const landed = await land(cx, outcome, BRANCH + input.baseRef, baseOid, input.actor);
    if (landed === "moved") return { merged: true, commitOid: outcome.commit };
    if (landed === "missing") {
      throw new RepoReaderError("ref_not_found", `There is no branch ${input.baseRef}`);
    }
  }
  return { merged: false, reason: "base_moved" };
}

export async function updateBranch(
  cx: ReaderContext,
  input: UpdateBranchInput,
): Promise<UpdateBranchOutcome> {
  const committer = who(cx, input.committer);
  let session = await openSession(cx);
  const headOid = baseTip(session, input.headRef);
  if (input.expectedHeadOid !== undefined && input.expectedHeadOid !== headOid) {
    throw new RepoReaderError("head_moved", "The branch has moved since it was looked at");
  }
  let baseOid: ObjectId;
  if (input.baseRepositoryId === cx.locator.id) {
    baseOid = baseTip(session, input.baseRef);
  } else {
    const { refs } = await cx.repo.peer(input.baseRepositoryId).listRefs();
    const found = refs.find((ref) => ref.name === BRANCH + input.baseRef);
    if (!found || !(await cx.repo.importFrom(input.baseRepositoryId, [found.oid]))) {
      throw new RepoReaderError("ref_not_found", `There is no branch ${input.baseRef} there`);
    }
    baseOid = found.oid;
    session = await openSession(cx);
  }

  let outcome: OpsOutcome;
  try {
    outcome =
      input.method === "merge"
        ? await mergeWithCommit(
            session.cache,
            headOid,
            baseOid,
            {
              author: committer,
              committer,
              message: `Merge branch '${input.baseRef}' into ${input.headRef}\n`,
            },
            {
              fastForward: "never",
              ours: input.headRef,
              theirs: input.baseRef,
              secretMerger: secretMerger(cx.repo.secrets, { store: true }),
            },
          )
        : await rebaseMerge(session.cache, baseOid, headOid, committer, {
            maxCommits: cx.limits.rebaseCommits,
            secretMerger: secretMerger(cx.repo.secrets, { store: true }),
          });
  } catch (error) {
    return limited(error);
  }
  if (outcome.status === "conflicts") {
    return { updated: false, reason: "conflicts", conflictFiles: pathsOf(outcome) };
  }
  // Merge: the head has the base already. Rebase: the head has nothing of its own, so it becomes the base.
  const target = outcome.commit;
  if (outcome.status === "up-to-date" && (input.method === "merge" || target === headOid)) {
    return { updated: false, reason: "up_to_date", headOid };
  }
  // Rebase: every commit already sits on the base.
  if (target === headOid) return { updated: false, reason: "up_to_date", headOid };
  const landed = await land(
    cx,
    outcome.status === "up-to-date" ? { status: "fast-forward", commit: target } : outcome,
    BRANCH + input.headRef,
    headOid,
    input.actor,
  );
  if (landed !== "moved") {
    throw new RepoReaderError("head_moved", "The branch moved while it was being updated");
  }
  return { updated: true, headOid: target };
}
