/**
 * The code half of a linked GitHub repository's run: branches and tags
 * both ways (`refs.ts` decides which way each goes).
 *
 * 1. GitHub's refs, from its receive-pack advertisement (the same request a
 *    push starts with, so one token and one address do both).
 * 2. GitHub's commits this repository lacks, fetched in one pack
 *    (`fetchPack`) and stored with the checks a push gets, no ref moved.
 * 3. The plan, in the repository's Durable Object, beside the graph.
 * 4. What comes here is applied as a push would be (secret files checked,
 *    the push event announced, so CI, branch pages and review follow), each
 *    ref compared with the value the plan saw. A branch protected here is
 *    left alone unless the link says GitHub may move it.
 * 5. What goes to GitHub is a push mirror's run without force
 *    (`mirror/sync.ts`): creations and fast-forwards, plus exactly the
 *    overwrites and deletions the plan names, every command naming the value
 *    GitHub showed, with everything left alone excluded.
 * 6. Both sides are read again and what they now agree on is the base of
 *    the next run.
 *
 * Nothing here reads Postgres but the protected branches, and nothing is
 * logged: the outcome is sentences safe to store.
 */
import { type ObjectId, type Ref, type RefUpdate, ZERO_OID } from "@infrawrench/git-core";
import {
  FetchPackError,
  type RefUpdateResult,
  SendPackError,
  type SendPackRemote,
  fetchPack,
  fetchReceiveAdvertisement,
  fetchUploadAdvertisement,
} from "@infrawrench/git-protocol";
import type { GitGithubConflict } from "@infrawrench/server-core/db/schema";
import { type MirrorSource, syncMirror } from "../mirror/sync";
import { type TwoWayPlan, type TwoWayPlanOptions, agreedRefs, wantedFrom } from "./refs";

/** The repository, as much of it as the code half needs: its Durable Object in production. */
export interface CodeSource extends MirrorSource {
  listRefs(): Promise<{ refs: Ref[]; head: string }>;
  hasObjects(oids: readonly ObjectId[]): Promise<boolean[]>;
  githubPlan(options: TwoWayPlanOptions): Promise<TwoWayPlan>;
  takeFetched(pack: ReadableStream<Uint8Array>): Promise<{ readonly objects: number }>;
  applyFetched(updates: readonly RefUpdate[]): Promise<RefUpdateResult[]>;
}

export interface CodeSyncInput {
  readonly remote: SendPackRemote;
  readonly synced: Readonly<Record<string, string>>;
  readonly exclude: readonly string[];
  /** Whether GitHub may move this branch (short name) here: false for a protected one, unless the link allows it. */
  readonly mayPull: (branch: string) => boolean;
  readonly deadline: number;
  readonly now: () => number;
  readonly stillMine: () => Promise<boolean>;
  /** The most bytes one fetch from GitHub may bring. */
  readonly maxFetchBytes?: number;
  /**
   * Why a push here would be refused for storage (`server-core/git/quota.ts`),
   * or null. Then nothing is fetched and no ref moves here but a deletion,
   * as for a push.
   */
  readonly quotaRefusal?: string | null;
}

export interface CodeSyncOutcome {
  readonly status: "ok" | "partial" | "error" | "superseded";
  readonly error: string | null;
  readonly pulled: number;
  readonly pushed: number;
  readonly conflicts: readonly GitGithubConflict[];
  /** What both sides agree on, when the run read them again at the end. */
  readonly synced: Record<string, string> | null;
}

const MAX_HAVES = 256;
/** Conflicts kept for the settings page. */
const MAX_CONFLICTS = 50;
const DEFAULT_MAX_FETCH_BYTES = 2 * 1024 * 1024 * 1024;

class FetchTooLarge extends Error {}

const capped = (pack: ReadableStream<Uint8Array>, limit: number): ReadableStream<Uint8Array> => {
  let seen = 0;
  return pack.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > limit) controller.error(new FetchTooLarge());
        else controller.enqueue(chunk);
      },
    }),
  );
};

/** What went wrong, as a sentence that is safe to store and show. */
export const codeSentence = (error: unknown): string => {
  if (error instanceof SendPackError || error instanceof FetchPackError) return error.message;
  if (error instanceof FetchTooLarge)
    return "What GitHub has to send is more than one fetch may bring";
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return "GitHub took too long to answer";
  }
  return "GitHub could not be reached";
};

/**
 * GitHub's reason for refusing one ref, with what to do about the ones a
 * person can act on. The reason is GitHub's own words from the push report.
 */
export const refusalSentence = (reason: string): string =>
  /repository rule violations/i.test(reason)
    ? `${reason}. A ruleset on GitHub blocks it: add this link's GitHub App to the ruleset's bypass list, or exclude the branch from the ruleset`
    : reason;

const BRANCH = "refs/heads/";

/** Tips to offer GitHub as what this repository has: the default branch's first, then branches, then tags. */
const havesOf = (refs: readonly Ref[], head: string): ObjectId[] => {
  const ordered = [...refs].sort((a, b) => {
    const rank = (ref: Ref): number =>
      ref.name === head ? 0 : ref.name.startsWith(BRANCH) ? 1 : 2;
    return rank(a) - rank(b);
  });
  return [...new Set(ordered.map((ref) => ref.peeled ?? ref.oid))].slice(0, MAX_HAVES);
};

