/**
 * A push's hooks, run in the repository's Durable Object before any ref
 * moves (`Repository.hooks`), beside the protected-branch and secret-file
 * checks.
 *
 * **Which files.** For each branch the push moves (`refs/heads/*`; tags and
 * deletions are not checked), the files its new tip changes: against the
 * old tip for an update, against where a new branch left the default
 * branch (their merge base, or the first existing ref's that shares
 * history; the default branch's tip when none does) for a new branch, and
 * every file for a repository's first push. A new branch cut from an older
 * default branch is not charged with what the default branch did since. Only the tip's state is checked, as a pre-commit hook leaves you
 * with: a commit in the middle that a later one fixed is fine. Symbolic
 * links, submodules, binary files and files over {@link HOOK_PUSH_LIMITS}'
 * size are left out.
 *
 * **One run per tool.** Every enabled rule picks its files with its
 * patterns; the rules that use the same thing (`uses`) then share one run
 * over the union of their files, across every branch of the push, and each
 * rule sees the problems in its own files. A path the push gives two
 * different contents (two branches) goes in a second run, since a run's
 * files are one tree. A check that reads the commit's root files (Prettier's
 * configuration) runs once per distinct set of them.
 *
 * **What the pusher sees.** A line per tool as it starts, the problems
 * (`remote: prettier: src/a.ts:3:1: ...`), and a refusal reason for each
 * branch a `block` rule failed on. A `warn` rule only prints.
 *
 * **Fails open.** A tool that cannot run (its module is not published, the
 * isolate failed or ran out of time) is reported and skipped; the push goes
 * on. So is a push too large to check (more changed files than the limit).
 * Hooks are a fast first look, not a gate CI should stop being.
 *
 * **Skipping.** `git push -o skip-hooks` skips them for an administrator,
 * and is printed; anyone else is told they cannot.
 */
import type { HookRule, HookTool } from "@infrawrench/git-contract";
import { type ObjectId, type ObjectReader, ZERO_OID, peelTags } from "@infrawrench/git-core";
import { ObjectCache, diffTreeEntries, isBinary, mergeBase } from "@infrawrench/git-ops";
import type { ReceiveUpdate } from "@infrawrench/git-protocol";
import { type HookEnv, type HookFile, type HookProblem, runnerFor } from "./checks";
import type { HookRunner } from "./checks/types";
import { ruleMatcher } from "./patterns";

export const HOOK_PUSH_LIMITS = {
  /** Changed files looked at per branch; past it the branch is not checked. */
  maxChangedFiles: 5_000,
  /** A file larger than this is not given to any tool. */
  maxFileBytes: 1024 * 1024,
  /** Bytes of files given to tools in one push, over every run. */
  maxTotalBytes: 32 * 1024 * 1024,
  /** Problems printed per rule; the count of the rest follows. */
  maxShownProblems: 20,
  /** Runs at once (a Durable Object may hold ten Dynamic Workers). */
  concurrency: 4,
} as const;

/** The push option that skips hooks, for an administrator. */
export const SKIP_HOOKS_OPTION = "skip-hooks";

export interface HookConfig {
  readonly rules: readonly HookRule[];
  readonly tools: readonly HookTool[];
}

export interface HookPushInput {
  readonly reader: ObjectReader;
  /** The updates the other checks allowed. */
  readonly updates: readonly ReceiveUpdate[];
  /** Every ref's commit before the push, the default branch's first. */
  readonly existing: readonly ObjectId[];
  readonly config: HookConfig;
  readonly env: HookEnv;
  readonly say: (line: string) => void;
  readonly pushOptions: readonly string[];
  /** The pusher administers the repository: may skip. */
  readonly admin: boolean;
  readonly limits?: Partial<typeof HOOK_PUSH_LIMITS>;
}

const FILE_MODES = new Set(["100644", "100755"]);
const ROOT = "";

interface Tip {
  readonly ref: string;
  readonly tree: ObjectId;
  /** Changed files: path to blob. */
  readonly files: ReadonlyMap<string, ObjectId>;
}

/** One run of a tool: one tree's worth of files and the root files it read. */
interface Batch {
  readonly uses: string;
  readonly runner: HookRunner;
  /** The tip whose root files the run reads, and those files' blobs as one key. */
  readonly rootTree: ObjectId;
  readonly rootKey: string;
  /** path -> blob */
  readonly files: Map<string, ObjectId>;
  /** For each path: the rules (by index) and refs that asked for it. */
  readonly askers: Map<string, Array<{ rule: number; ref: string }>>;
}

const label = (rule: HookRule): string => rule.name ?? rule.uses;

const place = (problem: HookProblem): string =>
  problem.path === null
    ? ""
    : `${problem.path}${problem.line !== null ? `:${problem.line}` : ""}${
        problem.line !== null && problem.column !== null ? `:${problem.column}` : ""
      }: `;

/** Runs `tasks` with at most `limit` at once. */
async function pool<T>(tasks: ReadonlyArray<() => Promise<T>>, limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]!();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

