---
title: Secret files on ombud.io
description: Commit configuration, keys and credentials to a repository on ombud.io so that everyone sees the file exists and changed, and only the people you list can read it.
sidebar_order: 10
---

A repository on [ombud.io](../getting-started/get-started) can mark files as secret. Everyone who can read the repository sees that a secret file exists, where it is, and in which commits it changed. Only the repository's **secret readers** see what is in it.

The commit history is the same for everyone. What is committed at a secret path is a small pointer, or, for YAML and JSON, the file with its values replaced by tokens. The contents are kept by the forge beside the repository, encrypted, and handed to readers' checkouts by a Git filter. Commit ids never depend on who is looking, and the contents never enter a Git object.

## Who sees what

|                                                  | Can read the repository | Can write the repository | Secret reader |
| ------------------------------------------------ | ----------------------- | ------------------------ | ------------- |
| That a secret file exists, its path, its history | Yes                     | Yes                      | Yes           |
| A YAML or JSON file's keys and comments          | Yes                     | Yes                      | Yes           |
| The contents                                     | No                      | No                       | Yes           |
| Add or replace a secret file's contents          | No                      | Yes                      | Yes           |
| Blame of a secret file                           | No                      | No                       | Yes           |

The repository's administrators are always readers. Add other people under **Settings > Secret files**. A reader still needs to be able to read the repository itself.

Raw files, archive downloads and link previews always serve what is committed, the pointer or the skeleton, even to readers, because those addresses get shared.