export async function syncCode(source: CodeSource, input: CodeSyncInput): Promise<CodeSyncOutcome> {
  let pulled = 0;
  let pushed = 0;
  const conflicts = new Map<string, string>();
  const outcome = (
    status: CodeSyncOutcome["status"],
    error: string | null,
    synced: Record<string, string> | null,
  ): CodeSyncOutcome => ({
    status,
    error,
    pulled,
    pushed,
    conflicts: [...conflicts].slice(0, MAX_CONFLICTS).map(([ref, reason]) => ({ ref, reason })),
    synced,
  });

  let remoteRefs: Array<{ name: string; oid: ObjectId }>;
  try {
    const advertised = await fetchReceiveAdvertisement(input.remote);
    remoteRefs = [...advertised.refs].map(([name, oid]) => ({ name, oid }));
  } catch (error) {
    return outcome("error", codeSentence(error), null);
  }

  // GitHub's commits that are not here yet.
  const { refs: before, head } = await source.listRefs();
  const wants = wantedFrom(before, remoteRefs, input.exclude);
  const quota = input.quotaRefusal ?? null;
  if (wants.length > 0 && quota === null) {
    const present = await source.hasObjects(wants);
    const missing = wants.filter((_, i) => !present[i]);
    if (missing.length > 0) {
      if (!(await input.stillMine())) return outcome("superseded", null, null);
      try {
        const advertisement = await fetchUploadAdvertisement(input.remote);
        const pack = await fetchPack(input.remote, {
          wants: missing,
          haves: havesOf(before, head),
          advertisement,
        });
        await source.takeFetched(capped(pack, input.maxFetchBytes ?? DEFAULT_MAX_FETCH_BYTES));
      } catch (error) {
        return outcome("error", codeSentence(error), null);
      }
    }
  }

  const plan = await source.githubPlan({
    remote: remoteRefs,
    synced: input.synced,
    exclude: input.exclude,
  });
  for (const conflict of plan.conflicts) {
    // Over quota, what was not fetched was not fetched for that reason.
    const unfetched =
      quota !== null && plan.missing.length > 0 && /not here yet/.test(conflict.reason);
    conflicts.set(conflict.ref, unfetched ? quota : conflict.reason);
  }

  // What comes here.
  const allowed: RefUpdate[] = [];
  for (const update of plan.pull) {
    if (quota !== null && update.newOid !== ZERO_OID) {
      conflicts.set(update.name, quota);
      continue;
    }
    if (update.name.startsWith(BRANCH) && !input.mayPull(update.name.slice(BRANCH.length))) {
      conflicts.set(
        update.name,
        "protected here: GitHub's change is not taken without a branch page",
      );
      continue;
    }
    allowed.push(update);
  }
  if (allowed.length > 0) {
    if (!(await input.stillMine())) return outcome("superseded", null, null);
    const results = await source.applyFetched(allowed);
    for (const result of results) {
      if (result.error === null) pulled++;
      else conflicts.set(result.name, `not taken here: ${result.error}`);
    }
  }

  // What goes to GitHub. Everything left alone here is left alone there too.
  const mirrored = await syncMirror(
    source,
    {
      url: input.remote.url,
      authorization: input.remote.authorization ?? "",
      exclude: [...input.exclude, ...conflicts.keys()],
      force: false,
      overwrite: Object.fromEntries(
        Object.entries(plan.overwrite).filter(([name]) => !conflicts.has(name)),
      ),
      remove: Object.fromEntries(
        Object.entries(plan.remove).filter(([name]) => !conflicts.has(name)),
      ),
    },
    {
      fetch: input.remote.fetch,
      now: input.now,
      deadline: input.deadline,
      stillMine: input.stillMine,
      ...(input.remote.signal ? { signal: input.remote.signal } : {}),
    },
  );
  pushed = mirrored.result.created + mirrored.result.updated + mirrored.result.deleted;
  for (const { ref, reason } of mirrored.result.refused) {
    conflicts.set(ref, `not sent to GitHub: ${refusalSentence(reason)}`);
  }
  if (mirrored.status === "superseded") return outcome("superseded", null, null);

  // What both now agree on: the base of the next run.
  let synced: Record<string, string> | null = null;
  try {
    const after = await fetchReceiveAdvertisement(input.remote);
    const { refs: ours } = await source.listRefs();
    synced = agreedRefs(
      ours,
      [...after.refs].map(([name, oid]) => ({ name, oid })),
      input.synced,
      input.exclude,
    );
  } catch {
    // The next run reads them again; the old base still holds for every ref that did not move.
  }
  // A ref GitHub refuses on its own (a ruleset, a hook) is listed with the
  // conflicts and left for the next run; it does not hold back the others,
  // the issues or the statuses.
  if (mirrored.status === "error" && mirrored.targetRefused !== true) {
    return outcome("error", mirrored.error, synced);
  }
  if (mirrored.status === "partial") return outcome("partial", null, synced);
  return outcome("ok", null, synced);
}
