// `infrawrench git secret`: secret files on git.infrawrench.com, from a
// checkout. `install` sets up the `iwsecret` filter, diff and merge driver
// and the pre-push upload; `add` marks paths; `status` lists them. The rest
// are what Git runs (`filter-process`, `textconv`, `merge`, `pre-push`).
//
//   git secret status   → { remote, access, files: [{ path, mode, checkedOut }] }
//
// It works the same in the standalone CLI: nothing here touches Electron,
// the local workspace or a cloud session. The forge is called with the Git
// credential the push uses, or INFRAWRENCH_GIT_TOKEN.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { CliExit, CliFailure } from "../effect/errors";
import * as Print from "../effect/print";
import { CliSession } from "../effect/session";
import { c, safe } from "../output";
import {
  SecretSession,
  mergeDriver,
  prePush,
  runFilterProcess,
  textconv,
} from "../git-secret/filter";
import { configSet, forgeCredential, forgeRepo, gitDir, gitTop, runGit } from "../git-secret/repo";

const clientCore = () => import("@infrawrench/client-core");
const formats = () => import("@infrawrench/client-core/git-secret-files");

const commandFlag = Flag.String("command").pipe(
  Flag.withDescription("How Git starts the CLI (default: infrawrench)"),
  Flag.optional,
);

const top = Effect.gen(function* () {
  const root = yield* Effect.promise(() => gitTop(process.cwd()));
  if (!root) return yield* new CliFailure({ message: "Not inside a Git repository." });
  return root;
});

/** Tracked files marked `filter=iwsecret`. */
async function markedFiles(root: string): Promise<string[]> {
  const listed = await runGit(["ls-files", "-z"], { cwd: root });
  const paths = listed.stdout.toString("utf8").split("\0").filter(Boolean);
  if (paths.length === 0) return [];
  const attrs = await runGit(["check-attr", "-z", "--stdin", "filter"], {
    cwd: root,
    input: paths.join("\0"),
  });
  const parts = attrs.stdout.toString("utf8").split("\0");
  const out: string[] = [];
  for (let i = 0; i + 2 < parts.length; i += 3)
    if (parts[i + 2] === "iwsecret") out.push(parts[i]!);
  return out;
}

const install = Command.make(
  "install",
  { command: commandFlag },
  Effect.fn("git.secret.install")(function* ({ command }) {
    const root = yield* top;
    const cli = Option.getOrElse(command, () => "infrawrench");
    const hooks = yield* Effect.promise(() => clientCore());
    for (const [key, value] of hooks.gitSecretConfig(cli)) {
      yield* Effect.promise(() => configSet(root, key, value));
    }
    // The pre-push block, beside whatever else the hook does. Git answers
    // relative to `root`, or absolute in a linked worktree or with an
    // absolute core.hooksPath, so resolve rather than join.
    const hooksDir = resolve(
      root,
      (yield* Effect.promise(() =>
        runGit(["rev-parse", "--git-path", "hooks"], { cwd: root }),
      )).stdout
        .toString("utf8")
        .trim(),
    );
    const hookPath = join(hooksDir, hooks.GIT_SECRET_HOOK);
    const before = existsSync(hookPath) ? readFileSync(hookPath, "utf8") : null;
    const next = hooks.withGitSecretHook(before, hooks.gitSecretHookBlock(cli));
    if (next.change !== "unchanged") {
      const { mkdirSync } = yield* Effect.promise(() => import("node:fs"));
      mkdirSync(hooksDir, { recursive: true });
      writeFileSync(hookPath, next.text);
      chmodSync(hookPath, 0o755);
    }
    // A key kept from before may be another repository's of the same name.
    const dir = yield* Effect.promise(() => gitDir(root));
    if (dir) rmSync(join(dir, "infrawrench", "secrets", "key"), { force: true });

    const forge = yield* Effect.promise(() => forgeRepo(root));
    const credential = forge ? yield* Effect.promise(() => forgeCredential(root, forge)) : null;
    // Files checked out before the filter was there are still pointers: check them out again.
    const f = yield* Effect.promise(() => formats());
    let refreshed = 0;
    for (const path of yield* Effect.promise(() => markedFiles(root))) {
      const file = join(root, path);
      if (!existsSync(file)) continue;
      const content = new Uint8Array(readFileSync(file));
      if (f.inspectSecretBlob(path, content) === null) continue;
      const clean = yield* Effect.promise(() =>
        runGit(["diff", "--quiet", "--", path], { cwd: root }),
      );
      if (clean.code !== 0) continue;
      rmSync(file);
      yield* Effect.promise(() => runGit(["checkout", "--", path], { cwd: root }));
      refreshed++;
    }
    const cliSession = yield* CliSession;
    if (cliSession.output === "json") {
      return yield* Print.json({
        installed: true,
        hook: { path: hookPath, change: next.change },
        remote: forge ? `${forge.origin}/${forge.owner}/${forge.name}` : null,
        credential: credential !== null,
        refreshed,
      });
    }
    yield* Print.line(
      `${c.green("✓")} The iwsecret filter, diff and merge driver are set up in this repository.`,
    );
    yield* Print.line(`  pre-push hook: ${next.change} ${c.dim(safe(hookPath))}`);
    if (!forge) {
      yield* Print.line(
        c.yellow(
          "  The origin remote is not a repository on git.infrawrench.com: set iwsecret.url.",
        ),
      );
    } else if (credential === null) {
      yield* Print.line(
        c.yellow(
          `  No HTTPS credential for ${safe(forge.host)}: an SSH-only checkout needs INFRAWRENCH_GIT_TOKEN (a personal access token) for secret files.`,
        ),
      );
    }
    if (refreshed > 0)
      yield* Print.line(
        `  checked out ${refreshed} secret file${refreshed === 1 ? "" : "s"} again`,
      );
  }),
).pipe(
  Command.withDescription(
    "Set up the secret file filter, diff, merge driver and pre-push hook here",
  ),
);

