---
title: Push hooks
description: Check the files a push changes before it lands on ombud.io, with Prettier, TypeScript, gofmt and other fast checks, or a WebAssembly tool of your own. Covers rules, paths, block and warn, tools, what the pusher sees, skipping and the limits.
sidebar_order: 11
---

Push hooks run fast checks on the files a push changes, on [ombud.io](../getting-started/get-started) itself, before any branch moves. They do what a pre-commit hook does, without anyone having to install one: a push whose files fail a blocking rule is refused, and the problems are printed in the pusher's terminal.

Hooks are a quick first look, not a replacement for [CI](https://infrawrench.com/docs/features/ci). They see only the changed files, run in seconds, and let a push through when a tool cannot run.

## Turn on a check

An administrator of the repository opens **Settings > Hooks**. The page has three parts: the built-in **Checks**, the repository's **Rules**, and any **Tools** added to it. Nothing runs until a rule uses a check.

![A repository's Settings > Hooks page: the Checks panel listing Prettier, TypeScript, gofmt, Conflict markers and JSON with their versions, and the Rules panel below it with a Prettier rule on "**/*.{ts,tsx}" set to Block and a gofmt rule set to Warn](https://agent-assets.infrawrench.com/docs-screenshots/ombud/security-and-automation/hooks/repo-settings-hooks.png)

Click **Add rule** beside a check to add a rule for it with the check's usual paths, change what you need, and click **Save hooks**.

### The built-in checks

| Check                | What fails it                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Prettier**         | A file Prettier would format differently, with the repository's own Prettier configuration and `.prettierignore`. A parse error is reported too. |
| **TypeScript**       | A syntax error in a TypeScript or JavaScript file. Types are not checked: that needs the whole project and its dependencies, which is CI's job.  |
| **gofmt**            | A Go file gofmt would change, or one that does not parse.                                                                                        |
| **Conflict markers** | A line left from a merge conflict (`<<<<<<<`, `=======`, `>>>>>>>`).                                                                             |
| **JSON**             | A JSON file that does not parse. `tsconfig.json`, `.vscode/*.json` and dev container files may have comments and trailing commas.                |

TypeScript and gofmt are the same builds the [CI runners](https://infrawrench.com/docs/features/ci) use. A check this server cannot run says why on the page, and rules that use it are skipped.

### Prettier's configuration

Prettier reads the configuration at the root of the commit being pushed: the `prettier` key of `package.json`, `.prettierrc` (JSON or YAML), `.prettierrc.json`, `.prettierrc.yaml` or `.prettierrc.yml`, including `overrides`. `.gitignore` and `.prettierignore` are honoured.

A configuration written in JavaScript, TypeScript, JSON5 or TOML, or one that names plugins, cannot be read here. Then the Prettier check is skipped for that push and the reason is printed, so a configuration Prettier would read differently never refuses a push. A configuration file in a subdirectory is not read: the root's applies to every file, so give a subdirectory its own options with `overrides` in the root configuration instead.

## Rules

A rule says which files a check or tool looks at, and what happens when it fails.

| Field          | What to enter                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| **Runs**       | A built-in check, or a tool added under **Tools**.                                                       |
| **Name**       | Optional. What the push's output calls the rule; the check's id (`prettier`, `tool:<id>`) otherwise.     |
| **On failure** | **Block** refuses the push's branch. **Warn** only prints the problems.                                  |
| **Paths**      | Files the rule looks at, one pattern a line. `*` matches within one part of a path, `**` across slashes. |
| **Exclude**    | Optional. Files left out of what **Paths** matches, such as `**/*.gen.ts` or `vendor/**`.                |
| **On**         | Untick to keep a rule without running it.                                                                |

Rules that run the same check or tool share one run: two Prettier rules, one blocking `src/**` and one warning on `docs/**`, start Prettier once over both sets of files, and each rule reports only the problems in its own. The page says when a rule shares a run with others.

## Add a tool of your own

Any command-line tool built for WASI (`wasm32-wasip1`) can be a hook. Open **Tools**, click **Add tool**, and give it:

| Field            | What to enter                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**, **Id** | What the page shows, and the id a rule's `uses` names it by (`tool:<id>`).                                                                                                                                                   |
| **Module**       | **CI builtin**: one of the WASI builtins the CI runners publish, by name and version (`1`, `1.27` or `1.27.3`; the newest that matches). **From an address**: a public `https://` address of a `.wasm` file and its SHA-256. |
| **Arguments**    | What the tool is started with, one a line. The changed files' paths are added after them.                                                                                                                                    |

A module from an address is fetched once, when you save, and kept only if its SHA-256 is the one entered. Pushes run the kept copy and never fetch anything. To move to a new version, enter its address and SHA-256 and save again.

A rule then uses the tool like a built-in check. The tool runs in `/work`, with the changed files laid out under it at their paths, and passes when it exits with 0. A failing tool's problems are printed as they are; when it prints nothing in that form, its exit status and the first lines it printed are shown instead. Lines in its output of the form `path:line:column: message` or `path(line,column): message` that name one of the files are shown as problems in that file.

Each tool runs in a sandbox of its own with no network, no other files of the repository and a limit on its time.

## What the pusher sees

```text
remote: Running push hooks: prettier (3 files), gofmt (1 file)
remote: prettier failed on 1 problem:
remote:   src/app.ts: is not formatted as Prettier would write it
remote: gofmt warned on 1 problem:
remote:   cmd/main.go: is not formatted (run gofmt -w)
To ombud.io:acme/widgets.git
 ! [remote rejected] main -> main (push hook prettier failed (see above))
```

Fix the files, commit, and push again. Only the files as they are in the pushed tip are checked, so a commit in the middle that a later commit fixed does not matter.

### Skipping hooks

An administrator can push past every hook with:

```sh
git push -o skip-hooks
```

The push says that hooks were skipped. Anyone else who passes it is told they cannot, and the hooks run.

## What is checked

- Branches only. Tags and deletions are not checked.
- For an updated branch, the files its new tip changes since the old tip. For a new branch, the files it changes since it left the default branch, so a branch cut from a checkout that has not pulled is not charged with what the default branch did since. For a repository's first push, every file.
- Not symbolic links, submodules, binary files or files over 1 MiB.

A push that changes more than 5,000 files on a branch is not checked, and says so.

## When a tool cannot run

A check that is not available on this server, a tool that fails to start, crashes or runs out of time is reported and skipped, and the push goes on. Hooks never stop people from pushing because of a problem on the server's side.