![Settings > Secret files on a repository: the list of readers with one person added, and the administrators listed below](https://agent-assets.infrawrench.com/docs-screenshots/ombud/security-and-automation/secret-files/repo-settings-secret-files-readers.png)

## Set up a checkout

Secret files need the `infrawrench` CLI ([install it](https://infrawrench.com/docs/getting-started/install)) and one command in each checkout:

```sh
infrawrench git secret install
```

It sets up the `iwsecret` Git filter, diff and merge driver for this repository, and adds a block to its `pre-push` hook that uploads the contents your push's commits name. A `pre-push` hook you already have keeps what it does. Running it again is safe. Files that were checked out before it still hold their pointers; it checks those out again.

The filter calls ombud.io with the credential `git push` uses for it. A checkout that pushes over SSH has no such credential: set `INFRAWRENCH_GIT_TOKEN` to a [personal access token](../getting-started/get-started) instead, and `install` says so when it finds none.

To mark a file or a pattern secret:

```sh
infrawrench git secret add config/prod.yaml
infrawrench git secret add 'deploy/*.key'
```

That adds a line like this to `.gitattributes`, stages it, and cleans what is already tracked there. A path with nothing tracked yet, a gitignored Terraform state for instance, is marked the same way:

```
config/prod.yaml filter=iwsecret diff=iwsecret merge=iwsecret
```

Commit `.gitattributes` and the files, and push. `infrawrench git secret status` lists the checkout's secret files, the mode of each and whether you can read them (`--json` for scripts).

### Without access, or offline

A checkout never fails for lack of access. If you cannot read a secret file, or your machine is offline, the file stays a pointer in your working tree, and Git prints one line saying so.

Someone who can write the repository but not read its secret files can still add or replace them: the filter sends the new contents to the forge, which keeps them and answers the pointer to commit. That needs the network at `git add`.

## Whole files and structured files

YAML (`.yaml`, `.yml`) and JSON (`.json`) files keep their structure. What is committed is the file byte for byte, with each value replaced by a token:

```yaml
database:
  host: "iwsecret:1:4b1f…" # comments stay visible
  port: "iwsecret:1:90ac…"
```

Keys, nesting, order and **comments are visible to everyone who can read the repository**. Do not put a secret in a comment or a key.

Every other file is kept whole: what is committed is a two-line pointer. A YAML or JSON file is kept whole too when it uses something structured mode does not hold exactly: anchors and aliases, tags, several documents, merge keys (`<<`), a flow collection over more than one line, or anything that does not parse. To keep a YAML or JSON file whole on purpose, add `iwsecret=whole` to its line in `.gitattributes`.

A secret file is at most 1 MiB, and a structured file at most 10,000 values (more is kept whole).

## Diffs and merges

On the forge, a whole secret file's change says **Secret file changed**. A structured file's diff shows which keys changed, with their values masked. A reader can reveal either.

In a reader's checkout, `git diff` shows the contents (the `iwsecret` diff driver).

Merges work on the branch's page and locally:

- Keys changed on different sides of a structured file merge without anyone reading a value.
- Anything else is merged from the contents by the forge, which stores the result. The person merging does not need to be a reader, because they never see it.
- When the contents really conflict, the branch's page says **A secret file conflicts; someone who can read it has to resolve it locally**, with its path. A reader merges locally, resolves the conflict in the file, and pushes.

## Purging a version

An administrator can purge a version of a secret file from its history (**Purge this version**). The forge forgets what that version named, for good: checking it out leaves the pointer, and it shows **Purged** to everyone, readers included. The commits themselves stay.

Purging a structured version purges every value it names, including values it shares with other versions of the file.

![A secret file's history on the forge with one version marked Purged and the Purge this version action on another](https://agent-assets.infrawrench.com/docs-screenshots/ombud/security-and-automation/secret-files/secret-file-history-purged.png)

## When someone stops being a reader

Removing a reader takes effect on their next request, and their agents' next request. What their checkout already has stays there, and so does anything they copied. **Rotate the secret**: change the password, key or token itself, and commit the new value.

## Agents

An agent that works on a branch is told which files are secret, through [the forge's MCP server](../collaboration/agents-and-mcp) (`get_branch`, `start_work`) and in a T3 Code thread's first message. It can read and edit them in its checkout when the person it works for is a reader.

An agent session started from the app reads secret files only while the person who started it is a reader, checked on every request.

An agent must never put a secret file's value into anything it writes to the forge. In case one slips, the forge replaces the values of a branch's secret files with `***` in trace entries and findings before they are stored, and says it did. An agent session's push that copies a value into a file that is not secret is refused.

The forge's own review agents read only the pointers and skeletons, and are told which files are secret.

## CI and Terraform runs

A job's checkout holds the pointers, as a non-reader's does, unless the job names the files it needs and the repository lends them to CI:

```yaml
jobs:
  deploy:
    using: env:bash-node@24
    secret-files: [config/prod.yaml, deploy/id_ed25519]
    run: ./deploy.sh
```

`secret-files:` takes up to 32 paths from the repository's root, written out in full: no globs and no `${{ }}`. Before the job's first step each file is written into its checkout at its path, as a reader's checkout has it, readable by the job alone. A job that names no secret file gets none, so the rest of a pipeline is unaffected.

The pipeline decides nothing, because anyone who can push can edit it. Two things do:

- **The repository lends secret files to CI.** An administrator adds branch patterns under **Settings > Secret files > Lend secret files to CI** (`main`, `release/*`, `deploy/**`; `*` stops at `/` and `**` does not). With no pattern it is off, and a job that names a secret file on a branch no pattern covers fails before it starts, naming the file and the setting. Nothing is read.
- **The run is trusted.** A branch proposed from a fork never gets secret files, whatever the patterns say: its jobs that name one fail before they start.

![The Lend secret files to CI section of a repository's Settings > Secret files, with the main and release/* patterns listed and the Add pattern field](https://agent-assets.infrawrench.com/docs-screenshots/ombud/security-and-automation/secret-files/repo-settings-secret-files-ci-lend.png)

Every value of a lent file is masked with `***` wherever the job's text goes: its log, its output, its errors, its `$IWCI_OUTPUT` and its text downloads. A file is never part of what a job commits back, its artifacts or a cache, and a job that names one is never task-cached. Each run that is lent files is recorded in the repository's record of reveals and in the organisation's audit log, by path and commit.

A **Terraform run** gets the `*.tfvars` (and `*.tfvars.json`) directly in its workspace's root that are secret files, under the same rules: the pipeline the forge generates names them, never anyone who can push. Terraform prints a variable's value in a plan unless the variable is `sensitive`; the values are masked in the run's log either way.

Removing a pattern takes effect from the next run. A run already sent has its files: rotate the secret.

## What is checked on push

A push is refused when:

- A file at a secret path is in plaintext: install the filter (`infrawrench git secret install`) and commit it again.
- A pointer or token names contents this repository does not have: push with the filter installed, so the contents are uploaded first. This is also what happens to a pointer copied from another repository or a purged version.

A pointer at a path that is not marked secret is allowed: what protects a file is its content.