const add = Command.make(
  "add",
  {
    pattern: Argument.String("path|glob").pipe(
      Argument.withDescription("A path or a .gitattributes pattern"),
    ),
  },
  Effect.fn("git.secret.add")(function* ({ pattern }) {
    const root = yield* top;
    const f = yield* Effect.promise(() => formats());
    const line = f.secretAttributesLine(pattern);
    const file = join(root, ".gitattributes");
    const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
    const present = existing.split(/\r?\n/).some((each) => each.trim() === line);
    if (!present)
      appendFileSync(file, `${existing === "" || existing.endsWith("\n") ? "" : "\n"}${line}\n`);
    // Stage .gitattributes, then clean what is already tracked there so the
    // index holds pointers. `--renormalize` only touches tracked files and
    // Git refuses a pathspec that matches nothing, which is the usual case
    // for a path that is untracked (often gitignored too) and for a new
    // .gitattributes, so each step runs only on what it can match.
    const staged = yield* Effect.promise(() =>
      runGit(["add", "--", ".gitattributes"], { cwd: root }),
    );
    if (staged.code !== 0) {
      return yield* new CliFailure({
        message: `git add .gitattributes failed: ${staged.stderr.trim()}`,
      });
    }
    const tracked = yield* Effect.promise(() =>
      runGit(["ls-files", "-z", "--", `:(glob)${pattern}`], { cwd: root }),
    );
    if (tracked.code === 0 && tracked.stdout.length > 0) {
      const renormalized = yield* Effect.promise(() =>
        runGit(["add", "--renormalize", "--", `:(glob)${pattern}`], { cwd: root }),
      );
      if (renormalized.code !== 0) {
        return yield* new CliFailure({
          message: `git add --renormalize failed: ${renormalized.stderr.trim()}`,
        });
      }
    }
    yield* Print.line(
      `${c.green("✓")} ${present ? "Already marked" : "Marked"} ${safe(pattern)} as secret in .gitattributes.`,
    );
    yield* Print.line(
      c.dim("  Commit .gitattributes and the files; the pre-push hook uploads their contents."),
    );
  }),
).pipe(Command.withDescription("Mark a path or pattern secret and clean what is tracked there"));