/** Runs the hooks. A refusal reason per branch a `block` rule failed on. */
export async function runPushHooks(input: HookPushInput): Promise<Map<string, string>> {
  const limits = { ...HOOK_PUSH_LIMITS, ...input.limits };
  const refused = new Map<string, string>();
  const rules = input.config.rules.filter((rule) => rule.enabled);
  if (rules.length === 0) return refused;
  const branches = input.updates.filter(
    (update) =>
      update.kind !== "delete" &&
      update.newOid !== ZERO_OID &&
      update.name.startsWith("refs/heads/"),
  );
  if (branches.length === 0) return refused;

  if (input.pushOptions.includes(SKIP_HOOKS_OPTION)) {
    if (input.admin) {
      input.say("Push hooks skipped (-o skip-hooks).");
      return refused;
    }
    input.say("Only an administrator may skip push hooks; running them.");
  }

  const cache = new ObjectCache(input.reader, { maxDiffEntries: limits.maxChangedFiles });
  const commitOf = async (oid: ObjectId): Promise<ObjectId | null> => {
    const peeled = await peelTags(input.reader, oid).catch(() => null);
    return peeled?.type === "commit" ? peeled.oid : null;
  };
  const treeOf = async (oid: ObjectId): Promise<ObjectId | null> => {
    const commit = await commitOf(oid);
    return commit ? (await cache.node(commit)).tree : null;
  };

  // The base a new branch is compared with: the default branch's tip, or the first that reads.
  let base: ObjectId | null | undefined;
  const baseTree = async (): Promise<ObjectId | null> => {
    if (base !== undefined) return base;
    base = null;
    for (const oid of input.existing) {
      const tree = await treeOf(oid).catch(() => null);
      if (tree) {
        base = tree;
        break;
      }
    }
    return base;
  };
  // Where a new branch left the default branch (or the first ref it shares history with).
  const forkTree = async (tip: ObjectId): Promise<ObjectId | null> => {
    const commit = await commitOf(tip);
    if (commit) {
      for (const oid of input.existing) {
        const other = await commitOf(oid);
        if (!other) continue;
        const fork = await mergeBase(input.reader, other, commit).catch(() => null);
        if (fork) return treeOf(fork);
      }
    }
    return baseTree();
  };

  const tips: Tip[] = [];
  for (const update of branches) {
    const tree = await treeOf(update.newOid);
    if (!tree) continue;
    const old =
      update.oldOid !== ZERO_OID
        ? await treeOf(update.oldOid).catch(() => null)
        : await forkTree(update.newOid);
    const diff = await diffTreeEntries(cache, old, tree, limits.maxChangedFiles);
    if (diff.truncated) {
      input.say(
        `Push hooks: ${update.name} changes more than ${limits.maxChangedFiles} files; not checked.`,
      );
      continue;
    }
    const files = new Map<string, ObjectId>();
    for (const change of diff.changes) {
      if (change.new && FILE_MODES.has(change.new.mode)) files.set(change.path, change.new.oid);
    }
    if (files.size > 0) tips.push({ ref: update.name, tree, files });
  }
  if (tips.length === 0) return refused;

  // Plan: rule -> files, grouped into runs by what they use.
  const batches: Batch[] = [];
  const unknown = new Set<number>();
  const rootKeys = new Map<string, string>();
  const rootKey = async (runner: HookRunner, tree: ObjectId): Promise<string> => {
    if (runner.rootFiles.length === 0) return ROOT;
    const cacheKey = `${tree}:${runner.rootFiles.join(",")}`;
    const known = rootKeys.get(cacheKey);
    if (known !== undefined) return known;
    const entries = await cache.tree(tree);
    const key = runner.rootFiles
      .map((name) => entries.find((entry) => entry.name === name)?.oid ?? "-")
      .join(",");
    rootKeys.set(cacheKey, key);
    return key;
  };
  const runners = new Map<string, HookRunner | null>();
  for (const [index, rule] of rules.entries()) {
    if (!runners.has(rule.uses)) runners.set(rule.uses, runnerFor(rule.uses, input.config.tools));
    const runner = runners.get(rule.uses)!;
    if (!runner) {
      unknown.add(index);
      continue;
    }
    const matches = ruleMatcher(rule.paths, rule.exclude);
    for (const tip of tips) {
      const key = await rootKey(runner, tip.tree);
      for (const [path, oid] of tip.files) {
        if (!matches(path)) continue;
        // The first run of this tool, with these root files, that has the path free or the same blob.
        let batch = batches.find(
          (candidate) =>
            candidate.uses === rule.uses &&
            candidate.rootKey === key &&
            (candidate.files.get(path) ?? oid) === oid,
        );
        if (!batch) {
          batch = {
            uses: rule.uses,
            runner,
            rootTree: tip.tree,
            rootKey: key,
            files: new Map(),
            askers: new Map(),
          };
          batches.push(batch);
        }
        batch.files.set(path, oid);
        const askers = batch.askers.get(path) ?? [];
        askers.push({ rule: index, ref: tip.ref });
        batch.askers.set(path, askers);
      }
    }
  }
  for (const index of unknown) {
    input.say(
      `Push hooks: ${label(rules[index]!)} uses ${rules[index]!.uses}, which this repository does not have; skipped.`,
    );
  }
  if (batches.length === 0) return refused;

  // Read the files, within the bounds.
  let total = 0;
  const skippedLarge = new Set<string>();
  const blobs = new Map<ObjectId, Uint8Array | null>();
  const read = async (path: string, oid: ObjectId): Promise<Uint8Array | null> => {
    if (blobs.has(oid)) return blobs.get(oid)!;
    let data: Uint8Array | null = null;
    if (!(await cache.overTextLimit(oid, limits.maxFileBytes))) {
      const blob = await cache.blob(oid);
      if (
        blob.length <= limits.maxFileBytes &&
        !isBinary(blob) &&
        total + blob.length <= limits.maxTotalBytes
      ) {
        data = blob;
        total += blob.length;
      } else if (!isBinary(blob)) skippedLarge.add(path);
    } else skippedLarge.add(path);
    blobs.set(oid, data);
    return data;
  };
  const runs: Array<{ batch: Batch; files: HookFile[] }> = [];
  for (const batch of batches) {
    const files: HookFile[] = [];
    for (const [path, oid] of batch.files) {
      const data = await read(path, oid);
      if (data) files.push({ path, data });
    }
    if (files.length > 0) runs.push({ batch, files });
  }
  if (skippedLarge.size > 0) {
    input.say(`Push hooks: ${skippedLarge.size} file(s) too large to check, left out.`);
  }

  const roots = new Map<ObjectId, Map<string, Uint8Array | null>>();
  const rootFiles = async (batch: Batch): Promise<(name: string) => Uint8Array | null> => {
    let found = roots.get(batch.rootTree);
    if (!found) {
      found = new Map();
      const entries = await cache.tree(batch.rootTree);
      for (const name of batch.runner.rootFiles) {
        const entry = entries.find((candidate) => candidate.name === name);
        found.set(
          name,
          entry && FILE_MODES.has(entry.mode) && !(await cache.overTextLimit(entry.oid))
            ? await cache.blob(entry.oid)
            : null,
        );
      }
      roots.set(batch.rootTree, found);
    }
    return (name) => found.get(name) ?? null;
  };

  const counts = new Map<string, number>();
  for (const run of runs)
    counts.set(run.batch.uses, (counts.get(run.batch.uses) ?? 0) + run.files.length);
  input.say(
    `Running push hooks: ${[...counts].map(([uses, count]) => `${uses} (${count} file${count === 1 ? "" : "s"})`).join(", ")}`,
  );

  const outcomes = await pool(
    runs.map(({ batch, files }) => async () => ({
      batch,
      outcome: await batch.runner
        .run(input.env, { files, rootFile: await rootFiles(batch) })
        .catch((error: unknown) => ({
          kind: "skipped" as const,
          reason: `it failed: ${error instanceof Error ? error.message : String(error)}`,
        })),
    })),
    limits.concurrency,
  );

  // Back to rules: each rule's problems in its own files, per branch.
  const perRule = new Map<number, { problems: HookProblem[]; refs: Set<string> }>();
  const skipped = new Map<string, string>();
  for (const { batch, outcome } of outcomes) {
    if (outcome.kind === "skipped") {
      skipped.set(batch.uses, outcome.reason);
      continue;
    }
    for (const problem of outcome.problems) {
      const askers =
        problem.path === null
          ? [...batch.askers.values()].flat()
          : (batch.askers.get(problem.path) ?? []);
      const seen = new Set<number>();
      for (const asker of askers) {
        const entry = perRule.get(asker.rule) ?? { problems: [], refs: new Set<string>() };
        if (!seen.has(asker.rule)) entry.problems.push(problem);
        seen.add(asker.rule);
        entry.refs.add(asker.ref);
        perRule.set(asker.rule, entry);
      }
    }
  }
  for (const [uses, reason] of skipped) input.say(`Push hooks: ${uses} skipped: ${reason}`);

  for (const [index, { problems, refs }] of [...perRule].sort((a, b) => a[0] - b[0])) {
    const rule = rules[index]!;
    const name = label(rule);
    const verdict = rule.mode === "block" ? "failed" : "warned";
    input.say(
      `${name} ${verdict} on ${problems.length} problem${problems.length === 1 ? "" : "s"}:`,
    );
    for (const problem of problems.slice(0, limits.maxShownProblems)) {
      input.say(`  ${place(problem)}${problem.message}`);
    }
    if (problems.length > limits.maxShownProblems) {
      input.say(`  ... and ${problems.length - limits.maxShownProblems} more`);
    }
    if (rule.mode !== "block") continue;
    for (const ref of refs) {
      if (!refused.has(ref)) refused.set(ref, `push hook ${name} failed (see above)`);
    }
  }
  if (perRule.size === 0) input.say("Push hooks passed.");
  return refused;
}
