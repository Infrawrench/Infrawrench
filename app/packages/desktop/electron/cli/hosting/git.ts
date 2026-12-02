// The checkout `infrawrench hosting` runs in, read with git (never written,
// never fetched: nothing here touches the network). `up` uses all of it: which
// repository the `origin` remote is (to find the project), the branch (to find
// its environment), and whether the branch has commits the forge has not seen
// (said plainly, never pushed for the user). Any other command uses only the
// repository, to pick the project when `--project` is not given.
import { Effect } from "effect";
import { runGit } from "../git-secret/repo";
import { loadCore } from "./core";

export interface Checkout {
  /** The worktree's top directory. */
  readonly root: string;
  /** `remote.origin.url`, or null when there is no origin. */
  readonly remoteUrl: string | null;
  /** `owner/name` of the origin remote, lower-cased; null when it is not a repository URL. */
  readonly repository: string | null;
  /** The branch checked out; null when HEAD is detached. */
  readonly branch: string | null;
  /** The commit checked out; null before the first commit. */
  readonly head: string | null;
  /** The branch's remote-tracking ref (`origin/main`), as of the last fetch; null when none. */
  readonly upstream: string | null;
  /** Commits on HEAD the upstream does not have; null without an upstream. */
  readonly ahead: number | null;
  /** Uncommitted changes in the worktree (they never deploy). */
  readonly dirty: boolean;
}

const out = async (args: readonly string[], cwd: string): Promise<string | null> => {
  const run = await runGit(args, { cwd });
  const text = run.stdout.toString("utf8").trim();
  return run.code === 0 && text !== "" ? text : null;
};

/** The checkout at `cwd`, or null outside a git repository (or without git). */
export async function readCheckout(
  cwd: string,
  repositoryOf: (remote: string) => string | null,
): Promise<Checkout | null> {
  const root = await out(["rev-parse", "--show-toplevel"], cwd);
  if (root === null) return null;
  const [remoteUrl, branch, head, status] = await Promise.all([
    out(["config", "--get", "remote.origin.url"], root),
    out(["symbolic-ref", "--short", "-q", "HEAD"], root),
    out(["rev-parse", "--verify", "-q", "HEAD"], root),
    runGit(["status", "--porcelain", "--untracked-files=no"], { cwd: root }),
  ]);
  let upstream: string | null = null;
  if (branch !== null) {
    upstream = await out(
      ["rev-parse", "--abbrev-ref", "--symbolic-full-name", `${branch}@{upstream}`],
      root,
    );
    // No tracking branch configured: the origin's branch of the same name, if fetched.
    if (upstream === null && remoteUrl !== null) {
      const sameName = `refs/remotes/origin/${branch}`;
      if ((await out(["rev-parse", "--verify", "-q", sameName], root)) !== null) {
        upstream = `origin/${branch}`;
      }
    }
  }
  let ahead: number | null = null;
  if (upstream !== null && head !== null) {
    const count = await out(["rev-list", "--count", `${upstream}..HEAD`], root);
    ahead = count === null ? null : Number(count);
  }
  return {
    root,
    remoteUrl,
    repository: remoteUrl === null ? null : repositoryOf(remoteUrl),
    branch,
    head,
    upstream,
    ahead: ahead !== null && Number.isFinite(ahead) ? ahead : null,
    dirty: status.code === 0 && status.stdout.toString("utf8").trim() !== "",
  };
}

/** {@link readCheckout} for the working directory. */
export const currentCheckout = Effect.gen(function* () {
  const core = yield* loadCore;
  return yield* Effect.promise(() =>
    readCheckout(process.cwd(), (remote) => core.hostingRepositoryOfRemote(remote)),
  );
});