const status = Command.make(
  "status",
  {},
  Effect.fn("git.secret.status")(function* () {
    const root = yield* top;
    const f = yield* Effect.promise(() => formats());
    const session = new SecretSession(root);
    const forge = yield* Effect.promise(() => session.forge());
    const access = yield* Effect.promise(() => session.access());
    const files: Array<{
      path: string;
      mode: "file" | "structured" | "plaintext";
      checkedOut: "plaintext" | "pointer" | "missing";
      readable: boolean;
    }> = [];
    for (const path of yield* Effect.promise(() => markedFiles(root))) {
      const staged = yield* Effect.promise(() => runGit(["show", `:${path}`], { cwd: root }));
      const blob = new Uint8Array(staged.stdout);
      const inspected = f.inspectSecretBlob(path, blob);
      const file = join(root, path);
      const working = existsSync(file) ? new Uint8Array(readFileSync(file)) : null;
      files.push({
        path,
        mode: inspected?.mode ?? "plaintext",
        checkedOut:
          working === null
            ? "missing"
            : f.inspectSecretBlob(path, working) !== null
              ? "pointer"
              : "plaintext",
        readable: access === "read",
      });
    }
    const cliSession = yield* CliSession;
    const remote = forge ? `${forge.repo.origin}/${forge.repo.owner}/${forge.repo.name}` : null;
    if (cliSession.output === "json") return yield* Print.json({ remote, access, files });
    yield* Print.keyValues([
      ["remote", remote ? safe(remote) : c.dim("not on git.infrawrench.com")],
      [
        "your access",
        access === null ? c.dim("unknown (offline, or no credential)") : safe(access),
      ],
    ]);
    yield* Print.line();
    if (files.length === 0) {
      return yield* Print.line(
        c.dim("No tracked secret files. `infrawrench git secret add <path>` marks one."),
      );
    }
    yield* Print.table(files, [
      { header: "path", value: (row) => c.bold(safe(row.path)) },
      {
        header: "mode",
        value: (row) =>
          row.mode === "plaintext"
            ? c.red("plaintext (not cleaned)")
            : row.mode === "file"
              ? "whole file"
              : "structured",
      },
      {
        header: "checked out",
        value: (row) =>
          row.checkedOut === "plaintext" ? c.green("plaintext") : c.dim(row.checkedOut),
      },
      { header: "readable", value: (row) => (row.readable ? c.green("yes") : c.dim("no")) },
    ]);
  }),
).pipe(
  Command.withDescription(
    "The repository's secret files, the mode of each, and whether you can read them",
  ),
);

// What Git runs.

const filterProcess = Command.make(
  "filter-process",
  {},
  Effect.fn("git.secret.filter-process")(function* () {
    const session = new SecretSession(process.cwd());
    yield* Effect.promise(() =>
      runFilterProcess(session, process.stdin, (bytes) => {
        process.stdout.write(bytes);
      }),
    );
  }),
).pipe(Command.withDescription("Git's long-running iwsecret filter (run by Git, not by hand)"));

const textconvCommand = Command.make(
  "textconv",
  { file: Argument.String("file") },
  Effect.fn("git.secret.textconv")(function* ({ file }) {
    const session = new SecretSession(process.cwd());
    const out = yield* Effect.promise(() => textconv(session, file));
    process.stdout.write(out);
    const summary = session.summary();
    if (summary) process.stderr.write(`${summary}\n`);
  }),
).pipe(Command.withDescription("Git's iwsecret diff textconv (run by Git, not by hand)"));

const merge = Command.make(
  "merge",
  {
    base: Argument.String("base"),
    ours: Argument.String("ours"),
    theirs: Argument.String("theirs"),
    path: Argument.String("path"),
  },
  Effect.fn("git.secret.merge")(function* ({ base, ours, theirs, path }) {
    const session = new SecretSession(process.cwd());
    const result = yield* Effect.promise(() => mergeDriver(session, base, ours, theirs, path));
    if (result.message) process.stderr.write(`${result.message}\n`);
    if (result.code !== 0) return yield* new CliExit({ exitCode: result.code });
  }),
).pipe(Command.withDescription("Git's iwsecret merge driver (run by Git, not by hand)"));

const prePushCommand = Command.make(
  "pre-push",
  {
    remote: Argument.String("remote").pipe(Argument.optional),
    url: Argument.String("url").pipe(Argument.optional),
  },
  Effect.fn("git.secret.pre-push")(function* ({ remote }) {
    const session = new SecretSession(process.cwd());
    const lines = process.stdin.isTTY ? [] : readFileSync(0, "utf8").split("\n").filter(Boolean);
    const result = yield* Effect.promise(() =>
      prePush(
        session,
        Option.getOrElse(remote, () => "origin"),
        lines,
      ),
    );
    if (result.message) process.stderr.write(`${result.message}\n`);
    if (result.code !== 0) return yield* new CliExit({ exitCode: result.code });
  }),
).pipe(
  Command.withDescription("Uploads what a push's secret files name (run by the pre-push hook)"),
);

export const secret = Command.make("secret", {}, () => Effect.void).pipe(
  Command.withDescription("Secret files on git.infrawrench.com: install, add, status"),
  Command.withSubcommands([
    install,
    add,
    status,
    filterProcess,
    textconvCommand,
    merge,
    prePushCommand,
  ]),
);
