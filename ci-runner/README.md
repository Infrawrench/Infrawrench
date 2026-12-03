# ci-runner

A CI runner that runs every job in a WebAssembly isolate. On each commit it
clones the repository once, installs its dependencies once, freezes the
result in memory, and then starts each job in its own [Wasmer] instance over
a copy-on-write view of that snapshot. A job starts in the time it takes to
instantiate a module that is already compiled: there is no container to
pull, no clone per job and no `pnpm install` per job.

The app reaches it through the proxy (`app/packages/ci-proxy`): the GitHub
App's push and pull request webhooks become runs (`server-core/src/ci/`),
shown on the **CI** tab of the web and desktop apps. It is a standalone Rust
workspace, outside the pnpm workspace and `turbo.json`, with its own CI
(`.github/workflows/ci-runner.yml`).

[Wasmer]: https://wasmer.io

## How a run works

1. **Plan.** Read every `.infrawrench/ci/*.yml` at the commit, parse and
   validate it (`iwci-spec`), expand matrices, substitute `${{ }}`
   expressions, and drop pipelines whose `on:` does not match. A job whose
   matrix or fields read another job's outputs stays a template until that
   job finishes.
2. **Clone** (`iwci-git`). Fetch just the commit, shallow, into a persistent
   bare repository per remote, then write its tree straight from the object
   database into an in-memory file system. A commit already in the cache
   costs no network at all.
3. **Install** (`iwci-deps`). Read the lockfiles from the snapshot and fetch
   exactly what they pin, verified against the lockfile's hashes and cached
   by content: pnpm (laid out like pnpm's isolated `node_modules`), npm
   (the tree `npm ci` makes from `package-lock.json`), Bun
   (its hoisted or isolated `node_modules`, whichever Bun would use), Go
   modules (a `GOMODCACHE`), Cargo crates (a `vendor/` directory), Python
   wheels (the interpreter's user site) and Composer packages (`vendor/`
   and its autoloader). No package manager runs and no install script
   executes (unless [`install-scripts: true`](#install-scripts) runs them
   in a Linux machine afterwards); Rollup and esbuild are installed as their WebAssembly builds
   (see [Tools and environments](#tools-and-environments)). Both its
   results are cached: see [Caching](#caching).
4. **Resolve tools** (`iwci-store`). Each `using:` resolves to a manifest
   and content-addressed blobs in R2, verified by sha256.
5. **Run** (`iwci-runtime`). Jobs run in parallel as soon as their `needs`
   finish and their `paths:` and `if:` allow it, each in a fresh Wasmer instance with no host file system and
   a private loopback plus the public internet for a network (see [Networking](#networking)), under a timeout and a memory limit. Compiled modules are cached
   on disk, so a tool is compiled once per runner, not once per job. When
   more jobs are ready than may run, the one with the longest chain of
   work still ahead of it starts first (see [Job order](#job-order)).
6. **Changes.** What a job wrote is read back from its overlay layer.
   Only what git would see counts: a new file the repository's
   `.gitignore` ignores is not a change.
   `changes: fail` fails the job if it changed anything; `changes: commit`
   turns the changes into a commit on top of the run's commit (written to
   the git cache; pushing it is left to the integration).

Workspaces are deduplicated and built on first use: jobs whose clone and
dependency settings are the same share one snapshot, so a 10-entry matrix
installs once, and a workspace only skipped jobs would use is never built.

## The pipeline file

```yaml
name: Tests

on:
  push:
    branches: [main]
  pull-request: {}

workspace:
  clone:
    depth: 1
    into: /app
  deps:
    - pnpm

jobs:
  typescript:
    name: TypeScript (${{ matrix }})
    matrix: [web, mobile]
    using: builtin:typescript@7.1
    cwd: /app/app/packages/${{ matrix }}
    args: [--noEmit]

  format:
    using: builtin:oxfmt@0.69
    args: [--write, .]
    deps: false
    changes:
      commit: "style: format"

  lint:
    using: env:bash-node@24
    run: pnpm run lint
    needs: [typescript]
```

`examples/tests.yml` is a longer one, and `schema/ci.schema.json` is the
JSON Schema for editors (`# yaml-language-server: $schema=...`).

### Top level

| Key               | Meaning                                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | Required.                                                                                                                                                                                                              |
| `on`              | `push` and/or `pull-request`, each with optional `branches` and `paths` globs, `schedule` and `manual` (below). Omitted: every push.                                                                                   |
| `workspace`       | `clone` and `deps` shared by every job unless it overrides them, and `services` every job starts with.                                                                                                                 |
| `scratch`         | The most the run's shared `/tmp/workflow` may hold, such as `2GiB`. Default `1GiB`, between `16MiB` and `16GiB`.                                                                                                       |
| `concurrency`     | A group name, or `{ group, cancel-in-progress }`: at most one run of the repository per group is in progress. See [Concurrency](#concurrency).                                                                         |
| `install-scripts` | `true` runs the install scripts the project's package manager would run (`postinstall`, native builds) after the runner's own install of `deps:`, in a Linux virtual machine. See [Install scripts](#install-scripts). |
| `jobs`            | Map of job key (lowercase, digits, `-`, `_`) to job.                                                                                                                                                                   |

`on.schedule` is a list of up to 16 `- cron: "0 3 * * *"` entries, always
in UTC: five fields (minute, hour, day of month, month, day of week) taking
`*`, numbers, ranges, steps and lists, month and weekday names, Sunday as 0
or 7, and `@hourly`, `@daily`, `@weekly`, `@monthly` and `@yearly`. When both
day fields are restricted, a day matching either runs, as in classic cron. A
scheduled run checks out the default branch's head, its event is
`schedule`, and it reads and writes the same caches as a push to that
branch. Runners do not keep time: something outside them has to fire the
schedule, which in this repository is the app for repositories connected
through its GitHub App, and the proxy Worker for repositories registered
with it directly (see [Scheduled runs](#scheduled-runs)).

`on.manual` lets someone start the pipeline by hand, on a branch of the
repository they choose, from the CI tab or the API: `manual:` with nothing
after it (or `{}`, or `true`) turns it on, and `inputs` are what they fill
in. A manual run's event is `manual`; it runs that one pipeline file as the
branch's head has it, with no branch or path filter, and reads and writes
the same caches as a push to that branch. See [Manual runs](#manual-runs).

`workspace.clone`: `depth` (`1` by default, more commits, or `full`), `into`
(default `/app`), `submodules` (default `false`).

`workspace.deps`: a list of `pnpm`, `npm`, `bun`, `go`, `cargo`, `pip`,
`composer` or `bundler`, or `- go: { dir: tools }` to read a lockfile below the root.
pnpm and npm fetch from the registries the project's `.npmrc` names
(`registry`, `@scope:registry`; a value with `${...}` in it is ignored,
since nothing expands it before the jobs, and a registry that needs a
token is not reachable), and from the public registry otherwise. pnpm also takes
`only: [app/packages/web]` to install just those importers' closure, pip
`file: requirements/ci.txt` to read another lock than `pylock.toml` or
`requirements.txt`, and bundler `ruby: "3.4"` to name the Ruby gems are
installed for and `without-extensions: [redcarpet]` for gems whose C
extension the jobs never load. pnpm and bun take `native: true` to install
the runner's own Linux builds of packages as well (see
[Native binaries from npm](#native-binaries-from-npm)). [Bun](#bun), [Python](#python), [PHP](#php) and
[Ruby gems](#ruby-gems) say what the Bun, pip, Composer and Bundler
installers read and check, and [npm](#npm) the npm one.

### Filters

`branches` and `paths` (under `on.push`, `on.pull-request`, and on a job)
are globs: `*` stops at `/`, `**` crosses it. A pattern starting with `!`
excludes. Patterns are read in order and the last one that matches
decides, so a later pattern can include again; a list that starts with an
exclusion begins from everything. A run or job goes ahead when any changed
path gets through.

```yaml
on:
  push:
    branches: ["**", "!dependabot/**"] # every branch but Dependabot's
    paths: [app/**, "!app/docs/**", app/docs/openapi.json]
jobs:
  test:
    paths: ["!**/*.md"] # anything but Markdown
```

Quote exclusions: YAML reads an unquoted leading `!` as a tag, and the
parser then reports an empty pattern. When the changed paths are not known
(a first push or a force push without `--base`), path filters let
everything through.

### Jobs

| Key            | Meaning                                                                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `using`        | Required, unless the job has `cloud:` or a `platform:` other than `wasm`. `builtin:<name>@<version>`, `repo:<name>@<version>` or `env:<name>@<version>`. See below.                                                 |
| `platform`     | Where the job runs: `wasm` (the default, an isolate on the runner), `linux` (a virtual machine the runner starts for it), or `{ os, image }`. See [Platforms](#platforms).                                          |
| `shell`        | A `platform: linux` job's script interpreter: `bash` (default), `sh` or `pwsh`.                                                                                                                                     |
| `cloud`        | Run the job on one of the organisation's connected cloud accounts instead of the runner: `<provider>/<kind>` or a map. See [Cloud jobs](#cloud-jobs).                                                               |
| `args`         | For a tool: a list, or one line split like a shell splits words (quotes group, nothing expands).                                                                                                                    |
| `run`          | For an environment: a bash script, run with `set -euo pipefail`.                                                                                                                                                    |
| `name`         | Display name. Defaults to the key plus the matrix values.                                                                                                                                                           |
| `matrix`       | `[a, b]` (read as `${{ matrix }}`) or named axes `{ os: [a, b], mode: [x] }` (read as `${{ matrix.os }}`), with an optional `exclude:` list of combinations. Up to 64 entries.                                      |
| `cwd`          | Working directory in the isolate. Defaults to the clone. Plain WASI tools see it only as `$PWD` (see [Known limitations](#known-limitations)).                                                                      |
| `env`          | Extra environment variables. `IWCI_*` is reserved for the runner.                                                                                                                                                   |
| `clone`        | Override `workspace.clone`, or `false` for an empty file system.                                                                                                                                                    |
| `deps`         | Override `workspace.deps`, or `false` to install nothing.                                                                                                                                                           |
| `changes`      | `ignore` (default), `fail`, or `{ commit: "<message>" }`. A new file the repository's `.gitignore` ignores is never a change.                                                                                       |
| `needs`        | Jobs that must finish first. Naming a matrix job waits for all of its entries; `^<job>` in a `packages:` job waits for that job in the packages this one depends on.                                                |
| `if`           | When the job runs, given how its `needs` went. See below.                                                                                                                                                           |
| `outputs`      | Names the job writes to `$IWCI_OUTPUT` for later jobs to read. Not allowed on a matrix job.                                                                                                                         |
| `paths`        | Skip the job unless the commit touches a path these globs let through (see [Filters](#filters)). A skipped job does not block its dependents.                                                                       |
| `timeout`      | `90s`, `10m`, `3h`. Default `10m`, at most `6h`. Stopped sooner when it prints nothing and uses no CPU for 5 minutes (see [Limits](#limits)).                                                                       |
| `memory`       | `512MiB`, `4GiB`. Default `2GiB`, between `16MiB` and `16GiB`. A virtual machine's is its whole memory, at least `256MiB`.                                                                                          |
| `cpus`         | Whole vCPUs the job holds and is told it has, from `1` to `64`, instead of its share of one, with which it is told 1. See [Limits](#limits).                                                                        |
| `cache`        | Files kept between runs: `{ key, restore-keys, paths }`, or a list of up to 16. See [Job caches](#job-caches).                                                                                                      |
| `env-cache`    | `false` turns off the caches the job's environment or machine image keeps on its own (Go's build cache, nvm's versions), or `{ go-build: false }` the ones it names. See [Environment caches](#environment-caches). |
| `tools`        | For an environment: up to 16 `builtin:` or `repo:` tools its script runs by name. See [Tools in a script](#tools-in-a-script).                                                                                      |
| `network`      | `false` to keep the job off the internet (default on). See [Networking](#networking).                                                                                                                               |
| `artifacts`    | Files handed on to the jobs that need this one. See [Artifacts](#artifacts).                                                                                                                                        |
| `downloads`    | Files kept for people to download from the run: a list of paths, or `{ paths, retention, when }`. See [Downloads](#downloads).                                                                                      |
| `packages`     | One job per workspace package, ordered by their dependencies. See [Workspace packages](#workspace-packages).                                                                                                        |
| `task-cache`   | Skip the job when nothing it reads has changed since a run that passed. See [The task cache](#the-task-cache).                                                                                                      |
| `services`     | Programs started in the job's isolate before it and stopped after it, such as a database, over `workspace.services`; `false` for none. See [Background services](#background-services).                             |
| `connections`  | Infrawrench connections whose credentials are lent to the job (a kubeconfig, an SSH host entry), by name or `{ name, namespace }`. See [Connections, SSH keys and resources](#connections-ssh-keys-and-resources).  |
| `ssh-keys`     | Infrawrench SSH keys written into the job's `~/.ssh`, by name. See [Connections, SSH keys and resources](#connections-ssh-keys-and-resources).                                                                      |
| `env-from`     | Resource grants whose every exported key becomes an environment variable, by their CI name. The job's own `env:` wins.                                                                                              |
| `github-token` | A GitHub token for the run's own repository with the permissions named (`{ contents: write, pull-requests: write }`), for gh, the API and `git push`. See [GitHub token](#github-token).                            |
| `env-file`     | A `.infraenv` file whose variables the job gets, resolved by the app at the run's commit: a path or `{ path, environment, vars }`. See [Environment files](#environment-files).                                     |
| `secret-files` | Secret files of the repository (`filter=iwsecret`) the job gets in its clone in place of their pointers, decrypted by the app at the run's commit: up to 32 literal paths. See [Secret files](#secret-files).       |

Expressions in `name`, `cwd`, `args`, `run` and `env`, and in a service's
`args`, `run`, `env` and `ready` `log` and `command`: `${{ matrix }}`,
`${{ matrix.<axis> }}`, `${{ needs.<job>.outputs.<name> }}`,
`${{ needs.<job>.result }}`, `${{ commit.sha }}`, `${{ commit.short-sha }}`,
`${{ commit.branch }}`, `${{ repo.id }}`, `${{ event }}`,
`${{ pipeline.name }}` (the file's `name:`), `${{ pull-request.number }}`
(empty unless the event is `pull-request`), `${{ vars.<name> }}`,
`${{ inputs.<name> }}` (an `on.manual` input; never in a script, see
[Manual runs](#manual-runs)), and, in `env:` values only, `${{ secrets.<name> }}` (see
[Secrets and variables](#secrets-and-variables)) and
`${{ resources.<name>.<output> }}` (see
[Connections, SSH keys and resources](#connections-ssh-keys-and-resources)). Each is one name;
operators belong in `if:`. Every name is checked when the file is parsed:
reading a job that is not in `needs:`, or an output that job does not
declare, is an error at push time rather than an empty string at run time.

### Manual runs

```yaml
name: Purge the CDN cache
on:
  manual:
    inputs:
      urls:
        description: URLs to purge, one per line. Empty purges everything.
      zone:
        type: choice
        options: [www, docs, app]
        default: www
      dry-run: { type: boolean }
concurrency: purge-${{ inputs.zone }}
jobs:
  purge:
    name: Purge ${{ inputs.zone }}
    using: env:bash-node@24
    if: "!inputs.dry-run"
    env:
      URLS: ${{ inputs.urls }}
      ZONE: ${{ inputs.zone }}
    run: node scripts/purge.mjs --zone "$ZONE" --urls "$URLS"
```

| Key           | Meaning                                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`        | `string` (the default), `boolean`, `choice` or `number`.                                                                                       |
| `description` | Shown beside the field, up to 1024 characters.                                                                                                 |
| `required`    | A run cannot start without a value (an empty one counts as none). An input with a `default` always has one.                                    |
| `default`     | What the input reads when a run gives none, and on every other event (a push of the same pipeline). Without one: `false` for a boolean, empty. |
| `options`     | A `choice` input's values, up to 64.                                                                                                           |

Up to 32 inputs, named with letters, digits, `_` and `-` (starting with a
letter or `_`). A value is checked against its input before anything reads
it: a boolean is `true` or `false`, a number is a finite decimal number (as
written, trimmed), a choice is one of its options, and any value is at most
16 KiB without a NUL byte. A name the pipeline does not declare, a value of
the wrong type and a required input left out each fail the pipeline under
`inputs.<name>`, before a job starts.

**Inputs are data, never code.** Whoever starts a run types them, so a
value never becomes part of a script: `${{ inputs.<name> }}` is refused in
`run:`, a service's `run:` and its `ready.command`, and in a one-line
`args:`, which is split into words after substitution. Put an input in a
variable with `env:` and quote the variable in the script (`"$URLS"`), or
make it one element of a list `args:`. Everywhere else an expression works
(`env:` values, `name`, `cwd`, paths, `cloud:` fields, a list `args:`
element, `if:`, `concurrency:`) it is substituted as text, once: a value
holding `$(...)`, quotes, newlines or `${{ secrets.X }}` is those
characters in a variable, never run, split or read as another expression.
Inputs are not secret: they are in the plan, the job's environment and the
app's audit log.

Who may start one, and with what, is the caller's to decide: the app lets
members with `ci:approve` start a manual run of a pipeline on a branch of
the repository itself (never a fork's), trusted like a push to that branch,
so it gets the repository's secrets and only what is lent to that branch.
It holds its `concurrency:` groups like any other run.

### Concurrency

```yaml
concurrency: deploy-${{ commit.branch }}
# or
concurrency:
  group: ${{ pipeline.name }}-${{ commit.branch }}
  cancel-in-progress: true
```

A pipeline in a group runs only when no other run of the same repository
holds that group. The runner evaluates the group (it parses the file; see
`POST /v1/concurrency`) and stops a run when asked (`POST
/v1/runs/{id}/cancel`); it sees one run at a time, so whoever dispatches a
repository's runs enforces the groups. In this repository that is the app
(`app/packages/server-core/src/ci/`):

- Per repository, at most one run per group is admitted. Group names
  compare case-insensitively.
- With `cancel-in-progress: true`, a newer run cancels the older run in its
  group: only that run's pipelines in the group are stopped (`POST
/v1/runs/{id}/cancel` with `{ "pipelines": [...] }`; its other pipelines
  carry on) and end `cancelled`. Without it the newer run waits
  (`pending`), and an older run already waiting in the group is cancelled:
  only the newest waiting run is kept.
- An older run never displaces or waits behind a newer one: one that
  reaches its group after a newer run of it is cancelled as superseded.
- A run is every pipeline a commit's event triggers, so a run waits as a
  whole for the groups of all of them, and holds them all.
- A pull request from a fork has its groups scoped to that pull request,
  since its pipeline files are the fork's.
- The group is substituted when the file is parsed, so it can use the names
  known before a run starts (`commit.*`, `repo.id`, `event`,
  `pipeline.name`, `pull-request.number`, `vars.*`), not `matrix`, `needs`,
  `package` or secrets. It is at most 256 characters once substituted, and
  not empty. `cancel-in-progress` is `true` or `false`, not an expression.
- Jobs have no `concurrency:` of their own: a job-level group would need the
  runner to hold a job back on a lock only the dispatcher sees.
- The app's scheduled runs hold their groups beside its pushes and pull
  requests. A repository registered with the proxy instead has its
  scheduled pipelines' groups counted only among the proxy's other scheduled
  runs (see [Scheduled runs](#scheduled-runs)): the proxy's runs and the
  app's never wait for each other.

A cancelled job is stopped the way its timeout would stop it (its processes
interrupted, then killed, its services stopped) and reports
`"status": "cancelled"`; jobs that had not started report `cancelled`
without running, and so do the jobs that need them, `if: always()` or
not. A pipeline cancelled before it started is reported as
`{ "outcome": "cancelled", "file", "name" }`. A cancelled job saves no
`cache:` or `task-cache:` entry, and is billed for the time it ran.

### Secrets and variables

Variables and secrets are set per organisation or per repository through
the proxy (`app/packages/ci-proxy`, "Secrets and variables"), the
repository's overriding the organisation's of the same name, and arrive
with each run.

- `${{ vars.<name> }}` works anywhere an expression does and is filled in
  when the file is parsed. A variable that is not set reads as empty.
  Variables are not secret.
- `${{ secrets.<name> }}` only works in an `env:` value, a job's or a
  service's (`TOKEN: ${{ secrets.NPM_TOKEN }}`, or inside text, `AUTH: "Bearer
${{ secrets.API_KEY }}"`). The parser keeps it as a name, so a secret is
  never part of a plan or a report; it is read when the job starts. One the
  run does not have is empty, and the job's report says so.
- Every secret's value is replaced with `***` in the live log, the job's
  captured output, its error messages and its outputs (`$IWCI_OUTPUT`),
  including each line of a multi-line secret. Values shorter than three
  characters are not masked.
- A pull request gets variables but no secrets, unless whoever starts the
  run says it comes from the repository itself rather than a fork
  (`"trusted": true` on the proxy).
- `iwci run` reads secrets from `IWCI_SECRET_<NAME>` environment variables
  and variables from `--var NAME=value`.

### Connections, SSH keys and resources

A job can be lent what Infrawrench already holds: a connection's
credentials, an SSH key, an infrastructure resource's outputs. Nothing is
lent unless someone allowed it for the repository (and, optionally, the
branch): an admin turns a connection on for CI, an SSH key's owner turns
the key on, and an admin grants a resource and the outputs jobs may read,
under a CI name. A pull request from a fork is lent nothing.

```yaml
jobs:
  deploy:
    using: env:bash-node@24
    connections: [Production cluster, { name: staging, namespace: web }]
    ssh-keys: [deploy]
    env-from: [r2-assets] # every key the resource exports, as variables
    env:
      DATABASE_URL: ${{ resources.prod-db.connectionString }}
    tools: [builtin:kubectl@1.37, builtin:ssh@10.6] # see kubectl and OpenSSH, below
    run: |
      kubectl rollout restart deploy/web
      ssh web-1 sudo systemctl restart worker # a Host entry the connection wrote
      node scripts/migrate.mjs # reads $DATABASE_URL
```

| Key           | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connections` | Up to 16 connection names (as the app shows them), or `{ name, namespace }`. A Kubernetes connection writes a kubeconfig and sets `KUBECONFIG` (and `KUBE_CONFIG_PATH`, which Terraform's providers read); an SSH host connection adds a `Host` entry named after it to `~/.ssh/config`, with its key (`~/.ssh/iw_<name>`), its pinned host key as a `known_hosts` file of its own (`~/.ssh/iw_<name>.known_hosts`) and its jump host as `ProxyJump`; Vercel, Cloudflare and Neon set the token their CLIs read (`VERCEL_TOKEN` and, for Terraform, `VERCEL_API_TOKEN`; `CLOUDFLARE_API_TOKEN` with `CLOUDFLARE_ACCOUNT_ID`; `NEON_API_KEY`); AWS, Google Cloud and Azure connections set what their CLIs and SDKs read (see [Cloud CLIs](#cloud-clis)); PostgreSQL, MySQL, Redis and MongoDB set `DATABASE_URL` (`REDIS_URL`, `MONGODB_URI`) and what their clients read. A name may also be a resource the app grants as its peer, such as a GKE cluster lent as a Kubernetes connection or a managed database as PostgreSQL, which is lent exactly as that connection would be. |
| `ssh-keys`    | Up to 16 SSH key names: each private key is written to `~/.ssh` (mode `0600`) and named as an `IdentityFile`. Only a key whose private half Infrawrench holds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `env-from`    | Up to 16 resource grants by CI name (`[A-Za-z0-9][A-Za-z0-9_-]*`): every key the resource exports (an R2 bucket's endpoint and keys, a tunnel's token) becomes a variable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

`${{ resources.<name>.<output> }}` reads one output of a granted resource,
such as a database's `connectionString` or a secret manager entry's
`value`. Like `${{ secrets.<name> }}` it only works in `env:` values, a
job's or a service's, and the parser keeps it as a name, so a value is never
in a plan or a report.

- **Literal names.** Connection, key and grant names cannot use `${{ }}`:
  the app reads them from the file before the run starts (`POST
/v1/concurrency`, each pipeline's `jobs`) and resolves exactly those.
- **Fails, never empty.** A name the app did not lend fails the job before
  it starts, with the app's reason ("staging is not lent to CI for
  acme/web on feature/x"), and so does an output it did not grant. A job of
  an untrusted run (a pull request from a fork) that names anything fails
  the same way: "connections, SSH keys, resources, GitHub tokens,
  environment files and secret files are never lent to an untrusted run".
- **Only the job that names it.** Files are written into that job's own file
  system (mode `0600` unless the app says otherwise; a directory made for
  them, such as `~/.ssh`, is `0700`), never into the clone, the shared
  `/tmp/workflow` or another job. They are never its changes, artifacts,
  downloads or cache entries, whatever paths those name. Variables come
  under the job's own `env:`, which wins.
- **Masked.** Every value is masked like a secret in the live log, the
  job's output, its error messages and outputs, and its text downloads,
  each line of a multi-line one (a private key) too. The app marks which
  parts of a file are secret, so a kubeconfig's token is masked and its
  `apiVersion: v1` is not.
- **Short-lived where the provider allows.** The app mints what it can for
  the run (a Kubernetes bearer token instead of a kubeconfig that runs
  `aws eks get-token`), and reads every value fresh per run.
- **The network does not change.** A job still reaches public addresses
  only (see [Networking](#networking)): a cluster API or host on a private
  address is reached through a public jump host, which the generated SSH
  config names as `ProxyJump`.
- `iwci run` reads what to lend from the JSON file `IWCI_LENT_FILE` names
  (the request's `lent`, below), and `--untrusted` runs as a fork's pull
  request would.
- A job that is lent anything cannot be task-cached.

### GitHub token

A job that writes back to GitHub (pushes a tag or a branch, opens a pull
request or an issue, publishes a release) asks for a token for the run's
own repository, with the permissions it needs:

```yaml
jobs:
  release:
    using: env:bash@5
    tools: [builtin:gh@2.104]
    github-token: { contents: write, pull-requests: write }
    run: |
      git tag "v$VERSION" && git push https://github.com/acme/web.git "v$VERSION"
      gh pr create --head release --base main --title "Release $VERSION" --body ""
```

| Permission                                                                                                                | Level             |
| ------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `actions`, `checks`, `contents`, `deployments`, `discussions`, `issues`, `packages`, `pages`, `pull-requests`, `statuses` | `read` or `write` |

The names are GitHub Actions' (`pull-requests`). Anything else
(`administration`, `secrets`, `workflows`, an organization's permissions)
is an error when the file is parsed.

- **Minted for the run, by the app.** When it sends the run, the app
  mints a GitHub App installation access token from the installation the
  run came through, for this repository only and with exactly these
  permissions (`metadata: read` comes with every token). Jobs asking for
  the same permissions share one; nothing else in the run sees it.
- **What the job gets.** `GH_TOKEN` and `GITHUB_TOKEN` (gh and most API
  clients read one of them), `GH_REPO` (`acme/web`, so gh needs no
  checkout), and Git's global configuration
  (`GIT_CONFIG_GLOBAL=/root/.gitconfig`) with the token as an
  `Authorization` header for `https://github.com/acme/web` and
  `https://github.com/acme/web.git`, so `git push`, `git fetch` and
  `git ls-remote` to the repository work with no credential helper. That
  file is the job's global configuration, so `git config --global` works
  too. `GIT_TERMINAL_PROMPT=0` makes a refused token fail Git rather than
  leave it waiting for a password. Every one of them is masked like a secret, and the Base64 header
  as well as the token.
- **An hour.** GitHub's installation tokens last an hour from when the run
  is sent, and cannot be extended. A job that starts after its token has
  expired fails before it starts, saying so; one whose timeout ends later
  (jobs may run for up to 6 hours) runs, and its report says when the
  token expires. Put the steps that need it early, or in a job of its own.
- **Only what the installation has.** A permission the Infrawrench GitHub
  App's installation was not granted fails the job before it starts,
  naming the permission; an owner of the account grants it in the
  installation's settings on GitHub. Branch protection and rulesets apply
  to the token as to the App.
- **Never for a fork.** A pull request from a fork is never sent one, and a
  job of it that asks fails as with any other lent name. A scheduled run
  gets one, as the default branch it runs.
- **Off unless asked.** A job without `github-token:` has no token, and
  the token the runner clones with is never handed to a job.
- A job with `github-token:` cannot be task-cached, and is not shared with
  another runner in a [split run](#split-runs).
- `iwci run` reads it from `IWCI_LENT_FILE` like the rest of `lent` (the
  request's `github-token`, below).

### Environment files

A job can take its variables from a `.infraenv` file in the repository,
the committed map of a project's environment that `infrawrench env pull`
turns into a `.env` (literals, `resource(...)` references to resource
outputs and `secret(...)` references, with `[env.<name>]` sections and
`[vars]` substitutions):

```yaml
jobs:
  test:
    using: env:bash-node@24
    env-file: .infraenv
    run: pnpm test
  e2e:
    using: env:bash-node@24
    env-file: { path: apps/web/.infraenv, environment: staging, vars: { stage: ci } }
    env:
      LOG_LEVEL: debug # the job's own `env:` wins over the file
    run: pnpm e2e
```

| Key           | Meaning                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `path`        | Relative to the repository's root, without `.` or `..`, up to 256 characters. The string form is this. |
| `environment` | The file's `[env.<name>]` section laid over its `[env]`, and its `[vars.<name>]` over `[vars]`.        |
| `vars`        | Up to 16 substitutions for `${name}` in the file's references, laid over the file's own, literal text. |

The file is anyone's who can push a branch, so it decides nothing about
what a job may have: the app does, at dispatch, with the opt-ins every
other lend uses.

- **Read at the run's commit, by the app.** When it sends the run, the app
  reads the file through the GitHub App installation at the commit the run
  checks out, and resolves the job's environment of it. The runner only
  lists the job's `env-file:` as written (`POST /v1/concurrency`, each
  job's `env-file`); the file's text is never in a request, a plan or a
  report.
- **Literals** become variables as written.
- **`resource(...)`**, by id or by name (after substitution), is read only
  when an admin granted that resource to CI for this repository and branch
  and ticked that output, as for `${{ resources.<name>.<output> }}` (see
  [Connections, SSH keys and resources](#connections-ssh-keys-and-resources)).
  The file names the resource, not the grant, so any grant of it that
  covers the run will do. Anything else fails the job before it starts,
  naming the variable and what to grant ("`DATABASE_URL` in .infraenv
  reads connectionString of storefront / dev (neon/neon-branch), which is
  not granted to CI; grant storefront / dev to CI with the output
  connectionString for acme/web"); it never runs with an empty value.
- **`secret("<NAME>")` reads the repository's CI secrets** (see
  [Secrets and variables](#secrets-and-variables), the same store as
  `${{ secrets.<NAME> }}`), not the organisation's secrets the app and
  `infrawrench env pull` resolve it from: those are not CI's. The app sends
  only the name; the runner fills it in from the run's secrets when the job
  starts. A secret the run does not have fails the job, unlike
  `${{ secrets.<NAME> }}`, which reads as empty.
- **Under the job's own `env:`.** The file's variables come after a
  connection's, a key's, a GitHub token's and `env-from:`'s, and the job's
  own `env:` wins. Services do not get them.
- **Masked.** Resource values and CI secrets are masked like every lent
  value; literals are not.
- **Whole or not at all.** One variable that cannot be lent fails every job
  that uses the file, with that variable's reason. A file that does not
  parse, is not at the commit, lacks the `environment`, or pins another
  organisation (`org` under `[infrawrench]`) fails them the same way.
- **Never for a fork.** A pull request from a fork is sent nothing, and a
  job of it with `env-file:` fails as with any other lent name.
- Literal, like every lent name: `${{ }}` is not read in `env-file:`, since
  the app resolves it before the run starts.
- A job with `env-file:` cannot be task-cached, and is not shared with
  another runner in a [split run](#split-runs).
- `iwci run` reads it from `IWCI_LENT_FILE` like the rest of `lent` (the
  request's `env-files`, below), with `secret(...)` from `IWCI_SECRET_<NAME>`.

### Secret files

A repository on git.infrawrench.com can keep files encrypted
(`filter=iwsecret` in `.gitattributes`): what is committed is a pointer, or
a skeleton of a structured file with its values taken out, and only the
people the repository allows read the plaintext. A job names the ones it
needs, and gets their plaintext in its clone:

```yaml
jobs:
  deploy:
    using: env:bash-node@24
    secret-files: [config/prod.yaml, deploy/id_ed25519]
    run: ./deploy.sh
```

- **Up to 32 literal paths**, relative to the repository's root, each up to
  512 bytes: no globs (`*`, `?`, `[ ]`, `{ }`), no `${{ }}`, no `.` or
  `..` segments, no trailing `/` and nothing in `.git`. Each path once. The
  app reads exactly these before the run starts (`POST /v1/concurrency`,
  each job's `secret-files`).
- **The app decides, never the pipeline.** A pipeline is anyone's who can
  push, so naming a file asks for it and nothing more. At dispatch the app
  reads the files at the run's commit from the forge's store only when the
  repository's administrators turned on "Lend secret files to CI" for a
  branch pattern that covers the run, and records each reveal; otherwise
  the job fails before it starts, naming the file and the setting.
- **In the clone, in place of the pointer.** Before the job's first step
  the runner writes each file at its path in the job's own clone, mode
  `0600`, after anything restored from a cache, so the job reads the
  plaintext where the pointer was. Only the job that names it gets it;
  every other job of the run sees the pointer. A file the commit put
  behind a symbolic link, or a directory at its path, fails the job
  rather than be written there, and so does a job without a clone
  (`clone: false`).
- **Never a change, an artifact, a download or a cache entry**, whatever
  paths those name, even when the job rewrites the file: `changes: fail`
  does not see it and `changes: commit` never commits it.
- **Masked.** Each value is masked like a secret in the live log, the
  job's output, its error messages and outputs, and its text downloads:
  the whole file when it is secret as a whole, each line, and each
  `key: value` or `KEY=value` value with and without its quotes, of 8
  characters or more, which is the rule the forge masks agents' writes
  with. A structured file's short values (a port) and its keys stay
  readable.
- **Never for a fork.** A pull request from a fork is sent none, and a job
  of it with `secret-files:` fails as with any other lent name.
- A job with `secret-files:` cannot be task-cached, is not shared with
  another runner in a [split run](#split-runs), and cannot be a cloud job
  (its machine gets the commit as an archive, with the pointers).
- `iwci run` reads them from `IWCI_LENT_FILE` like the rest of `lent` (the
  request's `secret-files`, below).

### Cloud jobs

`cloud:` runs a job on one of the organisation's connected cloud accounts
that an admin opted in to CI, rather than on the runner: a fresh VM, a
one-off container, a managed build service with Docker, an existing host
over SSH, or a job on an existing cluster. The runner keeps the job in the
pipeline graph; the app, which holds the account's credentials, starts the
machine, runs the script there, and tears the machine down.

```yaml
jobs:
  image:
    cloud:
      provider: gcp # the plugin id of an opted-in connection
      kind: build # vm, container, build, host or cluster
      connection: Production # optional: which connection, when there are several
      machine: e2-highcpu-8 # optional: the provider's size name
      image: gcr.io/cloud-builders/docker # optional: container or OS image
      region: europe-west1 # optional
      gpu: a100:2 # optional: <type>[:<count>], where the provider has GPUs
    needs: [build]
    run: docker build -t europe-docker.pkg.dev/acme/web/app:${{ commit.sha }} . && docker push ...
    timeout: 30m
    outputs: [digest]
    artifacts: [out/sbom.json]
```

`cloud: gcp/build` is the short form. `provider`, `kind` and `connection`
are literal, so the app can match the job to an opted-in connection before
the run starts. A cluster the app grants as its peer is a connection here
too: `cloud: { provider: kubernetes, kind: cluster, connection: gke-prod }`
runs on the GKE cluster granted as `gke-prod`, through its cloud connection. `machine`, `image`, `region` and `gpu` may use
`${{ matrix }}`.

- **Like any job:** `run` (bash, with `set -euo pipefail`, on the
  machine), `env` (secrets and resources included), `needs`, `if`,
  `outputs` (`$IWCI_OUTPUT`), `artifacts` both ways (it gets the artifacts
  of the jobs it needs, and hands its own on), `matrix`, `paths`,
  `timeout`, `cwd`, `changes: fail`, `connections`, `ssh-keys` and
  `env-from`. It starts from the commit, in the directory `workspace.clone`
  says (`into`, `/app` by default).
- **The commit is a source archive**, not a clone: the files of the commit
  and nothing else. Unlike a runner job's clone it has no `.git`, so
  there is no history whatever `clone: { depth }` says; submodules are not
  fetched, and a file kept in Git LFS is its pointer. A job that needs any
  of those fetches it in its own script, with a token of its own. A
  workspace with `clone: false` starts in an empty `cwd`.
- **What the machine needs:** `bash`, `curl`, `tar`, `gzip` and `base64`.
  Where one is missing and the job is root on fresh compute, it is installed
  first with the image's package manager (apt, apk, dnf, yum, zypper or
  pacman). An image where that cannot be done (no shell tools and no package
  manager, or a user other than root) fails the job at once, naming what is
  missing, as long as it has `curl` or `wget` to say so with; an image with
  no shell at all can only time out.
- **`ssh` and `kubectl` come with what is lent.** A cloud job has no
  `tools:`, so a job that is lent an SSH key or an SSH host gets OpenSSH's
  client from the image's packages when the image has no `ssh`, and one
  that is lent a cluster gets `kubectl` (the version of
  `builtin:kubectl`, Kubernetes' own static build, checked against its
  published SHA-256) in a directory of the job's on its `PATH` when the
  image has no `kubectl`. Nothing is installed on a `host` job's machine,
  where only the download applies. A tool that could not be had is a line in
  the job's log, not a failure. A lent host's key is a plain `known_hosts`
  line, so any OpenSSH checks it.
- **Where lent files land.** `~/.ssh` and the kubeconfig are written to the
  home directory of the user the job runs as, with `HOME` and `KUBECONFIG`
  pointing there: `/root` for root, as on the runner. Where that is not the
  directory OpenSSH reads (a `host` job, a read-only home), the job's
  `ssh`, `scp` and `sftp` are started with the lent configuration, so `ssh
web-1` works as written. A job that is not root and cannot write the
  clone's directory runs in a directory of its own, with the clone under it
  (`$PWD` says where) and `/app` in its `env:` values rewritten to match.
  OpenSSH refuses to run for a user with no entry in `/etc/passwd`.
- **The network is the machine's.** A job reaches whatever its machine
  reaches, private addresses included, so a jump host is only needed where
  the machine's own network does not reach the host. A lent host is still
  written with its `ProxyJump` when its connection has one.
- **Not yet**, each an error naming the key: `using`, `args`, `deps`,
  `tools`, `cache`, `memory`, `cpus`, `network: false`, `services`, `packages`,
  `task-cache`, `env-cache`, `downloads`, `changes: commit`, and `clone`
  other than `{ depth }`. A workspace's `deps` and `services` are not a
  cloud job's.
- **What it takes of the runner:** nothing. It waits for its executor as
  `external`, with no slot and no memory, and is billed as external time,
  apart from the runner's CPU and memory (see [HTTP API](#http-api-iwci-serve)).
- **Timeout.** The executor holds the script to `timeout:` on the machine.
  The runner also ends a claimed job `timeout:` plus 10 minutes (for the
  machine to start) after its claim, one whose executor has said nothing for
  5 minutes as lost, and one nobody has claimed after its `timeout:` (at
  least 10 minutes).
- **Never for an untrusted run.** A pull request from a fork fails its cloud
  jobs at once: "Cloud jobs only run for trusted runs", and the app is never
  asked to run them.
- **The machine gets no cloud credentials** of the account it runs on, only
  the job's own `env:` and what it is lent.
- `iwci run` has no executor: a cloud job there is an error.

### Platforms

A job runs in a Wasmer isolate on the runner unless its `platform:` says
otherwise. `platform: linux` runs its `run:` script in a virtual machine
the runner starts for that job alone, close to GitHub's hosted Ubuntu
runner without its largest SDKs ([`images/README.md`](images/README.md)
lists what is in it). `platform: windows` is refused for now: the Windows
machine is written but turned off until it has run on a real host.

```yaml
jobs:
  test:
    platform: linux # Ubuntu 24.04 in a micro VM; or { os: linux, image: ubuntu-24.04 }
    run: |
      npm ci
      npm test
    artifacts: [dist]
```

- **Where.** Only a runner started with `--machines <dir>` (or
  `IWCI_MACHINES`) runs them: it needs KVM and the image
  `images/linux/build.sh` builds into that directory. Each machine holds
  the vCPUs its job asks for with `cpus:`, or `--machine-cpus` (default 2)
  without one, and is given more to run on when the runner has a
  delegated cgroup subtree (the one its sandboxes use): up to four times
  its `cpus:` and one per GiB of its `memory:` (a build or a test run
  starts a worker per CPU it sees, and each needs memory), in a cgroup of
  its own whose `cpu.weight` is what those `cpus:` hold. So a compile or a
  parallel test run spreads over the host's idle CPUs, and when every job
  wants more than there is, each gets its `cpus:` share, as if it had only
  those. `--machine-burst off` keeps every machine to its `cpus:`.
  `/v1/capacity` lists what a runner
  runs (`"platforms": ["wasm", "linux"]`), leaving out, with a line in its
  log, whatever the host lacks, and the proxy places a run whose pipelines
  need a machine on a runner that has it. A runner without one fails just
  those jobs, saying so.
- **The machine.** QEMU with KVM: on x86_64 the `microvm` machine type
  with the kernel booted directly, on aarch64 `virt`. The job's `memory:`
  is the machine's whole memory, and the runner reserves the emulator's
  own beside it (160 MiB). Scripts run as `runner` (uid 1001, home
  `/root`, passwordless `sudo`, in the `docker` group), as on GitHub's
  hosted runners, so a test that expects `chmod 000` to keep it out passes;
  the job's files, lent files and caches are its own. A command that needs
  root (`apt-get install`, `mount`) runs with `sudo`. An image from before
  the job user, or a runner that cannot stream the job's files, runs them
  as root. The agent inside
  (`crates/iwci-guest`) talks to the runner over a virtio-serial port
  (`crates/iwci-vm-proto`). A machine answers about 0.36 s after QEMU
  starts (measured on ci-1, from 4.2 s before): its memory is in 2 MiB
  huge pages where the host lends them (`vm.nr_overcommit_hugepages`,
  which the install sets), and in ordinary pages otherwise, which boot
  about 0.5 s slower at 2 GiB and more at larger sizes. `IWCI_BOOT_TIMES=1`
  prints when each step of a machine's start ended, the agent's included.
- **Files.** The machine starts from the same files an isolate would: the
  clone, the artifacts of the jobs it needs, lent files and restored
  caches. On an image that can (its `image.json` lists `files-virtiofs`,
  as every image built since this did), they are streamed in: the runner
  serves the job's files read only over virtio-fs, as the lower layer of
  the machine's root, and a file crosses only when it is read. From the
  moment the machine is up its agent reads the whole tree ahead of the job
  in the background (four low-priority threads, breadth first, at most a
  quarter of the machine's memory and files of at most 256 MiB), so most
  reads find the file in the machine already, and nothing is asked of the
  runner a second time: names, attributes, listings and pages stay in the
  machine's cache, and no file or directory is opened over the wire.
  Measured on ci-1 against the disk image, a job that reads most of a
  216 MB clone right after boot takes the same time, a second walk of it
  is faster, and no image has to be made for the commit. An older image
  gets the clone as a read-only erofs disk made once per commit, and the
  rest copied in. On an image whose `image.json` lists `memory-upper`, the
  job's own files (restored caches, the artifacts of the jobs it needs,
  lent files) are not streamed but written into the machine as it starts,
  up to half its `memory:`, and only the workspace is served: a cache is
  read whole, and over virtio-fs each of a package store's tens of
  thousands of files was round trips to the runner, so a pnpm install from
  a restored store took 27 s where downloading it took 14 s. Whether they
  fit is read from their sizes, and the files are gathered while the
  machine boots (a 1.4 GB store took 0.9 s, which used to come before
  QEMU started). What the job
  writes stays in memory, a tmpfs, where writing and copying up cost
  memory speed (the bun install cache, 63k files and 814 MB, copied in
  0.9 s, against 44 s onto an ext4 disk), and the kernel swaps what the
  job is not using to a scratch disk of its own when its files and
  processes outgrow its memory, rather than running out of room: the
  runner attaches a 40 GiB sparse file, which the agent formats as ext4,
  half of it a swap file and half Docker's storage (overlay2 needs a real
  file system). The tmpfs holds up to the memory and the swap together,
  so a machine's files may go 20 GiB past its `memory:`, as an isolate's
  may go 20 GiB to disk (`--spill-disk`); at 10 GiB of swap shadcn/ui's
  `pnpm test` in 8 GiB swapped all of it and was killed out of memory.
  The file is deleted with the machine, and only what the job wrote takes
  room on the runner's disk. The machine's kernel reclaims ahead of
  demand (`vm.watermark_scale_factor=500`, on its command line, so any
  image gets it): a job living on swap otherwise has each allocating
  thread reclaim for itself in a burst, which is where the kernel gives
  up and kills the largest process. shadcn/ui's `pnpm test` in 8 GiB,
  which keeps up to 16.1 GiB of swap in use, reclaimed that way 204 to
  497 times a run with it and 1,756 to 5,118 without. When a machine does
  run out of memory, its job's output ends with what the kernel said:
  the allocation that found none, the swap it had left and the process
  it killed. An image without `memory-upper` keeps the
  whole writable layer on the ext4 disk. Afterwards
  the job sends back what the scheduler reads:
  `$IWCI_OUTPUT`, `artifacts:`, `downloads:`, the paths of the `cache:`
  entries it will save, and, for `changes:`, the clone without what its
  `.gitignore` ignores. A cache that restored its exact key is not saved,
  so its paths stay in the machine: pnpm, Bun and uv hard-link a restored
  store into the project, which touches every file in it, and sending it
  back cost a warm create-t3-turbo job 1.2 s of its 16 (and the runner
  the store's size in memory). A job's
  `npm ci` stays in the machine, and artifacts in ignored directories
  (`dist`) still come back. All of it is at most twice the job's
  `memory:`.
- **`/tmp/workflow` is mounted, not copied.** The runner serves the run's
  scratch directory to the machine over virtio-fs, from its own memory,
  as the job's view of it: the same directory isolate jobs see, live, in
  both directions. A file another runner wrote shows at once and is
  waited for only when the job opens it, and a file the job closes is
  shared from then on. Nothing of it is copied in or out. A runner whose
  QEMU has no `vhost-user-fs-device`, or an image whose agent predates it,
  gets the old way instead: the whole directory copied in before the
  script (after everything another runner sent has arrived) and what
  changed copied back after it; the runner's log says so at start.
- **Network.** The machine's traffic goes through the runner's own gateway
  under the same policy as an isolate's ([Networking](#networking)):
  public addresses only, never the host. `network: false` cuts it off.
  Its `eth0` has a 65,000-byte MTU, the gateway's, offered by the network
  device (`host_mtu`): the link is a socket on the runner, so nothing on it
  fragments, and a download takes a fortieth of the frames 1,500 bytes
  would. With the gateway's 256 KiB windows a machine downloads at about
  what the host does (an image's layers from `ghcr.io`, three at a time,
  at 370 to 400 MB/s on a c8i where 1,500 bytes and 64 KiB windows gave
  230 to 250), and the runner and the emulator spend a third less CPU time
  per byte. Docker's own bridge inside the machine keeps 1,500 bytes.
- **Version managers, cached.** The image has `nvm`, rbenv (with
  ruby-build), goenv and Bun beside its default Node.js, Ruby and Go, and
  keeps what nvm, rbenv and goenv install between runs of a job on its
  own, as an environment keeps Go's build cache
  ([Environment caches](#environment-caches)): `nvm install 22`,
  `rbenv install 3.4.9` or `goenv install 1.24.11` downloads or compiles once,
  and the next run restores it before the machine starts. uv is there too,
  with its managed Pythons cached the same way. `env-cache:` turns them off
  as it does an environment's.
- **What it cannot have.** Keys that only mean something in an isolate are
  errors: `using`, `args`, `deps`, `tools`, `services` and
  `task-cache` (the script installs and starts what it needs, and `cache:`
  keeps it between runs). A machine job can run on a helper that has
  machines of its kind, like any other job ([Split runs](#split-runs)).

### The run's scratch directory

Every job of a run sees the same writable `/tmp/workflow`
(`$IWCI_SCRATCH`), whatever its tool: one job can leave a build there and a
later job (`needs:`) pick it up without a cache or an output. It starts
empty, it is gone when the run ends, it is held in memory and capped by the
top-level `scratch:` (default 1 GiB), and nothing under it counts as a
change to the repository. Jobs running at the same time share it as they
would share a disk, so give them different paths. In a
[split run](#split-runs) it is shared across runners too.

### Artifacts

A job's `artifacts:` lists paths, relative to the clone or absolute, whose
files are handed on once the job passes. Every job that needs it, directly
or through other jobs, starts with those files in its own file system,
where the producing job left them. That is how one job's build becomes
another's input, as a monorepo's build order needs:

```yaml
jobs:
  core:
    using: builtin:typescript@7.1
    cwd: /app/packages/core
    args: [-p, ., --emitDeclarationOnly]
    artifacts: [packages/core/dist]

  web:
    needs: [core] # starts with packages/core/dist
    using: builtin:typescript@7.1
    cwd: /app/packages/web
    args: [--noEmit]
```

- Paths may use `${{ matrix }}` (quote them inside `[ ]`); a matrix job's
  entries hand on all of their files together.
- A job that fails, or is skipped, hands on nothing. A job keeps only the
  files it added or changed under its paths: not the checkout's own files
  there, and not the files it was handed.
- Handed-on files are not the receiving job's changes, so `changes: fail`
  and `changes: commit` ignore them. They count toward the receiving job's
  `memory:`.
- Handed-on files keep the modes they had (a program the job built stays
  executable), in the job that needs them, a cloud job's checkout and a
  task cache hit alike: the list carries a record of them,
  `/iwci/artifact-modes`, which is applied after the files and is not a
  file of the job.
- Everything kept lives in memory until the run ends and counts toward the
  run's `scratch:` limit; a job whose artifacts would pass it fails.

### Downloads

`downloads:` keeps files for people rather than for other jobs: a build, a
test report, a coverage page. Once the job ends they are uploaded to the
runners' object store, listed in the job's report, and offered on the run's
page in the app, each behind a link that works for a few minutes.

```yaml
jobs:
  build:
    using: env:bash-node@24
    run: pnpm run build && tar -czf app.tar.gz dist
    downloads: [app.tar.gz]

  e2e:
    using: env:bash-node@24
    run: pnpm run test:e2e
    downloads:
      paths: [playwright-report, test-results/junit.xml]
      retention: 7d # default 30d
      when: always # success (default), failure or always
```

| Key         | Meaning                                                                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `paths`     | Up to 64 paths, relative to the clone or absolute, that may use `${{ matrix }}`. A directory keeps every file under it.                         |
| `retention` | How long the files are kept: `12h`, `7d`, between `1h` and `365d`. Default `30d`. A runner may keep them for less (`--download-max-retention`). |
| `when`      | Which outcomes of the job keep them: `success` (the default), `failure` (a crash dump, a report of what failed) or `always`.                    |

- **What is kept.** The files the job added or changed under its paths, as
  with `artifacts:`: not the checkout's own files there, and not files it
  was handed by the jobs it needs. Each file is stored as itself (no
  archive), so a directory of 500 files is 500 downloads; tar it in the
  script to offer one. A path the job wrote nothing under is a note in its
  report, not a failure.
- **Secrets.** A text file (valid UTF-8 without a NUL byte) has the run's
  secret values replaced with `***` before it leaves the job, the same
  masking its log gets. **A binary file is uploaded exactly as the job left
  it, unmasked**: an archive, an image, a compiled program or a compressed
  report that contains a secret keeps it. Do not put secrets in what you
  download. A pull request from a fork gets no secrets in the first place.
- **Limits.** One file may be up to `--download-max-file` (default and most
  256 MiB) and one run's files together up to `--download-max-run` (default
  1 GiB). A file over either limit is left out and the job's notes say so;
  the job does not fail for it, and neither does an upload the store
  refuses.
- **Storage.** Downloads count toward the owner's storage quota with its
  caches, and are billed with them (`GET /v1/storage/{owner}`). An upload
  that does not fit evicts the owner's oldest caches; a download is never
  evicted to make room, so when downloads alone fill the quota, a new one is
  refused with a note.
- **Expiry.** A file stops being served when its retention runs out, and
  the proxy's Cron Trigger deletes it within about an hour after
  (`app/packages/ci-proxy`, "Downloads"). A local `--store` is never swept.
- **Not with `task-cache:`**: a hit does not run the job, so there would be
  nothing to upload.
- Each file is stored at `artifacts/<owner>/<repo-id>/<run-id>/<expires>-<id>`,
  where `<id>` is a hash of the job's id and the file's path. The report's
  `downloads` list gives each file's `path`, `size`, `sha256` (of the stored
  bytes, so after masking), `content_type`, `expires_at`, `key` and whether
  it was `masked`. Nothing is public: the bucket has no public access, and
  the proxy serves a file only for a link the app signed after checking who
  is asking.

### Workspace packages

`packages:` makes one job per package of the repository's JavaScript
workspace, the way Turborepo runs a task in every package:

```yaml
jobs:
  build:
    packages: { scripts: { build: "tsdown*" } }
    needs: ["^build"] # each package's dependencies first
    using: builtin:typescript@7.1
    args: [--emitDeclarationOnly, --outDir, dist]
    artifacts: [dist] # relative to the package
    task-cache: true

  check:
    packages: { has: [tsconfig.json], scripts: { build: "!tsdown*" } }
    needs: ["^build"]
    using: builtin:typescript@7.1
    args: [--noEmit]
```

- The packages are the directories `pnpm-workspace.yaml` lists, or, without
  it, the root `package.json`'s `workspaces` (npm, Yarn, Bun); never the
  root package or anything under `node_modules` or a hidden directory. A
  dependency is a workspace dependency when its name is another package's
  (`dependencies`, `devDependencies`, `optionalDependencies`,
  `peerDependencies`), whatever version it asks for.
- `packages: true` is every package. A filter narrows it: `only:` globs
  over each package's directory or name (`app/*`, `@scope/*`, `!` excludes,
  read in order), `has:` names that must be directly in its directory,
  `has-script:` scripts it must define, and `scripts:` a glob its command
  must match (`*` crosses `/`; `!` selects a script that does not match or
  is missing).
- Each package's job is keyed `<job>[<package dir>]`, runs in the
  package's directory, reads `${{ package.dir }}` (relative to the clone)
  and `${{ package.name }}`, and resolves relative `artifacts`, `cache`
  paths and `task-cache` inputs against the package. `paths:` globs stay
  relative to the clone, since they filter the commit's changed paths.
- In a `packages:` job, `needs: ["^build"]` waits for `build` in each
  package this one depends on; a dependency without one (filtered out) is
  looked through to its own dependencies. `needs: [build]` there means the
  same package's `build`. Any other job naming a `packages:` job waits for
  all of its packages, so `needs: [build]` on a plain job gets every
  package's artifacts. A dependency cycle among packages is an error.
- A `packages:` job can have a `matrix:`: each package's job gets its
  entries, keyed `<job>[<package dir>][<values>]` (`test[app/web][1]`), and
  naming it waits for all of them. That splits one package's long suite
  without splitting every package's; give the big packages a job of their
  own with `only:`:

  ```yaml
  test-web:
    packages: { only: [app/web] }
    matrix: [1, 2, 3, 4]
    run: vitest run --shard=${{ matrix }}/4
    task-cache: true # one entry per shard
  ```

- A `packages:` job cannot have `outputs:` or `changes: commit`, and `${{ needs.<job> }}` cannot read one (it has a
  result per package). `iwci plan` expands it over the workspace of the
  checkout the file is in; outside one, `iwci validate` checks it against a
  placeholder package.

### The task cache

`task-cache:` skips a job whose inputs have not changed since a run of it
passed, handing on that run's artifacts, outputs and log as if it had run
again. With `packages:` and `^` needs it is what makes a monorepo's CI only
recheck what a change can affect:

```yaml
task-cache: true # every file of the package (or the clone)
task-cache:
  inputs: [src/**, tsconfig.json, "!src/**/*.test.ts"]
  root-inputs: [tsconfig.base.json] # relative to the clone
  artifacts: false # what it is handed is not part of its key (below)
```

- **The key** is a hash of the job's definition (`using:`, arguments or
  script, `env:`, `cwd`, `tools:`, `services:`, `artifacts:`, `outputs:`,
  `network:`, `changes:`), what each of its tools, its `tools:` and its
  services' environments resolves to, its workspace's settings and
  lockfiles (`pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.npmrc`, `bun.lock`,
  `bunfig.toml` and the patches `bun.lock` names, `go.mod`, `go.sum`,
  `Cargo.lock`), the files its inputs match as the commit has
  them, and the bytes of every artifact it is handed. A job downstream of
  one that changed is handed different files, so its key changes too; one
  whose upstream rebuilt the same files is not. A tool counts as the
  exact version its range picks and the SHA-256 of that version's
  manifest, which names every blob by its own hash: when a new `24.x` is
  published, every job on `env:bash-node@24` gets a new key and runs on
  it, while one on `@24.0.8` keeps its key. Working that out reads the
  version listing and the manifest (once per tool per run, as resolving
  it does), never the tool's blobs, so a hit still downloads no tool. A
  job whose tool does not resolve is not looked up: it runs, and fails
  with the reason.
- **A package's job reads only its package's part of the lockfile.** For
  a `packages:` job that runs in its package (no `cwd:` outside it), a
  `pnpm-lock.yaml` or a `bun.lock` installed with Bun's isolated linker is
  keyed on what that package can resolve, not on the whole file: the
  package's own dependencies, those of every project at a directory above
  it (the root's always) and of every workspace package they link to,
  everything those reach, peer variants included, and, for each name in
  that set, which version hoisting puts in the shared `node_modules`. So
  adding, removing or bumping one package's dependency reruns the jobs of
  the packages that can reach it and leaves the rest cached. The rest of
  the lockfile, and the other files listed above, still count whole. Not
  for Bun's hoisted linker, which puts every project's packages in one
  tree any of them can import from, nor for a job without `packages:`,
  which can reach every project from where it runs. What it leaves out is
  a hoisted name nothing in the package's set is called or depends on: a
  dependency the package imports without declaring, which it gets only
  because an unrelated project installs it (and which an install limited
  to it, with `only:`, would already break).
- **`artifacts: false`** leaves the artifacts a job is handed out of its
  key, for a job that has them only to pass them on, such as a bundler
  that keeps its workspace dependencies external but must hand their
  `dist/` down to the tests: without it, a change at the bottom of the
  chain reruns every bundle above it. The job still receives them. Only
  for a job whose result does not depend on them, or it is skipped when
  they change.
- **Inputs** are filter globs (`!` excludes, read in order), relative to
  the package or, for a job without `packages:`, the clone. The default is
  every file there. `node_modules` and `.git` are never read; the lockfile
  stands for what was installed. Files a job reads that its inputs leave
  out are not in the key: name them, or the job can be skipped when they
  change.
- **On a hit** the job does not run, start a tool, wait for a job slot or
  take memory: it passes, its report says `cached` and replays the log of
  the run it stands for, its `outputs:` read as that run wrote them, and
  its artifacts reach the jobs that need it. It is not billed. Keys read
  the bare checkout, so a run whose jobs all hit never installs its
  workspace's dependencies.
- **The lookup comes before the queue.** As soon as a job's `needs` have
  finished, its key is computed and its entry read from the object store,
  up to 64 jobs of a run at a time, whatever `--cpus` and `--memory` are
  and whatever else the runner is doing. So a hit costs one read of the
  store (two at once for a pull request, see [Job caches](#job-caches)),
  and its `duration_ms` is that read.
- **On a miss** it joins the queue and runs as usual, taking a slot and
  its `memory:` only then, and after it passes its kept artifacts, outputs
  and log are saved under the key it was looked up by. Its `duration_ms`
  is the run's, without the lookup. Failures are never cached.
- **Another run computing the same key is waited for, not repeated.** Two
  pushes a minute apart both miss for every job the first one changed,
  because the second looks its entries up before the first has saved
  them. So a job that misses while another run is computing the same key
  waits for that run's entry and replays it when it lands: its report
  says `cached`, with `waited_for` naming that run, `queued_ms` the wait
  and a note saying so, and it is not billed. A waiting job is not queued,
  holds no slot and no memory, and does not count as work in
  `/v1/capacity`.
- **When it runs the job after all**, and does not wait again, its report
  says why:
  - that run's job did not pass, was stopped, or passed but the store
    would not take its entry (that run says which);
  - that run's sign of life is older than this run's own by more than
    45 s by the store's own clock (a runner that died), or this run has
    not seen it move for 45 s since the job began to wait (a listing that
    does not show it at all counts as not moving: one can miss an object
    renamed while it is read); the dead run's marker is then taken over;
  - that run has not finished the job within twice the time it took last
    time plus a minute (with no time recorded, the job's `timeout:` plus
    90 s, which also caps the other).
- **How a run knows.** A job that missed marks its key in the store just
  before it starts, with a write only one run can make, and the marker
  goes, in the background, once its entry is saved or the job ends
  without one. A waiting job follows that run's own marker: one written
  in another scope, or written again after it went, does not keep it
  waiting. Markers are scoped as entries are: a run waits only for runs
  whose entries it would read, so a pull request waits for runs of its
  own branch and of the default branch, and a push to the default branch
  never waits for a pull request. The runners of a
  [split run](#split-runs) count as one run and never wait for each
  other. Waiting cannot go round in a circle: only a job that has started
  holds a marker, and a started job waits for nothing, so two runs each
  waiting on keys the other computes both finish.
- **A job that queued reads its entry again.** One that missed and then
  queued for more than five seconds reads its entry again just before it
  starts, since another run may have started and finished it in between
  without this run ever seeing its marker. Not in a split run, where the
  other runner's jobs come in through their claims and are billed as
  theirs. A run that skips the task cache (below) waits for nobody, but
  still marks what it computes.
- **What it costs.** For each job that misses: one conditional write just
  before it starts and, after it ends, one read and one delete in the
  background (plus one small write when it saved no entry). A pull
  request also reads the default branch's marker before that write, when
  the latest listing shows one. A job that queued for more than five
  seconds costs one more read of its entry. A run lists its scopes at
  most twice a second while it looks keys up and once a second while a
  job of it waits, reads a marker its lookup finds, and writes a sign of
  life every ten seconds (a write and a delete) from its first marker or
  wait to its end.
- Entries are kept with the [job caches](#job-caches), scoped and counted
  the same way: a pull request's entries are never read by a push to the
  default branch.
- **A run can skip it.** A request with `"no-task-cache": true`, or
  `iwci run --no-task-cache`, runs every task-cached job as if each lookup
  missed, and saves what passes as usual. Clearing a repository's caches
  (`DELETE /v1/storage/{owner}/{repo-id}`) drops its entries for good.
- A job that reads secrets or commits its changes cannot be task-cached:
  its result could depend on what the key cannot hold. Nor should one that
  reads the run's shared `/tmp/workflow`, which is not part of its key.

### Outputs, dynamic matrices and `if:`

A job can decide what later jobs do:

```yaml
jobs:
  affected:
    using: env:bash@5
    outputs: [packages, docs]
    run: |
      echo 'packages=["web","mobile"]' >> "$IWCI_OUTPUT"
      echo "docs=true" >> "$IWCI_OUTPUT"

  typecheck:
    needs: [affected]
    matrix: ${{ needs.affected.outputs.packages }}
    using: builtin:typescript@7.1
    cwd: /app/app/packages/${{ matrix }}

  docs:
    needs: [affected]
    if: needs.affected.outputs.docs == 'true' && changed('app/packages/website/**')
    using: env:bash-node@24
    run: pnpm run build

  report:
    needs: [typecheck, docs]
    if: always()
    using: env:bash@5
    run: echo "${{ needs.typecheck.result }}"
```

- **Outputs.** A job declares `outputs:` and writes `name=value` lines, or
  `name<<EOF` ... `EOF` blocks for multi-line values, to the file at
  `$IWCI_OUTPUT`. Writing an undeclared name fails the job, so a typo cannot
  leave a later job reading an empty string. A matrix job cannot declare
  outputs, because every entry would write the same names.
- **Dynamic matrices.** `matrix:` can be `${{ needs.<job>.outputs.<name> }}`
  holding a JSON list (read as `${{ matrix }}`) or an object of axes, and a
  single axis can be an output holding a JSON list. The job expands when its
  needs finish. An empty list runs nothing and is not a failure.
- **`if:`** takes `==`, `!=`, `&&`, `||`, `!`, parentheses, `'strings'`,
  `true` and `false`; the functions `success()`, `failure()`, `always()`,
  `contains(a, b)` (a JSON list is searched by element), `startsWith`,
  `endsWith` and `changed('glob', ...)`; and the names above. An `if:` that
  calls none of `success()`, `failure()` or
  `always()` means `success() && (...)`, so it never runs after a failure
  unless it says so. A surrounding `${{ }}` is optional. A string is false
  when it is empty or `false`, so an output of `false` reads as false.
- **What blocks what.** A job that fails, or is skipped because something it
  needs failed, holds back its dependents. A job skipped by its own `if:`,
  its `paths:`, or an empty matrix does not: jobs that need it still run.
  `needs.<job>.result` is `success`, `failure` or `skipped`.

Every tool is pinned. `@7.1` takes the newest `7.1.x`, `@7` the newest `7.x`,
`@7.1.3` exactly that release or its newest rebuild (below), and four
numbers (`@7.1.3.2`) one rebuild; a bare name is an error, so a new
release can never change what an old commit runs.

### Notes on the branch page

A job of a repository on git.infrawrench.com can leave notes on the branch
page of the commit it ran on, by printing a line:

```
::must-fix file=src/db.ts,line=42,title=Unbounded query::This read has no LIMIT.
::doubt file=src/retry.ts,line=12::Is three attempts enough for a cold start?
```

Each command is one line of the job's output or of its errors, starting at
the line's first character: `::`, the command, a space and its parameters
when it has any, `::`, then the message.

| Command        | Becomes                                                               |
| -------------- | --------------------------------------------------------------------- |
| `::must-fix`   | A finding that must be fixed. Open, it holds the branch's merge.      |
| `::should-fix` | A finding that should be fixed.                                       |
| `::note`       | A finding that is a note.                                             |
| `::doubt`      | A trace entry of kind doubt, listed first under Doubts and decisions. |
| `::decision`   | A trace entry of kind decision.                                       |
| `::step`       | A trace entry of kind step.                                           |
| `::evidence`   | A trace entry of kind evidence.                                       |

| Parameter    | Value                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `file`       | A path from the repository's root (`src/db.ts`; a leading `./` is dropped). Left out, the note is about the whole change.                                                  |
| `line`       | The line the note is on, from 1, in the file as it is at the run's commit. Needs `file`.                                                                                   |
| `end_line`   | The last line, for a range. Needs `line`, and is not before it.                                                                                                            |
| `title`      | A finding's title, or a bold first line on a trace entry. Without one a finding is titled by its message's first line. Up to 200 characters.                               |
| `needs_code` | `true` or `false`: whether the page shows the lines under the note's text. Left out, it is `true` when the note has a `line` and `false` otherwise. `true` needs a `file`. |

Parameters are separated by commas, in any order, each given once. Every
one is optional, and a finding with a `title` needs no message.

**Escapes.** A message is one line, and a parameter's value ends at a comma,
so write these instead of the characters themselves:

| Write | For                                                         |
| ----- | ----------------------------------------------------------- |
| `%25` | `%`                                                         |
| `%0A` | A line break (`%0D` for a carriage return)                  |
| `%3A` | `:` in a parameter's value, where `::` would end the values |
| `%2C` | `,` in a parameter's value                                  |

Escape `%` first when you write commands from a tool's output: `%250A` is
read as the text `%0A`. In a message, `:` and `,` need no escape.

**Where they go.** On the open branch page of the run's commit, on the
version that commit is the tip of. That is the page of a pull request event's
run, and for a push or a manual run the page of the branch it ran on, in
the same repository. A run on a branch with no open page (the default
branch, a tag, a schedule) leaves nothing, and so does a run of a commit
the branch has since been force pushed past. Nothing is written for a
repository on GitHub.

- **Findings** are reported by the reviewer `ci:<pipeline>/<job>`, with the
  line of the job's log that printed the command as their evidence. They
  count in the page's tally, sit under their line in the diff, and an open
  must-fix holds the merge until it is fixed, dismissed or overridden by an
  administrator, like any finding. A must-fix on a branch an agent writes is
  sent to the agent.
- **The same finding again** is the same card. A finding is told apart by
  its job, its `file` and its title, never its line, so it follows the code
  from version to version and a dismissal is remembered. Two with the same
  file and title in one job's output are told apart by their order.
- **Fixed.** When a job passes, whatever it reported earlier and did not
  print this time is marked fixed in that version, on the same version too
  when the job is run again. A job that fails fixes nothing (it may have
  stopped before the linter ran), and neither does one that is skipped or
  cancelled. A job the [task cache](#the-task-cache) stood in for printed
  nothing, since nothing it reads changed: its findings stay as they were.
- **Trace entries** are recorded by the agent `ci`, named
  `<pipeline>/<job>`, and are shown with the job in place of an agent's
  mark. A job that runs again on the same commit replaces what it recorded
  there.
- **A pull request from a fork** gets its run's findings (they are about the
  fork's own code), and no trace entries: the trace is the repository's own
  record of the work.

**Limits.** A job leaves up to 100 notes and a run up to 1,000; a message
is up to 8 KiB after its escapes are read, and a `file` up to 1,024
characters. A command past a limit, or one that is malformed (a parameter
that is not in the table, a `line` that is not a number, an `end_line`
with no `line`, a `file` that is absolute or leaves the repository, no
message), leaves no note, and the job's reason on the run's page says how
many were ignored: `2 note commands ignored (2 malformed).` Lines that
start with `::` and another name (`::group::`, `::error`) are other tools'
and are left alone.

**Secrets.** The commands are read from the run's report, where every
secret's value is already replaced by `***`, and what a note says goes
through the forge's own masking of credentials by their shape before it is
stored. A note is read by everyone who can read the repository, so do not
print what a secret protects either.

A linter's JSON turned into notes, on a [Linux machine](#platforms) (whose
image has `jq`):

```yaml
name: lint
on:
  pull-request: {}
jobs:
  eslint:
    platform: linux
    run: |
      npm ci
      status=0
      npx eslint . --format json --output-file eslint.json || status=$?
      jq -r --arg root "$PWD" '
        def esc: gsub("%"; "%25") | gsub("\r"; "%0D") | gsub("\n"; "%0A");
        def param: esc | gsub(":"; "%3A") | gsub(","; "%2C");
        .[]
        | (.filePath | ltrimstr($root + "/")) as $file
        | .messages[]
        | (if .severity == 2 then "must-fix" else "should-fix" end) as $command
        | (if .line then ",line=\(.line)" else "" end) as $line
        | "::\($command) file=\($file | param)\($line),title=\(.ruleId // "eslint" | param)::\(.message | esc)"
      ' eslint.json
      exit "$status"
```

The job prints the commands whether or not the linter passed, then ends
with the linter's own status. In an isolate (`env:bash-node@24`), which has
no `jq`, the same few lines are a `node -e` script over the same file.

### Job order

When more jobs are ready than may run, a run starts the one with the
longest chain of work still ahead of it: its own expected time plus the
longest of the jobs that wait on it, directly or through others. A job at
the bottom of a long `needs` chain, such as the first library every test
waits for, starts before a hundred formatting jobs nothing waits on. Ties
go to the job more jobs wait on, then to the order of the file and of the
matrix, so the same plan and history always start in the same order.
Task cache lookups go in the same order.

Expected times are what each job took the last time the pipeline ran on
the branch (or, for a branch's first run, on the default branch), kept with
the [job caches](#job-caches) as one small entry per pipeline and updated
after every run. A task cache hit counts as the run it stands for. A job
with no recorded time is expected to take the median of those with one;
with no history at all every job counts alike, so the longest chain is the
one with the most jobs on it. The order only ever applies within a run: runs
sharing a runner still share its slots and memory as before.

The order holds when memory is what jobs wait for (`--memory`, see
[Limits](#limits)). The first job in the order starts as soon as its
`memory:` fits. While it does not fit, it has a claim on the memory coming
back: from when each running job is expected to end, the runner works out
when the first job will fit and how much will be left over once it has
started. A job behind it starts only if it fits now and either is expected
to finish by then or fits in what will be left over, so by those expected
times the first job starts no later than it would have with nothing behind
it. Without the claim a
large job waited for as long as smaller ones kept fitting: each time a job
finished, a smaller job further down the order took the memory it gave back,
and the large one started only once enough jobs happened to finish together.
Only the first waiting job has a claim, so the others still use the memory
it cannot. The claim decides which job waits, not how much waiting there is:
a pipeline whose jobs reserve more than the runner has still queues (see
`queued_ms` under [Limits](#limits)), with the jobs at the end of the order
doing the waiting. Nor does it hold memory for a job that is not ready yet,
so a job that becomes ready just after others took the memory waits for
enough of them to end.

Running jobs of other runs count, since the memory is shared. A job
that has run past its expected time is expected to run on for as long again
as it has overrun. A job's expected time is its own last time, a matrix
entry's included, and for a job with no recorded time the median, as
above.

On a runner that admits by estimate (`--memory-admission estimate`, see
[Limits](#limits)) all of this is about what each job reserves, which is
then what it held the last times it ran rather than its `memory:`. What
each job held is kept in the same entry as the expected times, with the
same scopes, and a task cache hit carries what the run it stands for held. A
helper's jobs ([Split runs](#split-runs)) reserve the same way, and none
of them starts while the host is short of memory.

### Split runs

A run belongs to one runner (the primary). Other runners (helpers) can
take some of its jobs, and nothing in a pipeline says whether they may:
that is the runners' to decide, from what each job needs and what each
runner has free. A pipeline that still says `split:` (it once turned this
on) is read as if it did not.

- **A run goes to the fastest cores first, and spills over when they are
  busy.** The proxy places it on the runner where it is expected to
  finish soonest: the cores it can have there, each counted by how fast
  it is, plus what other runners would add by helping where the link to
  the store makes that pay (see the proxy's placement). One slow core is a
  slow `tsc`, bundler or linker whatever the other cores do, so a run that
  fits the runner with the fastest cores goes there even when a larger
  runner is idle, and a wider one goes there too when helpers make up the
  rest. Where a runner's link to the store is too slow for a job to be
  worth moving, the proxy offers its runs to no helper and places a wide
  run on the largest runner instead. The primary asks for help once a job
  another runner could run has waited two seconds in its queue, and a
  helper that has joined takes only jobs that have waited that long
  without the primary starting them. Slots alone rarely make a job wait
  (a runner has four per vCPU), so the primary also holds a job back
  while its host's cores are all busy (`split::held_for_help`: busy CPUs, a
  moving average from `/proc/stat`, or the cores promised to the jobs
  running now if that is more, since a burst of jobs that all became
  ready at once has not shown in the load yet, past its physical cores
  plus a quarter for each further hardware thread): the job waits in the queue,
  which asks for help at once, for 15 seconds, or until 15 seconds after a
  helper joined when that is later (a helper builds the run's workspace
  before it takes a job), never more than 30 seconds, and then starts on
  the primary as it would have. Not held back: a job that took less than
  20 seconds last time, a job with a native tool, and any job once the run
  asked 15 seconds ago and no helper joined. A machine job counts its
  vCPUs times 1.5 (`MACHINE_BURST`), since machines burst into idle cores:
  fastapi's two-vCPU test jobs kept 2.9 cores busy each. A run that fits one runner's
  cores never pays for a second clone or for files crossing the store.
- **`/tmp/workflow` is shared across runners.** Every runner keeps its
  own copy, and what a job writes there reaches the others: a file is
  sent once nothing has it open for writing, when the job that wrote it
  ends at the latest and within about a second while another runner runs
  jobs of the pipeline. A job that `needs` another starts only once
  everything that job wrote is listed where it runs. A file from another
  runner shows in the directory, with its size, before its bytes are
  there; they come in the background, and opening a file that has not
  come yet waits for that file alone and has it fetched next (a file of
  1 MiB or more travels on its own, smaller ones together). A file written
  by a job that reads a secret (or was handed what one left), or one that
  holds a secret's value, stays on the runner that has the run: it shows
  on a helper, and a helper job that opens it is handed back to that
  runner, which runs it with the file there. A run sends at most four
  times its `scratch:` of these files (a fork's pull request at most
  4 MiB); past that the runner that has the run keeps the rest the same
  way, and a helper gives back the jobs that wrote them. A write on one
  runner that the other has not sent yet is kept over the other's copy, so
  two jobs that write one file at the same time on two runners can each
  end with their own, as two jobs on one disk that share a path can
  overwrite each other.
- **Both runners run the same commit and plan the same run.** The primary
  writes down the commit it resolved the request to, and a helper runs
  exactly that or does not join: a request that names only a branch (a
  scheduled run) is never resolved a second time, later, by the helper. So
  they have the same jobs, order and task cache keys. A task cache hit is
  replayed by each. A job that missed is claimed just before it starts,
  with a write to the shared store that only one runner can make, and
  whoever claims it runs it. The other keeps the job in its graph and
  completes it from the record the first writes when the job ends, so the
  jobs that need it become ready on both.
- **The primary asks, the helper decides.** Until it is asked, a helper
  only fetches the commit (when the request names one, so that it can
  build at once when it joins), holds none of the runs its runner may
  help (`--helping`), and looks at the store once every two seconds.
  Once asked, it joins when it has a free slot, none of its own runs'
  jobs waits for memory, and it helps fewer than `--helping` runs. It
  takes no job while its own host's cores are all busy: the job would run
  no faster there than where it waits.
- **A helper's own runs come first.** A helper starts a job only with a
  slot that is free and memory that fits at that moment, never waiting for
  either, and never while a job of one of its own runs waits for memory or
  a slot. When one of its own runs then needs a slot or memory that a
  helper job holds, that job is stopped, newest first, and handed back to
  the primary, which runs it itself. To the runner's own runs a helper
  job's memory counts as free already: the first job of a run is never
  passed over by a later one because a helper job holds what it needs
  (see [Job order](#job-order)). What a helper has queued or running does
  not count in its `/v1/capacity` as load, so the proxy places runs on it
  as if it were not helping. One thing a helper job cannot be stopped in:
  building its workspace (the clone and the dependency installs, which a
  helper does once per run and which hold a slot and the job's memory
  reservation but run no job); it stops when that step is done.
- **A helper gets the run's secrets sealed, and nothing lent.** The proxy
  leaves `secrets` and `lent` out of what it offers, and a runner helping
  a run uses none it was sent. When a helper joins it makes an X25519 key
  and an ML-KEM-768 key for that run alone and puts their public halves in
  the store; the primary seals the run's secrets to both (X25519 and
  ML-KEM-768 together, HKDF-SHA256, ChaCha20-Poly1305; see
  [Post-quantum cryptography](#post-quantum-cryptography)) and stores only
  that, and the helper opens it in memory and masks with
  the values as the primary does. A helper that does not have them within
  ten seconds goes on without them. So a job given secrets (its services'
  included) runs on a helper that has them, as long as it keeps no
  `artifacts:`, which are never sent from a job that reads a secret; and
  one of its writes to `/tmp/workflow` is never sent from a helper, which
  hands the job back instead. A job lent anything, one with
  `changes: commit`, one that keeps `downloads:`, a cloud job, a job with
  a native tool (in a gVisor sandbox), and one that needs a job (directly
  or through others) that reads a secret or is lent something stay on the
  primary. A machine job, or one whose workspace runs install scripts,
  runs on a helper only when the helper has machines of its kind. A job
  larger than the helper's whole memory budget stays with the primary
  too.
- **How artifacts cross.** A task-cached job's artifacts are in the task
  cache entry it saves, which every runner reads. A job without one that
  passes has its artifacts stored for the run, under the name of the
  runner that ran it, when they come to at most 64 MiB in total (4 MiB in
  an untrusted run, such as a fork's pull request), the job was handed
  nothing by a job that reads
  secrets, and no file among them holds one of the run's secret values as
  it is written; they are sent byte for byte or not at all. Artifacts that
  do not cross stay where the job ran, the job's report says why, and the
  jobs that need them run there: a helper never takes a job whose needs
  left artifacts it does not have, and the primary runs again a job a
  helper ran whose artifacts it cannot get. So a job that is not
  task-cached and keeps more than that is best made task-cached, which
  every runner reads. What a runner takes in
  from another counts toward the run's `scratch:` like any artifact.
- **What the run looks like.** The app follows the primary and nothing
  else: its report, `progress`, log, checks and bill hold every job. A job
  a helper ran is `running` from the moment the helper has it, then has
  its real status, `duration_ms` and output, with `"remote": "<runner>"`
  on its report and its `job-finished` event and a note saying where it
  ran. Its output arrives when it ends, not line by line. The primary
  masks everything in a helper's record with the run's secrets too, since
  a helper may not have had them to mask with. If that changes one of the
  job's
  `outputs:`, the primary runs the job itself rather than take the
  helper's word for it: a matrix or an `if:` that reads the output is then
  worked out from the masked text, as it is without a helper, and not
  from one form on one runner and another on the other.
- **Billing.** The run is billed once, from the primary's result and its
  usage record, for every job that ran: one a helper ran is charged at
  its time there and the `memory:` it reserved, like any other. A helper
  writes no report and no usage record.
- **Failure.** Each runner of a split run says it is alive every ten
  seconds. The primary takes back a job whose helper has been silent for
  45 s, handed it back (it was stopped to give way, its runner is
  draining, or it could not run the job at all, which says nothing about
  the job), or has held it past the job's `timeout:` plus 90 s without a
  result. A helper writes that it hands a job back before it lets go of
  the claim, and a hand-back or a record the store would not take is
  written again every second for as long as the helper's run lasts, so
  the primary hears as soon as the store answers. A store that does not
  answer is a job the primary runs and a helper leaves alone, so a split
  run never fails because it was split. A helper ends when the pipeline
  does, when the primary cancels it, and when the primary has been silent
  for 45 s. If the primary dies the run is lost, as it would be with no
  helper.
- **A job can run twice, and only then.** A job the primary took back
  runs on the primary whatever the helper does next. If the helper was
  alive after all and finishes it too, both ran: the first record written
  is the one the helpers see, the primary keeps the result of its own
  copy, and each runner's artifacts are stored under its own name, so a
  record is never read with the other's files. The same goes for a job
  the primary runs again because it could not get a helper's artifacts.
  Jobs that must not run twice are the ones that never leave the primary.
- **Cancelling** the run, or a pipeline, on the primary stops the helper's
  jobs within a second or two, whether the pipeline had started or not.
- **Runners of different versions do not share runs.** They must plan a
  run alike and read each other's records, so a helper only joins a
  primary of its own version. While a release rolls out, runs are not
  shared.
- **Architecture.** Runners of different CPU architectures share runs.
  Jobs run as WebAssembly: dependencies are installed for the platform
  `wasm32` whatever the host, tools are the same content-addressed blobs,
  and task cache keys hold nothing of the host. What is tied to the host's
  architecture never crosses: compiled modules are each runner's own disk
  cache, and an environment's own caches (a V8 code cache) are keyed by
  architecture (see [Environment caches](#environment-caches)). The task
  cache has always been shared between runners of different architectures
  in the same way.
- **Cost.** A primary makes two small writes to the store for each job it
  starts and one listing a second while a pipeline runs; a helper that is
  never asked makes one listing every two seconds. A helper that joins adds a write for its key
  and the primary one for the sealed secrets. A job that writes to
  `/tmp/workflow` adds one write for its layer's list and one per object
  of its files (4 MiB of small files to an object), and each runner reads
  each other runner's lists and the objects its jobs open or are sent.

### What changed from the first sketch

- `git-clone` and `download-deps-with` moved to a top-level `workspace`
  (overridable per job as `clone` and `deps`): a clone and install shared
  across jobs is what makes jobs start instantly, so it is the default.
- `method: shallow` became `depth`, which also says how shallow.
- `builtin:typescript-7.1` became `builtin:typescript@7.1`, so a version is
  always separable from a name.
- A matrix can have named axes; the plain list still reads as `${{ matrix }}`.
- The TODO about committing a formatter's output is `changes: { commit: ... }`.
- `builtin:prettier` is `builtin:oxfmt`: Prettier is JavaScript, and builtins
  do not embed a JavaScript engine. oxfmt is Oxc's Rust formatter, which
  reports full conformance with Prettier's JS and TS tests and also formats
  JSON, CSS, GraphQL and YAML.
- `env:` jobs and `run:` scripts are new, and so are `outputs:`, matrices
  set by another job, and `if:`.

## Tools and environments

| Kind      | Example                  | What it is                                                                                                                   |
| --------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `builtin` | `builtin:typescript@7.1` | A tool we build and publish (`builtins/`).                                                                                   |
| `repo`    | `repo:licence-check@2`   | A wasm tool uploaded for one repository. Found in R2 under that repository's prefix only.                                    |
| `env`     | `env:bash-node@24`       | A set of Wasmer packages a `run:` script executes in. bash spawns the other commands as WASIX processes in the same isolate. |

Versions are `MAJOR.MINOR.PATCH`, with a prerelease (`7.1.0-beta.2`) that
only a request naming it exactly picks. A published version never changes,
so a builtin whose version is its upstream release's (`bun@1.4.4`) and
whose build changes gets a fourth number, the rebuild, counted from 1:
`1.4.4.1` sorts after `1.4.4` and before `1.4.5`, `@1`, `@1.4` and `@1.4.4`
all take the newest rebuild, and `@1.4.4.1` pins it. A rebuild is never a
prerelease. A runner from before rebuilds does not parse such a version and
skips it, so it keeps running the release it knew. An environment counts
its own builds in its patch number instead (`bash@5.1.20`).

Builtins:

| Builtin            | ABI             | Built from                                                                                                                                                                               |
| ------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `typescript@7.1`   | `tsc-host`      | [tsc-rs] v0.8.0 (TypeScript 7.1) for `wasm32-wasip1`. Reads files through two host imports the runner serves from the in-memory file system.                                             |
| `gofmt@1.27`       | `wasi`          | Go 1.27.3's `cmd/gofmt`, `GOOS=wasip1`.                                                                                                                                                  |
| `oxfmt@0.69`       | `wasix`         | Oxc `apps_v1.84.0`'s pure-Rust CLI for WASIX (it needs threads).                                                                                                                         |
| `kubectl@1.37`     | `wasix`         | kubectl 1.37.2, built with `env:go`'s toolchain for WASIX, so it reaches a cluster over the job's network. See [kubectl](#kubectl).                                                      |
| `ssh@10.6`         | `wasix`         | OpenSSH 10.6p2's `ssh`, built for WASIX with OpenSSL 3.5.9. See [OpenSSH](#openssh).                                                                                                     |
| `scp@10.6`         | `wasix`         | OpenSSH 10.6p2's `scp`, which runs `ssh`: list both.                                                                                                                                     |
| `sftp@10.6`        | `wasix`         | OpenSSH 10.6p2's `sftp`, which runs `ssh`: list both.                                                                                                                                    |
| `ssh-keygen@10.6`  | `wasix`         | OpenSSH 10.6p2's `ssh-keygen`.                                                                                                                                                           |
| `ssh-keyscan@10.6` | `wasix`         | OpenSSH 10.6p2's `ssh-keyscan`.                                                                                                                                                          |
| `vercel@65`        | `node`          | The Vercel CLI 65.17.0 from npm, on the environment's `node`. See [Deployment CLIs](#deployment-clis).                                                                                   |
| `wrangler@4`       | `node`          | Wrangler 4.163.0, bundling with esbuild-wasm. See [Deployment CLIs](#deployment-clis).                                                                                                   |
| `cf@1.0.0-rc.0`    | `node`          | Cloudflare's CLI, `cf` 1.0.0-rc.0 (a release candidate: name the exact version). See [Deployment CLIs](#deployment-clis).                                                                |
| `neon@9`           | `node`          | The Neon CLI 9.5.1 (`neonctl`'s successor). See [Deployment CLIs](#deployment-clis).                                                                                                     |
| `bun@1.4`          | `native-gvisor` | Bun 1.4.4, the official release, run natively in a gVisor sandbox (`tools:` only). See [Bun](#bun).                                                                                      |
| `rust@1.100`       | `native-gvisor` | Rust 1.100.0 (rustc, cargo, rust-std, rustfmt, clippy) with GCC 13 and binutils, the official releases, run natively in a gVisor sandbox (`tools:` only). See [Rust](#rust).             |
| `glibc@2.39`       | `native-gvisor` | Ubuntu 24.04's C library and C++ runtime, files alone: runs a job in the gVisor sandbox, where the Linux programs it has run. See [Native binaries from npm](#native-binaries-from-npm). |

Environments:

| Environment            | Packages                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bash@5`               | `wasmer/bash` 1.0.25 (GNU bash 5.1, patched), `wasmer/coreutils` 1.0.27, `wasmer/sed` 4.9.0 (GNU sed, patched), `wasmer/grep` 3.12.0, `wasmer/findutils` 0.10.1 and our `iwci/git` (Git 2.56.1, built for WASIX here; see [Git](#git)), and, from 5.1.21, `wasmer/gzip` 1.14.0 and our `iwci/tar` and `iwci/openssl` (GNU tar 1.35 and OpenSSL 3.5.9, built for WASIX here; see [tar and OpenSSL](#tar-and-openssl)) |
| `bash-node@24`         | the above plus `wasmer/edgejs` 0.2.5, rebuilt on a fixed C library (Node 24 compatible, TypeScript type stripping included; `node`, `pnpm`, and the runner's `npm` and `npx`); tar, gzip and openssl from 24.0.22                                                                                                                                                                                                    |
| `python@3.13`          | `bash@5`'s packages plus `python/python` 3.13.20 (CPython 3.13.15 with pip, patched; see [Python](#python))                                                                                                                                                                                                                                                                                                          |
| `php@8.1` to `php@8.5` | `bash@5`'s packages plus `phpix/phpix-8X-64bit` 0.3.1, `sendmail/sendmail` 0.1.10, `wasmer/icu-data` 78.3.0 and our `iwci/php-cli` (a php-cli compatible `php`, Composer 2.11.2; see [PHP](#php))                                                                                                                                                                                                                    |
| `go@1.23` to `go@1.27` | `bash@5`'s packages plus Go 1.23.12, 1.24.13, 1.25.14, 1.26.11 or 1.27.4, built for WASIX here (`go`, `gofmt`; see [Go](#go))                                                                                                                                                                                                                                                                                        |
| `ruby@3.4`, `ruby@4.0` | `bash@5`'s packages plus our `iwci/ruby` (CRuby 3.4.12 or 4.0.9, built for WASIX here, with RubyGems and Bundler; see [Ruby](#ruby))                                                                                                                                                                                                                                                                                 |
| `postgres@18.4`        | `bash@5`'s packages plus `wasmer/pglite` 0.2.0 (PostgreSQL 18.4, in memory) and our `iwci/pglite-server` (many connections, `pgcrypto`), for `services:` (see [PostgreSQL](#postgresql))                                                                                                                                                                                                                             |
| `clickhouse@26.11`     | `bash-node@24`'s packages plus our `iwci/clickhouse` (ClickHouse 26.11, CloudHouse built for one-thread WebAssembly, in memory, behind its HTTP interface), for `services:` (see [ClickHouse](#clickhouse))                                                                                                                                                                                                          |
| `aws@1.46`             | `python@3.13`'s packages plus our `iwci/aws-cli` (the AWS CLI 1.46.3; see [Cloud CLIs](#cloud-clis))                                                                                                                                                                                                                                                                                                                 |
| `az@2.92`              | `python@3.13`'s packages plus our `iwci/azure-cli` and `iwci/azure-cli-mgmt` (the Azure CLI 2.92.0; see [Cloud CLIs](#cloud-clis))                                                                                                                                                                                                                                                                                   |
| `gcloud@593`           | `python@3.13`'s packages plus our `iwci/gcloud` and `iwci/gcloud-apis` (the Google Cloud CLI 593.0.0, `gcloud` and `bq`; see [Cloud CLIs](#cloud-clis))                                                                                                                                                                                                                                                              |

An environment's major and minor version follow the runtime it carries
(Node 24, CPython 3.13, PHP 8.4), so `env:python@3.13` always means a
CPython 3.13. Its patch number is the environment's own revision, not the
runtime's: `bash-node` 24.0.5 is not Node 24.0.5, and `python` 3.13.16 and
`php` 8.4.28 carry the same interpreters as 3.13.15 and 8.4.27 with a
changed bash. `go` 1.27.5 likewise holds Go 1.27.4: Go's environments
carried the Go release's own number until Git came in. Each table entry
names the runtime release inside.

Scripts run with `set -euo pipefail`, but see the known limitations: under
WASIX a pipeline currently reports only its last command's status.

`tar`, `gzip` (`gunzip`, `zcat`) and `openssl` are in `bash` and
`bash-node` only, not the other environments built on `bash@5`'s packages;
see [tar and OpenSSL](#tar-and-openssl).

A file that starts with `#!` runs its interpreter, from bash or from
Node's `child_process` alike (`#!/bin/bash`, `#!/usr/bin/env node`), and a
background command (`server &`) runs beside the rest of the script. Both
come from a patched wasmer-wasix (`vendor/README.md`), as does this: no
descriptor in a job is a terminal. Its stdin is empty and its output goes to
the log, so `[ -t 1 ]` is false, a script piped to an interpreter runs as a
script rather than an interactive session, and tools that colour or prompt
only on a terminal do neither. A script can use any descriptor, 3 and 4
included (`exec 3>&1`,
[#1019](https://github.com/Infrawrench/Infrawrench/issues/1019)), which
are WASIX's preopens underneath.

A process outlives its parent, as on Linux, so a helper a subshell
detaches (`( ssh -N -L ... bastion & )`) or a `node` starts `detached`
keeps running after the subshell or `node` has exited
([#1105](https://github.com/Infrawrench/Infrawrench/issues/1105)). It does
not outlive the job: whatever a job leaves running is stopped when the
job's script ends, as a container's processes end with the container
([#1106](https://github.com/Infrawrench/Infrawrench/issues/1106)).

An argument with a line feed in it reaches the program whole, so a
multi-line `node -e`, `python -c` or `bash -c` runs every line
([#1003](https://github.com/Infrawrench/Infrawrench/issues/1003)). bash
starts every program by forking and calling `execve`, and the C library
Wasmer's bash 1.0.25 is linked with joined the arguments into one string
with a line feed after each, for WASIX's `proc_exec3` to split again. No
`wasmer/bash` release is built on a C library with `proc_exec4`, which takes
the list as a list, and rebuilding bash on one would change its fork,
signals and job control with it, so `builtins/environments/bash/build.sh`
changes that one call in Wasmer's module (nine bytes, each site checked
before it is changed, and the result pinned by hash) and repackages it.
That was `bash` 5.1.17, `bash-node` 24.0.5, `python` 3.13.16 and `php`
8.1.35, 8.2.36, 8.3.37, 8.4.28 and 8.5.13 (each the same PHP as before). The
package keeps Wasmer's version, 1.0.25, because Edge.js and Python depend on
`wasmer/bash@^1.0.25`. Drop the script once a `wasmer/bash` release calls
`proc_exec4`.

sed's `e` command and the `e` flag of `s///` had the same bug in another
call ([#1022](https://github.com/Infrawrench/Infrawrench/issues/1022)):
they run the command with `popen`, and the C library in Wasmer's sed 4.9.0
starts `sh -c` with `posix_spawn` through the line-feed-joined
`proc_spawn2`, so a command with a line feed in it ran only up to it.
`builtins/environments/sed/build.sh` changes that call to `proc_spawn3` the
same way (fourteen bytes, through `patch-module.sh`, which both scripts
share). That was `bash` 5.1.18, `bash-node` 24.0.6, `python` 3.13.17 and
`php` 8.1.36, 8.2.37, 8.3.38, 8.4.29 and 8.5.14. Drop it once a `wasmer/sed`
release calls `proc_spawn3`.

Git came into every environment in `bash` 5.1.19, `bash-node` 24.0.9,
`python` 3.13.18, `php` 8.1.37, 8.2.38, 8.3.39, 8.4.30 and 8.5.15, `go`
1.23.13, 1.24.14, 1.25.15, 1.26.12 and 1.27.5 (each the same Go as before)
and `postgres` 18.4.2 (see [Git](#git)). Go's build cache is kept between
runs from `go` 1.23.14, 1.24.15, 1.25.16, 1.26.13 and 1.27.6, the same Go
again (see [Environment caches](#environment-caches)). Git's prompts read
`/dev/tty` and end at once from `bash` 5.1.20, `bash-node` 24.0.20,
`python` 3.13.20, `php` 8.1.38, 8.2.39, 8.3.40, 8.4.31 and 8.5.16, `go`
1.23.15, 1.24.16, 1.25.17, 1.26.14 and 1.27.7, `postgres` 18.4.3,
`clickhouse` 26.11.4, `aws` 1.46.1, `az` 2.92.1 and `gcloud` 593.0.1
(Git 2.56.1-iwci.2, built with `HAVE_DEV_TTY`; see [Git](#git)).

Edge.js's WASIX package has no JavaScript engine inside it: it imports
N-API from the host, and the runner provides it with V8 through
[`wasmer-napi`]. That is the `node` feature (`cargo build -p iwci --features
node`), off by default because it links V8. Three things make it work, each
commented where it lives: jobs with Node run without WASIX's asynchronous
threading (V8 must run on a real thread stack; wasmer-napi's own runner does
the same), a package command's `wasi.env` is applied as defaults rather than
appended (otherwise pnpm sees `PATH` twice), and `vendor/wasmer-napi` is
patched so a job timeout can stop a script that never yields, so Node jobs
run at the same time without crashing the runner, and so worker threads work
(see `vendor/README.md`). Every `node` is an isolate in the runner's own
process, so a fault in that bridge is a crash of every run on the runner;
#947 was one (shared registries left unlocked once jobs stopped taking
turns). It also means one `node`'s state can reach another's: #955 was a
`node` that started as another ended being given the dead one's heap of
`ArrayBuffer` memory, because the bridge found it by the address the two
memories had in turn, and dying as it started with "Bad system call". On Linux it builds for x86_64 and ARM64: the vendored bridge links V8
15.9, which `builtins/v8/build.sh` builds for both and `builtins/v8/archive.sh
fetch` downloads from the runner pool's bucket (so building with
`--features node` needs that bucket's credentials), and links libatomic on
ARM64, and the release channel carries both
(`x86_64-linux` and `aarch64-linux`); a runner installs its own
architecture's build.

`worker_threads` work: each Worker is a WASIX thread of its `node` with an
isolate of its own, charged against the job's `memory:` like the main one,
so a job that starts more workers than its memory holds gets
`ERR_WORKER_INIT_FAILED` ("Failed to create worker env") for the rest, and
its report says memory if it then fails or hangs. A Worker started while other isolates are live starts small
(64 MiB old generation) and grows as it allocates; a 2 GiB job fits about
fifteen idle workers. A `node` that another `node` of the job spawns (a
Vitest fork, a package script) starts with the first isolate's 256 MiB, as
far as a quarter of what is left allows: on 64 MiB it collected its whole
heap every few megabytes it allocated.

`node:wasi` works. Edge.js 0.2.5 ships the module but not the binding behind
it, so the runner gives every environment job `/usr/local/lib/iwci/node`
and puts `--require /usr/local/lib/iwci/node/preload.cjs` first in
`NODE_OPTIONS` (anything the job sets is kept after it). The preload answers
`node:wasi` with a WASI written in JavaScript ([`@tybys/wasm-util`], vendored
in `crates/iwci-runtime/node/`), for `require` and `import` alike and in
worker threads, and steps aside for a built-in one that works. That is what
packages whose native addon falls back to a `wasm32-wasi` build need:
rolldown, and with it Vite 8, Vitest and tsdown; oxc; the Astro compiler.
The pnpm installer installs those `wasm32` builds: it treats a job as a
platform with cpu `wasm32` and no operating system, so they are the
optional dependencies it keeps and native ones the ones it leaves out
(unless `native: true` asks for the runner's own as well, see
[Native binaries from npm](#native-binaries-from-npm)). A
package that leaves its WASI build out of its own optional dependencies, as
rolldown does, needs it listed in the repository: an `optionalDependencies`
entry pnpm records in the lockfile but installs on no real machine.

Three packages publish their WebAssembly build as a package of its own
rather than as an optional dependency: Rollup 4, which throws `Your current
platform "wasi" and architecture "wasm32" combination is not yet supported
by the native Rollup build` as it is imported, esbuild, whose API starts a
native executable, and Lightning CSS, which looks for its addon as it is
imported. Vite 5 to 7 (and Vitest on them) load the first two before
anything else, and Tailwind CSS 4 (`@tailwindcss/node`, under its Vite and
PostCSS plugins) the third. The pnpm and Bun installers install them as
`@rollup/wasm-node`, `esbuild-wasm` and `lightningcss-wasm` at the version
the lockfile pins, in the native package's own directory, which is what
the projects suggest (`"overrides": { "rollup": "npm:@rollup/wasm-node" }`)
without the repository having to say so: `import "rollup"` loads Rollup's
parser as WebAssembly, esbuild's API runs its compiler with `node`, as
[Wrangler's](#deployment-clis) does, and `lightningcss-wasm`'s
`package.json` sends Node's `require` and `import` to an entry that loads
its module as it is imported and exports what `lightningcss` does
(`napi-wasm`, which it needs, is bundled in its tarball). The lockfile pins
the native package, not the build, so the build is checked against the
SHA-512 integrity its registry publishes for that version (the version's
manifest, read over HTTPS), the check a package manager makes when it adds
a package; the download is then cached by that hash like any other. Only
registry packages are replaced (a tarball by URL stays as it is), Rollup 3
and older are plain JavaScript and stay, and a version the registry has no
build of is installed native, as before. The table is `WASM_BUILDS` in
`crates/iwci-deps/src/wasm_builds.rs`; it is part of every install's cache
key and every npm job's task cache key. `@tailwindcss/oxide` is not in it:
its `wasm32-wasi` build is one of its optional dependencies, which the
installers already keep. With both, Tailwind CSS 4 compiles in a job (a
Vite 7 build with `@tailwindcss/vite` writes its CSS and exits, from
`bash-node` 24.0.22).

The installers write `node_modules/.bin`, so a package script runs the
commands it names: `pnpm run lint` with `"lint": "eslint ."` finds
`node_modules/.bin/eslint`, as do `bun run`, `npm run` and a script that
calls `node_modules/.bin/vitest`. pnpm's rules decide what goes there: a
project's `.bin` has the commands of everything in its `node_modules`
(its own dependencies, workspace projects it links to, and at the root
anything publicly hoisted), and each package's own `.bin` in the virtual
store those of its dependencies the lockfile marks `hasBin`; Bun's
installer gives every `node_modules` directory one for the packages placed
in it, and the npm installer does what `npm ci` does (see [npm](#npm)).
A command comes from `bin` (a string names it after the package,
without its scope; a map names each) or, without one, from the files under
`directories.bin`; when two packages offer one name, a project's own
dependency beats a hoisted one, then the package named after the command,
then the name that sorts last, then the higher version. Each command is a
symbolic link to its file, as Bun writes them and as pnpm does with
`prefer-symlinked-executables`, rather than pnpm's default shell script,
which would start `readlink`, `sed` and `uname` on every run: the job's
`bash` runs the file by its `#!` line, and Node resolves its imports from
where the file really is. File modes are not set, since nothing in a job
checks one before running a file ([File modes](#file-modes)).

Every `node` pays for what the preload does, so it loads no built-in that
Edge.js's bootstrap has not already loaded: the patch that looks a child's
command up on the `PATH` it is given (below) is applied to
`child_process` the first time something asks for it (`require`, `import`
or `process.getBuiltinModule`), not at every start, where loading it took
28 more built-in modules and 9 bindings, about a tenth of a `node -e 0`
(#996).

The same preload covers one more place where Edge.js and Node differ, until
a pinned Edge.js fixes it: a blob's stream reads past empty parts, because
Edge.js's stopped at the first one and never ended (#940). A pending async
WebAssembly compile keeps `node` alive and its result is picked up as soon
as it lands, as in Node: the runner's V8 platform waits for an isolate's
background work at the end of each event-loop turn (#943,
`vendor/README.md`).

Edge.js is the one package not taken as Wasmer published it. wasix-libc,
the C library linked into its module, makes a relative path absolute in one
buffer that every thread shares, so concurrent `fs` calls by relative path
could trade paths: a read opened the working directory (EISDIR) or another
file (#937). The fix is open upstream (wasix-org/wasix-libc#145) and in no
Edge.js release, so `builtins/environments/edgejs/build.sh` builds 0.2.5's
module from its source, with its toolchain, on its sysroot with that one
object of the C library rebuilt from #145, and puts it in the published
package in place of Wasmer's. That was `bash-node` 24.0.1; 24.0.0 was
Wasmer's package with the runner making `fs` paths absolute in a preload
instead.

24.0.2 carries a second patch the same way, this one ours
(`wasix-libc-thread-exit.patch`, #967). A thread that exits releases
wasix-libc's thread-list lock itself, which lets `pthread_join` free its
stack, and then made one more host call whose result the host writes into
that stack. Another `pthread_create` could already have been handed the
block, so a byte of a starting thread's stack, start arguments or thread
structure was overwritten, and under thread churn (Workers starting and
ending) a `node` now and then lost a thread to a trap in its first
instructions and died without a word. The patched exit sends that result
to static storage.

24.0.3 adds a patch to Edge.js's own source (`edgejs-worker-stop.patch`,
#938). Edge.js stops a Worker by terminating its isolate and setting a flag
its event loop checks between turns, but V8 lifts a termination once the
JavaScript it interrupted has unwound, and the worker's message port went
on to dispatch the next queued message in the same turn. A handler that
blocked in `Atomics.wait` then blocked for good, and the parent waited
forever to join the thread: rolldown's wasm worker threads idle exactly
that way, so about one tsdown bundle in 300 to 600 printed its result and
never exited. A stopped worker now drops its queued messages, as Node does.

24.0.4 adds a second Edge.js patch (`edgejs-worker-env-race.patch`, #938).
A parent stopping a worker read the worker's env under the worker's mutex
and used it after letting go, while a worker ending by itself freed that
env before it cleared the pointer. The stop then locked a mutex inside the
freed `edge::Environment`, whose type word the allocator had overwritten,
and the parent's main thread waited on a lock it held itself, with the
rest of its workers never stopped: about one tsdown bundle in 3,000 on
x86. The request is now made under the mutex, and the worker clears the
pointer under it before freeing anything, as Node's Worker does.

24.0.7 adds three more. `edgejs-worker-env-readers.patch` (#938) does the
same for the other places a parent reads a worker's env: a task queued on
the worker (heap statistics, CPU use, profiles), a diagnostic report and
`eventLoopUtilization()`. `edgejs-request-interrupt.patch` (#1006) makes
those requests work at all: Edge.js queues each on the worker's loop and
also asks the engine to interrupt the worker's JavaScript for it, which the
bridge refuses from another thread, and it reported that as a failure with
the request still queued, so the task was freed and then run (`node`
crashed or hung) or the call failed. `wasix-libc-modes.patch` (#959, `posix.o` and
`fstat.o`) makes the C library ask the runner for file modes: `stat`,
`lstat`, `fstatat` and `fstat` fill in the permission bits from
`/proc/iwci`, `chmod`, `fchmod` and `fchmodat` set them, and `open` with
`O_CREAT` and `mkdir` record the mode they were given, less the `umask`
(see [File modes](#file-modes)).

24.0.8 adds three. `edgejs-worker-cpu-usage.patch` (#1006) makes
`worker.cpuUsage()` settle: libuv reads a thread's CPU time with
`getrusage(RUSAGE_THREAD)`, which its WASIX build lacks, and the failure
reached the parent with a null argument that made the call to its callback
fail, so the promise never settled. A worker, and
`process.threadCpuUsage()`, now read the thread's CPU clock instead, and
any task that fails is answered. `wasix-libc-getrusage.patch` (#1038,
`getrusage.o`) makes the C library's `getrusage` read CPU time: it gave
the monotonic clock (days since the host started) as both user and system
time, so `process.cpuUsage()` counted sleeping as work. The CPU clocks it
now reads are the runner's: a guest thread's and a guest process's own CPU
time (`vendor/README.md`, wasmer-wasix), not the runner's whole process's
or a pooled host thread's. All of it is user time; system time reads 0.
bash and coreutils keep Wasmer's C library, so the shell's `time` and
`times` still print the monotonic clock until wasix-libc fixes it. `edgejs-builtins-cache.patch` (#996) turns on Edge.js's
code cache for its built-in modules, which only a build with the engine
compiled in had, so a `node` no longer compiles the built-ins it loads from
source at every start. V8 takes only a cache its own build wrote with the
same flags, so the runner makes it, before the first job of an
environment with `node`: a job of its own runs that environment's Edge.js
over its built-ins with recording on (a few seconds, once per environment
and process), and every later job gets the file read-only beside the
preload, as `/usr/local/lib/iwci/node/edge.builtins`
(`crates/iwci-runtime/src/builtins.rs`). Nothing a job does changes it: a
cache a job could write would be code every later job ran. A `node` only
reads it; one that should record its own (`EDGE_BUILTINS_CACHE=<file>
EDGE_BUILTINS_CACHE_RECORD=1`) writes that file, in its own job.
`EDGE_BYTECODE_CACHE=0` turns it off. On ci-1 `node -e 0` went from 54 or 55
ms to 41 to 43 ms, and a `node` that loads `child_process`, `stream`,
`crypto` and `worker_threads` from 60 to 68 ms to 45 to 52 ms.

24.0.10 adds two. `edgejs-open-flags.patch` (#1045) opens numeric flags
that name no access mode read-only, as Node's `O_RDONLY` of 0 does
everywhere else: WASI's `O_RDONLY` is a bit of its own and the C library
refused `fs.open(path, 0)` with `EINVAL`, so Go's WebAssembly runtime
(esbuild-wasm) could open nothing. Other hard-coded Linux values, such as
`O_CREAT` as `0x40`, still mean something else here; `fs.constants` has
the right ones. `edgejs-structured-clone.patch` (#1048) makes
`structuredClone` and `postMessage` keep integer-like keys (`{ "200": ...
}`, an OpenAPI document's responses), shared references and cycles, and
leave non-enumerable properties behind. Edge.js copies a value through
N-API before V8 serializes it, to stand in for host objects and
transferables, and that copy took each object's own non-index properties
and copied an object every time it met it. `structuredClone` of plain data
(objects, arrays, maps, sets, dates, buffers, with no getters, proxies or
transferables) now skips the copy and goes to V8's serializer alone, as
Node's does; a document of a few thousand objects used to run out of N-API
handles in the copy (`DataCloneError`).

24.0.11 adds `edgejs-child-exit-poll.patch` (#1065), to Edge.js's libuv:
a `node` notices a child's exit within 100 ms whatever timers it has
pending. WASIX sends no SIGCHLD, so libuv asks whether a child has exited
after each poll, and bounded the poll for that only when nothing else
would end it. A child's output ends before its exit can be read, so the
poll that saw the end of it could find the child still running, and the
next one slept until the parent's next timer: `spawnSync` with a
`timeout` returned, with the child's status and output intact, only when
the timeout ran out (one call in six to eight, four at a time on
two CPUs), and an asynchronous child's `exit` waited for the next timer.

24.0.12 adds `edgejs-post-message.patch` (#1061): `postMessage` of a value
of several thousand objects arrives, where it used to be lost without an
error or leave the receiver waiting until the stall check. Edge.js copied
every posted value through N-API before V8 serialized it, keeping every
handle of the copy until the call returned and finding what it had
already copied by comparing with everything so far. Plain data with nothing
to transfer now goes to V8's serializer alone, as Node's does and as
`structuredClone` already did, and is not walked again when it is read
(100,000 objects through a `MessageChannel` in about 0.2 s); a value with
something to transfer still takes the copy, now in linear time and with
its handles released step by step (100,000 objects in about 6.5 s); and a
copy that fails throws `DataCloneError`. The runner's side of the same
issue is in `vendor/wasmer-napi`: a copied buffer of 16 or 64 MiB failed
to read now and then (a `messageerror`, "Message could not be
deserialized"), because reading a message could not grow the guest heap.

24.0.13 adds `edgejs-worker-report-state.patch` (#1070):
`process.report.getReport()` waited for its workers' parts on a condition
variable in its own stack frame, and a worker signalled it after letting
go of its lock, so the parent could return in between and the signal then
followed whatever that stack held next: it wrote into it, or the worker
faulted (`out of bounds memory access`, `unaligned atomic access`). The
wait's state is now shared with the requests, so the last of them frees
it.

24.0.14 adds `edgejs-worker-task-free.patch` (#1070): a worker's bootstrap
no longer fails now and then with "No such built-in module", a preload
path with four bytes zeroed or a fault when a program polls its workers.
`worker.getHeapStatistics()` and `worker.cpuUsage()` make a task holding a
reference to the object the answer goes to; a worker refuses tasks before
its env is up and while it ends, and on a refusal Edge.js freed the task
and then cleared that reference in it, a four-byte zero into freed memory.
Workers polled from the moment they are made did that thousands of times
a run, and when another thread had been handed the block by then, a
built-in module's name or a path it was holding lost four bytes. The task
is now kept until its reference is gone.

24.0.15 adds `edgejs-compile-cache.patch`: Node's module compile cache,
which Edge.js stubbed out as disabled. `NODE_COMPILE_CACHE=<dir>`, or
`module.enableCompileCache()`, keeps the engine's code cache of every
CommonJS and ES module the default loaders compile from a file in that
directory, and the next `node` takes it instead of compiling the module
again.
`module.getCompileCacheDir()`, `flushCompileCache()`,
`NODE_DISABLE_COMPILE_CACHE` and `NODE_COMPILE_CACHE_PORTABLE=1` (entries
keyed by paths relative to the cache, so it moves with the tree) behave
as in Node 24, and `NODE_DEBUG_NATIVE=COMPILE_CACHE` reports what happened
to each module. Entries live under a directory named for the Node version,
the engine's code cache version and flags (read from a code cache's
header, since N-API has no `CachedDataVersionTag()`) and the user; each
carries the size and hash of its source and of its payload, so a changed
file, an entry another engine or other flags wrote, or a damaged one costs
only the compile, and V8 refuses a cache it did not write in any case.
They are written as they are made rather than at exit, so a test runner's
worker killed at the end keeps what it compiled; a directory that cannot
be made is no cache, never an error. Since 24.0.21 (Edge.js
`0.2.5-iwci.16`) each entry is written as Node writes it, to a temporary
file beside it that is then renamed over it, so Workers writing one entry
at once leave one of theirs, whole. Until then entries were written in
place (removed, then created exclusively), because concurrent renames onto
one name aborted the runner (#1092), and now and then a Worker removed
another's entry and could not make its own, leaving none (#1249).
Nothing turns it on by itself yet. A job can keep the cache between runs with a [job cache](#job-caches)
inside the clone, which is scoped by branch like any other:

```yaml
jobs:
  test:
    using: env:bash-node@24
    env: { NODE_COMPILE_CACHE: /app/.node-compile-cache }
    cache:
      key: node-compile-cache-${{ hashFiles('pnpm-lock.yaml') }}
      restore-keys: [node-compile-cache-]
      paths: [.node-compile-cache]
```

The win is modest, because a code cache made right after compiling holds
only the functions V8 compiled eagerly, as Node's does. On ci-1 with the
host quiet, without and with a warm cache in one job, medians of nine
alternating runs: `node -e 0` 38 ms either way, `require("effect")` 447
to 422 ms, importing `vitest/node` 350 to 337 ms, `vitest --version` 63
to 60 ms. `client-core`'s Vitest suite took 21.2 to 22.4 s without and
20.2 to 20.5 s with it (three runs each), `ui`'s 121 and 141 s without and
116 and 116 s with it. A tsdown bundle did not move (median 1.92 s
against 1.87 s): its time is rolldown's WebAssembly. `ui`'s suite writes
about 2,800 entries.

24.0.16 adds `edgejs-module-syntax-arrow.patch` (#1097): an ES module that
does not parse says where once, the file and line, the source line and a
caret, above `SyntaxError: ...`, as Node does. It printed that block three
times, the middle one naming line 1 and the module's first line with no
caret: Edge.js put a block of its own in front of the one the engine had
already put on the error's stack, and the fatal exception handler, which
leaves the engine's arrow out only when the stack begins with it, printed
the arrow above both. Caught (`await import()`), the error's stack now has
the engine's block once; Node's has none, since Node puts the arrow on a
module's SyntaxError only for the fatal exception handler. The same
Edge.js build is in `env:clickhouse` 26.11.1.

24.0.17 adds `edgejs-error-report.patch` (#1141, #1142, #1143): an
uncaught exception is reported as Node 24 reports it, the same bytes up to
the stack's frames and after them. Compared with Node 24.13 on the same
host, CommonJS and ES mains, an imported module, an error on a later line,
a rejection, a timer's throw, `node -e`, and thrown strings, numbers,
`null`, `undefined` and plain objects now match except for the version
line and, in some frames, a function's name (V8 11.9 names fewer
anonymous functions than Node 24's V8, and Edge.js's `-e` runs through
`evalScript`). Before, a CommonJS main's error came after "Failed to
execute builtin 'internal/main/run_main_module':", a SyntaxError in one
had a second arrow into the CommonJS loader, an ES module's error and a
rejection pointed at the internals that rethrew them, a thrown string was
quoted and lost its `--trace-uncaught` hint, and every arrow had one empty
line too many. An import of a name a module does not export also had an
empty line after its arrow; that one is the runner's (`vendor/wasmer-napi`,
fixed in the same change and shipped with the next runner release), and so
is a caught `import()` of a module that does not parse now having Node's
stack, without the arrow. The same
Edge.js build is in `env:clickhouse` 26.11.2.

24.0.18 adds `edgejs-release-version.patch` (#1151): `node --version`
says what `process.version` does, `v24.13.2`, where it said
`v24.13.2-pre`. Edge.js's version header is a Node tree's between
releases, and only `process.version` and `process.versions` left its
"-pre" off; the header now says it is a release, so a fatal error's
diagnostic report and the compile cache's directory name drop it too, as
in Node. The same Edge.js build is in `env:clickhouse` 26.11.3.

24.0.19 changes no package: it sets `PNPM_HOME` and puts it on `PATH`, so
`npm i -g` and `pnpm add -g` work (see [Global installs](#global-installs)).

24.0.22 adds `edgejs-typescript.patch`: TypeScript runs as in Node 24, by
Node's own type stripping. `node script.ts`, `require` and `import` of
`.ts`, `.mts` and `.cts` files (so `eslint.config.ts` with
`--flag unstable_native_nodejs_ts_config`, or a Vite or Prettier config
in TypeScript), `--input-type=module-typescript` and
`module.stripTypeScriptTypes()` work, and `process.features.typescript`
is `"strip"`. `--no-experimental-strip-types` turns it off and
`--experimental-transform-types` turns on transforms (`enum`,
`namespace`, parameter properties; `process.features.typescript` is then
`"transform"`), on the command line or in `NODE_OPTIONS`. As in Node, only
erasable syntax is stripped without that flag (anything else is
`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`, with where), nothing under
`node_modules` is stripped (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`),
nothing is type checked, and with `NODE_COMPILE_CACHE` the stripped source
is cached too. Edge.js already carried all of it, Node 24.13's loaders and
amaro 1.1.5 (SWC's stripper, as WebAssembly the engine compiles when the
first TypeScript file loads) among its built-ins, but said it had none:
`process.config` said `node_use_amaro: false`, `process.versions` had no
`amaro` and `--strip-types` was off, so `process.features.typescript` was
`false` and a `.ts` file was an unknown extension. The patch changes those
three and nothing else.

24.0.22 also lists a variable the environment names twice once, where it
first appears, as Node does (`edgejs-env-keys.patch`): `Object.keys(process.env)`
threw "'ownKeys' on proxy: trap returned duplicate entries" instead. That is
what killed every pnpm command in a project whose `packageManager` names
another pnpm version: pnpm switches by starting another pnpm, which got the
pnpm command's own `npm_config_*` twice, from its parent and from the
command. The runner now applies a command's environment as defaults, so
that environment has each name once (`vendor/README.md`, wasmer-wasix; it
comes with the runner release after this change, and the Edge.js patch
keeps it working on runners before it). And `process.versions.undici` is
undici's version, 7.18.2, where it was `0.0.0` (`edgejs-undici-version.patch`).
A Worker's native handle has writable methods, as Node's has
(`edgejs-handle-methods.patch`): the WebAssembly loader napi-rs
generates replaces `worker[kHandle].ref` with a no-op so its thread pool
never holds the process open, and the assignment did nothing, so a `node`
that had run `@tailwindcss/oxide`'s scanner (a Vite build with Tailwind CSS 4) printed its output and then ran into the job's timeout. The
same patch makes `fs.watchFile`'s and `fs.watch`'s handles' methods
writable too. 24.0.22 also has GNU tar, gzip and `openssl`, as `bash`
5.1.21 has (see [tar and OpenSSL](#tar-and-openssl)).
The same Edge.js build is in `env:clickhouse` 26.11.6.

The build is reproducible, and without the patches it gives back Wasmer's
module bit for bit (`EDGEJS_VERIFY=1`), so the patches are the whole
difference. Drop each patch when the sysroot Edge.js builds on, or Edge.js,
has its fix, and go back to pinning Wasmer's package once a release has
all the fixes (the modes patch speaks the runner's own protocol, so that
needs a way for a release to ask the host).

`builtins/*/build.sh` builds each into `dist/`, and `iwci publish` uploads
it. Every package and source is pinned to a tag or a content hash. On
`main`, each builtin's CI job publishes what it just tested to the runner
pool's bucket (`builtins/publish.sh`, with the `IWCI_R2_*` secrets). A
version already published with other bytes stays as it is and the run
shows a warning: a changed build needs a new version.

[tsc-rs]: https://github.com/pingdotgg/ts-rust
[`wasmer-napi`]: https://crates.io/crates/wasmer-napi
[`@tybys/wasm-util`]: https://github.com/toyobayashi/wasm-util

### File modes

A job's files keep their modes, as on Linux: a checked-out file git
records as executable is `0755` and every other file `0644`, a directory
`0755`, and a mode moves with its file through `mv` and is gone with it
after `rm`. WASIX has no call that sets or reads a mode, so environments
get three commands from the runner, ahead of coreutils on `PATH`, that do
it through files the runner serves at `/proc/iwci`:

- `chmod` (octal and symbolic modes, `-R`, `-f`, `-v`, `-c`, `--reference`),
- `stat` (`-c`/`--printf` formats, `-L`, `-t`, and GNU's default output;
  inode numbers and link counts are what `stat(2)` reports, device numbers
  read 0, and the job's user has no name),
- `mktemp` (GNU's options), whose file is `0600` and directory `0700`.

`stat -c %a "$(mktemp)"` therefore prints `600`. Node (`env:bash-node`
24.0.7 on) sees the same modes: its C library reads and writes them through
`/proc/iwci`, so `fs.statSync`, `fs.chmodSync`, `fs.writeFileSync(f, data,
{ mode })`, `fs.mkdirSync`, `fs.mkdtempSync`, `fs.copyFileSync` and
`process.umask` behave as on Linux, and `fs.fstatSync` reads what
`fs.statSync` does. `fs.fchmodSync` works on a file the same `node` created
or one that already has a mode recorded (the checkout's executables,
anything `chmod`ed), and leaves any other as it was. Other programs see no
modes (see the known limitations).

### Hard links

A file in the job's file system can have more than one name, as on Linux
([#1052](https://github.com/Infrawrench/Infrawrench/issues/1052)): `ln f g`,
`link(2)`, Node's `fs.linkSync`, Python's `os.link` and a native program's
`link()` give it a second name, and the names are one file.

- **One file.** A write through one name is read through the other, a
  truncation or a `chmod` through one is the other's, and an open file
  keeps working whichever name goes. Removing a name leaves the others;
  the file goes with its last name.
- **One inode number and a count of names**, as `stat(2)`, `fstat(2)`
  and the `stat` command (`%i`, `%h`) report them (coreutils' `ls` shows
  neither, as it shows no modes): every name reports the number the first name had when the
  link was made (inode numbers are hashes of paths here), and `st_nlink`
  counts the names, so lock files made by linking a file to the lock's
  name and checking for a count of two work. A rename onto another name of
  the same file does nothing, as `rename(2)` does nothing then.
- **A checked-out file** is copied into the job's own layer to be linked,
  as a write to it would be, and is not charged for that.
- **The job's `memory:`** pays a file's bytes once whatever its names, and
  each name's entry as a new file's; the bytes come back with the last
  name.
- **Only within the job's own file system.** A link between it and another
  mount (the run's scratch directory, `/usr/local/bin`, a Node tool's
  directory) fails with `EXDEV` ("Cross-device link"), as across two Linux
  file systems, and programs that link fall back to copying on that. A
  directory is refused with `EPERM`, as on Linux.
- **What leaves the job is files.** Git has no hard links, so
  `changes:` reports each name as a file with the content, and caches,
  artifacts, downloads and the task cache keep each name as a file of its
  own: restored, they are separate files, each with the file's mode.
- **A Unix socket's path** is a file here (see [Networking](#networking));
  a link to it is another path that connects to the same socket, as on
  Linux.

### Global installs

A job on `env:bash-node` can install a command-line package for itself and
run it, as on any CI machine:

```yaml
deploy:
  using: env:bash-node@24
  run: |
    npm i -g some-cli@4.2.1     # or: pnpm add -g some-cli@4.2.1
    some-cli deploy
    npx other-cli@1.0.3 check   # or: pnpm dlx other-cli@1.0.3 check
```

- **Fetched when the job runs, and not verified.** Unlike `deps:`, which
  installs exactly what the lockfile pins and checks every byte against its
  hash, a global install asks the registry for whatever the name and
  version mean at that moment, with its dependencies' ranges resolved fresh.
  Pin an exact version, or use a [builtin](#tools-and-environments) for the
  deployment CLIs we publish, which are built from a lockfile and verified
  like any other builtin. A package's install scripts do not run (pnpm's
  default for dependencies it has not been told to build).
- **A global install is pnpm's**, so `npm i -g` and `pnpm add -g` are the
  same install: into `PNPM_HOME` (`/root/.local/share/pnpm`, which the
  environment sets and puts on `PATH` after the system's directories),
  with the package under `$PNPM_HOME/global/5`. `pnpm remove -g` takes it
  away. The runner's `npm` is npm itself (below), and hands any command
  with `-g` or `--global` to Edge.js's own `npm` command, which is pnpm.
  `npx` is npm's own (`/npm/bin/npx-cli.js`, which the runner puts on
  `PATH`): it runs a project's installed command first and fetches the
  package otherwise, into `~/.npm/_npx`; `pnpm dlx` always fetches.
- **`npm` is npm** (11.8.0, Edge.js's copy, `/npm/bin/npm-cli.js`), which
  the runner puts first on `PATH` as it does `npx`: Edge.js's own `npm`
  command is pnpm, which refuses a project whose `packageManager` names
  npm. `npm run`, `npm test`, `npm exec` and `-w <workspace>` work as on
  any machine. `npm ci` does not: npm refuses a package whose `os` list
  leaves out the job's platform (`wasi`), which is what
  [`deps: [npm]`](#npm) is for.
- **Only for that job.** It is installed into the job's own file system,
  as anything else it writes, so the next job starts without it. To keep it
  between runs, cache the directory with a [job cache](#job-caches), which
  restores it whole (a job with no network runs it too):

  ```yaml
  cache:
    key: global-clis-1
    paths: [/root/.local/share/pnpm]
  ```

  Change the key when you change what is installed: a cache restored by
  its exact key is not saved again.

- **What runs, runs on Edge.js.** A package that needs a native binary for
  Linux (an optional dependency per platform) finds none: a job is
  `wasm32` with no operating system to the package managers, so they leave
  native packages out and keep `wasm32` ones (see
  [Tools and environments](#tools-and-environments)); in the native
  sandbox such a program can run (see
  [Native binaries from npm](#native-binaries-from-npm)).
- Four fixes made it work (#1200): `HOME` exists in every environment job
  (it was only a variable, so `pnpm dlx` failed with "lstat '/root'"); a
  command runs through the symbolic link npm and pnpm install it as (#1199,
  in `vendor/wasmer-wasix`); pnpm finds its global directory made
  (`crates/iwci-runtime/node/pnpm-global.cjs`); and a `node` child's
  command is looked up on the `PATH` it is given, as `pnpm dlx` and execa's
  `preferLocal` expect (#1201, `crates/iwci-runtime/node/spawn-path.cjs`).

### Installing in a script

`deps:` is the way to install a workspace's dependencies: natively, once
per run, verified against the lockfile and shared by every job. A job can
still run the package manager itself (`deps: false` and `pnpm install`,
`npm ci`, `pnpm add`), and gets a working install:

```yaml
install:
  using: env:bash-node@24
  deps: false
  run: pnpm install --frozen-lockfile
```

- **Three to four and a half times native.** create-t3-turbo (1,502 packages, 84,000
  files) installs with a cold store in about 54 s on ci-1 with 4 vCPUs,
  against 17 s for pnpm on the same host natively and 23 s natively with
  the settings Edge.js gives its pnpm (below); with the host's other work
  at a load of 28 to 41 on its 8 cores, 60 to 84 s against 19 s. The job
  uses more CPU than native pnpm (about 1.6 cores against 1.3), so it
  loses more to a busy host. Most of the difference is the
  runner's file system serving each of several hundred thousand `stat`,
  `open` and `write` calls: compiled code, Edge.js's WebAssembly and the
  JavaScript V8 runs, is about a tenth of the CPU time.
  Until November 2026 the same install did not finish in an hour: every
  `stat` walked the runner's record of file modes and every few inodes it
  swept its whole inode table, both quadratic in the number of files
  (`vendor/README.md`, wasmer-wasix, and `iwci-vfs`'s `modes.rs`).
- **The store and `node_modules` are both the job's files**, in memory
  until they come to half its `memory:` and on the runner's disk past that
  (see `memory:` under [Limits](#limits)), and with Edge.js's default
  `npm_config_package_import_method=copy` (below) the package files are
  copied out of the store. `hardlink` (or `auto`) in a job's `env:` links
  them instead ([Hard links](#hard-links)), which pays for each file's
  bytes once. create-t3-turbo's install passed in the default
  `memory: 2GiB` every time it was tried, before files spilled.
- **Edge.js's pnpm has its own defaults**, which a job's `env:` can
  override: `npm_config_node_linker=hoisted` (a flat `node_modules`, as
  npm makes, not pnpm's linked one; `isolated` works and was faster here,
  41 s against 54 s), `npm_config_package_import_method=copy`,
  `npm_config_network_concurrency=4` (16 was 48 s against 54 s) and
  `npm_config_store_dir=/tmp/.pnpm-store`.
- **A project's `packageManager` is honoured**: pnpm installs the version
  it names and runs it, as on any machine. That failed until November 2026
  (a child given an environment key twice, a link under a renamed
  directory, and inode numbers Node read as one number; `vendor/README.md`).
- **Install scripts that fetch a native binary fail**, as any native
  package does (esbuild's `postinstall` cannot find a build for `wasm32`).
  `--ignore-scripts` skips them. [`install-scripts: true`](#install-scripts) runs the
  workspace's in a Linux machine instead.

### Tools in a script

`tools:` makes builtins and repository tools commands an `env:` script can
run by name:

```yaml
lint:
  using: env:bash@5
  tools: [builtin:gofmt@1.27, repo:licence-check@2]
  run: |
    test -z "$(gofmt -l .)"
    licence-check --strict
```

Each tool's module is written to `/usr/local/bin/<name>`, first on the
default `PATH`, and runs as a WASI or WASIX process inside the job, sharing
its compiled code with jobs that use the tool directly. A tool's data files
and default environment come with it. Two kinds cannot be commands and are
refused when the job starts: tools that use the tsc-host ABI
(`builtin:typescript`, which reads files through its own host interface;
run it as a job of its own) and tools whose manifest has default arguments.

A tool of the `node` ABI (the [deployment CLIs](#deployment-clis)) is a
directory rather than a module: its files are mounted read only at
`/usr/local/lib/iwci/tools/<name>/<version>`, unpacked once per runner and
shared by every job that uses that build, and its command in
`/usr/local/bin` is a bash script that runs its script on the
environment's own `node`. It works only in `tools:`, and only in an
environment with `node`: in `env:bash` the job fails to start ("`vercel`
(tools:) runs on `node`, which this environment does not have"), and as a
job of its own (`using:`) it is refused the same way.

### Deployment CLIs

Four command-line programs from npm are builtins for deploying from a job:
`builtin:vercel@65`, `builtin:wrangler@4`, `builtin:cf@1.0.0-rc.0`
(Cloudflare's new CLI, a release candidate, so only its exact version
resolves) and `builtin:neon@9`. Each runs on the environment's `node`, so list it in
`tools:` of a job on `env:bash-node`:

```yaml
deploy:
  using: env:bash-node@24
  tools: [builtin:vercel@65, builtin:wrangler@4, builtin:neon@9]
  env:
    VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}
    CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
    CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}
    NEON_API_KEY: ${{ secrets.NEON_API_KEY }}
  run: |
    vercel deploy --prebuilt --prod --yes
    wrangler deploy
    neon branches create --project-id "$NEON_PROJECT" --name "pr-${{ pull-request.number }}"
```

- **Built from a lockfile, verified, immutable.** Each is a directory in
  `builtins/npm-cli/` holding a `package.json` with the program at an exact
  version and the `package-lock.json` that pins every package under it by
  integrity hash. `npm-cli/build.sh` installs exactly that (`npm ci`, no
  install scripts, no optional dependencies: those are the native builds
  per platform), packs `node_modules` as a tar in a fixed order with fixed
  owners, times and modes, and checks the tar's SHA-256 against the one
  pinned in the tool's `builtin.json` before it compresses it. The store
  publishes the compressed tar by its own hash like any blob, and a version
  is never republished. Unlike a [global install](#global-installs),
  nothing is fetched while the job runs. Where a program still pins a
  dependency with a security advisory against it, an `overrides` entry in
  its `package.json` lifts that range to the fixed release, so a changed
  dependency ships with the program's next version.
- **Tokens from the environment, no prompts.** Each reads its token from a
  variable: `VERCEL_TOKEN`, `CLOUDFLARE_API_TOKEN` (with
  `CLOUDFLARE_ACCOUNT_ID`), `NEON_API_KEY`. Set them from secrets, as
  above, or have a connection lent where its plugin can lend one
  (`connections:`, see
  [Connections, SSH keys and resources](#connections-ssh-keys-and-resources));
  either way the value is masked. No job has a terminal, so none of them
  prompts; pass `--yes` where a command asks to confirm (`vercel deploy`
  linking a directory the first time).
- **No telemetry, no update checks** where the program has a switch: each
  builtin's default environment sets `VERCEL_TELEMETRY_DISABLED=1` and
  `NO_UPDATE_NOTIFIER=1` (Vercel), `WRANGLER_SEND_METRICS=false`,
  `CF_SEND_TELEMETRY=false` and `DO_NOT_TRACK=1` (Cloudflare's), and the
  Neon CLI runs with `--no-analytics`. A job's own `env:` wins. Wrangler
  still asks npm's registry for its newest version (three seconds at most,
  cached for an hour); with `network: false` that fails at once and changes
  nothing.
- **Files are watched by polling.** `fs.watch` fails with `ENOSYS` in a
  job (there is no inotify in the isolate), and Wrangler's watcher
  (chokidar, inside Wrangler and Miniflare) does not recover from that:
  from 4.163.0 `wrangler dev` waits for the watcher to be ready before it
  starts, so it ended with status 0 having done nothing (#1279).
  `builtin:wrangler`'s default environment sets `CHOKIDAR_USEPOLLING=1`,
  which watches with `fs.watchFile` (a `stat` every 100 ms) instead.
- **Native programs are left out.** A job is a WebAssembly isolate, so a
  native binary cannot run in it, and npm leaves the per-platform builds out:
  - The Vercel CLI's own native build (`@vercel/vc-native-*`) gives way to
    its JavaScript build, which the CLI runs wherever no native one fits.
    `vercel deploy` (which uploads the source and builds on Vercel) and
    `vercel deploy --prebuilt` (which uploads `.vercel/output`) work.
    `vercel build` runs the framework's build in the job, so it works as
    far as that build does under `node` here (see
    [Tools and environments](#tools-and-environments)); `vercel dev` is
    not tested.
  - Wrangler's esbuild is esbuild-wasm, the same JavaScript API with the
    compiler as WebAssembly, through an `overrides` entry in its
    `package.json`, so `wrangler deploy` bundles in the job. `wrangler
deploy --no-bundle` uploads a Worker built elsewhere as it is, and
    `wrangler pages deploy <dir>` uploads a directory to Pages.
  - workerd, Cloudflare's local Workers runtime, is a native program with
    no build that runs here. Wrangler loads it, through Miniflare, to start
    at all (the real package throws "Unsupported platform: wasi wasm32 LE"
    as it loads), so `builtins/npm-cli/stubs/workerd` stands in for it: it
    exports what the package does, and its `workerd` exits 1. Why it cannot
    run is printed by the process about to start it, as Miniflare reads the
    path to spawn it: Miniflare judges a failed start by the output it has
    when the runtime's `exit` event comes, which can be before that output
    is read, and the reason was then lost (#1279). `wrangler dev`, anything with `--local`, `cf dev` and
    `@cloudflare/vitest-pool-workers` fail, saying so. Use `wrangler dev
--remote`, which runs the Worker on Cloudflare, or a
    [cloud job](#cloud-jobs) for the local runtime.
  - `cf` deploys a directory of static assets as a Worker (`cf deploy
public`); `--prebuilt` with existing Build Output should too, but is not
    tested yet. A project with server-side code is built by the project's
    own Wrangler or Vite, which `cf deploy` delegates to, and only once the project has moved to
    `cloudflare.config.ts` (`cf migrate`); until then, and for anything `cf`
    does not cover yet, `builtin:wrangler` deploys a Worker from source.
  - The Neon CLI's optional esbuild (for Neon Functions) and keyring are
    left out: `neon branches`, `neon connection-string`, `neon projects`
    and its other API commands work, `neon psql` needs a `psql` the job does
    not have, and a keyring does not apply (it reads `NEON_API_KEY`).
- **What it costs.** The compressed directories are 30 MB (Vercel), 8 MB
  (Wrangler), 6 MB (`cf`) and 7 MB (Neon); a runner unpacks each once and
  shares it between jobs. On ci-1, `--version` took 40 ms (Vercel), 120 ms
  (`cf`), 400 ms (Neon) and 680 ms (Wrangler, which loads Miniflare), and a
  whole test job (a fake API service started, then the deploy) 1.2 s for
  `cf deploy`, 3 s for `wrangler deploy` with bundling, and 4.3 s for
  `vercel deploy`. Bundling 400 modules (2.5 MB of source) took 2.9 s
  (`wrangler deploy --dry-run`, 0.7 s of it starting Wrangler).
- **Updating one** is a new version: change the version in its
  `package.json`, run `npm install --package-lock-only --ignore-scripts
--install-links` beside it, set the version in `builtin.json`, build with
  `NPM_CLI_PIN=1 builtins/npm-cli/build.sh <tool>` and pin the hash it
  prints. A rebuild of a version already published cannot be published.
- Tested end to end (`builtins/test.sh npm-cli`) against fake
  Vercel, Cloudflare and Neon APIs on the job's own loopback
  (`builtins/npm-cli/fake-apis.mjs`, which answers the routes the CLIs use
  with the shapes the providers' API references give), every job with
  `network: false`, so nothing can reach a real provider: `vercel deploy`
  and `--prebuilt --prod`, `wrangler deploy` (bundled, and `--no-bundle`),
  `wrangler pages deploy`, `cf deploy <dir>`, and a Neon branch made, read
  and deleted. As failures: a refused Vercel token and Neon key, `wrangler
dev`, a Node tool in `env:bash`, and one run as a job of its own. The
  tokens come from lent connections and must come out masked.

### Native tools in a sandbox

A tool whose manifest says `abi: native-gvisor` is a native Linux program,
not a module (`builtin:bun`, see [Bun](#bun)), or a set of them
(`builtin:rust`, see [Rust](#rust)). Bun's manifest names a program per
target, which runs as the tool's name and its `aliases` (`bunx`); a
toolchain's names `commands` instead, each the path of one of its files
(`cargo` is `/opt/rust/bin/cargo`), which a job finds on `PATH` as a link
in `/usr/local/bin` to that file, so a program that looks beside itself
for its libraries finds them (a runner older than `commands` refuses such
a manifest). `builtin:glibc` names neither, only files: the C library, so
a job runs in the sandbox and the Linux programs it has run there. Each
target is held to the 1 GiB a tool's files may add up
to on its own, since a job fetches only its own. A job that names one in
`tools:` runs whole in a gVisor sandbox of its own, the runner's own
binary first, which runs the script and the services exactly as a WASIX
job runs them, beside the native program:

- **Files.** The sandbox's root is the job's own file system, served from
  the runner (lisafs), so the native program and the WASIX commands see
  and change the same files, held to the same write budget, and what they
  write becomes the job's changes, caches and artifacts as for any job.
  Each file it creates is charged for its entry as in a WASIX job, and
  each directory and link 128 bytes and its name, all given back when it
  is removed; a path longer than 4096 bytes is refused (`ENAMETOOLONG`). Modes are real: `chmod` from either side is what the other `stat`s. The
  native program, its C library, the environment's packages and their
  compiled modules come in read only, beside it. A native program also
  finds `/etc/passwd`, `/etc/group`, `/etc/hosts` (with the job's services
  on the loopback) and `/etc/resolv.conf` in the job's `/etc` where it has
  none.
- **Processes.** A script runs the native program by name from `PATH`;
  the program runs the environment's commands (`bash`, `sh`, `node`,
  `git`, `#!/usr/bin/env node` scripts) by name from its own, where each
  is a stand-in that starts the command as a WASIX process of the job,
  with the caller's arguments, environment, directory and standard
  streams, and passes signals on.
- **Network.** One loopback for everything in the job: a `Bun.serve` is
  reached by a WASIX `curl` or `node` and the other way round, and a
  service by its name. The way out is the sandbox's only interface, whose
  other end is the runner, which applies the same policy as for a WASIX
  job (public addresses only, never the runner's own; names answered only
  with public addresses); `network: false` leaves only the loopback.
- **Memory.** The sandbox has a cgroup of its own, with swap off. The
  sandbox's own memory (gVisor's kernel, the runner inside, the loaded
  environment), about 170 to 200 MiB with `env:bash-node`, is measured
  before the script starts, and the job may then use its whole `memory:`
  on top of it; past that the sandbox is stopped and the job fails as out
  of memory, with a note. A sandbox that sits at its limit for ten
  seconds, meeting it again and again and spending CPU time on it, counts
  as out of memory too: gVisor keeps some memory the kernel can always
  reclaim a little of, so it may never be killed for it.
  `peak_memory_mib` and `held_memory_mib` are the
  job's share, as for a WASIX job, which does not count the runner's own
  memory either; the report's `execution.sandbox` says what the sandbox
  itself took (`overhead_mib`), what was reserved for it (`reserved_mib`,
  384 MiB) and its CPU time (`cpu_ms`, gVisor's kernel's included). Such
  a job reserves `memory:` and the 384 MiB from the runner's `--memory`,
  in either admission mode.
- **Time.** The timeout, a cancel and draining stop the whole sandbox; the
  stall check reads the sandbox's CPU time. How the job ended (its exit
  status, a timeout, running out of memory) is what the runner saw of the
  sandbox, not what the runner inside reports.
- **CPU.** The runner's sandboxes together may use its `--cpus` worth of
  CPU time (`cpu.max` on their common cgroup), gVisor's kernel's
  included, shared by equal weight; each has that many CPUs, as a WASIX
  job's threads share the runner's, or its job's `cpus:`. Its programs are
  told [the job's count](#limits): WASIX's says it, and each native
  program starts with an affinity of that many CPUs.
- **Billing.** The job is charged its wall time as any job, and the memory
  it reserved: its `memory:` and the sandbox's 384 MiB.
- **Several native tools.** A job may name more than one
  (`builtin:bun` and `builtin:rust`): a file both ship at the same path
  with the same content (the C library) is mounted once, and the same path
  with other content, or a command both name, fails the job, saying so.
- **Node tools.** A [Node tool](#deployment-clis) (`builtin:vercel` and
  the like) runs beside a native one: its directory is mounted read only
  in the sandbox at the same path as in any job, and its command is on
  the script's `PATH` and on the native program's, which runs it on the
  environment's `node` (`bun -e 'Bun.spawnSync(["vercel", ...])'`).
- **Where.** Only a runner started with `--native-sandbox <dir>` (gVisor's
  release, or `IWCI_NATIVE_SANDBOX`; off by default) runs such a job;
  another fails it, saying so. The runner starts each sandbox in new user,
  mount, PID, IPC, UTS and network namespaces. On a host that keeps user
  namespaces from unprivileged programs (Ubuntu's AppArmor), it does so
  through `--sandbox-service <socket>` (or `IWCI_SANDBOX_SERVICE`):
  `iwci-sandbox-spawn` (`crates/iwci-sandbox-spawn`), a small root service
  that systemd starts once per connection to a socket only the runner may
  use. It takes a few checked values and the sandbox's descriptors, never
  a command line or an environment, starts only the Sentry at its pinned
  path once that and gVisor's unmounter match the SHA-256 pins compiled
  into it, always as `boot --setup-root`, as the system user
  `iwci-sandbox` and straight into the job's cgroup, and kills it when the
  runner asks or goes away (`infra/ci-runners` installs it). A service of
  another protocol leaves native jobs off, saying why. Each of a
  sandbox's mounts is a lisafs connection whose channels hold a few of the
  runner's descriptors (about 170 for a job with `builtin:rust`), so a
  runner with the sandbox raises its soft limit of open files to its hard
  one; started from a shell with the usual 1024 it ran out with half a
  dozen such jobs at once, and gVisor failed the next mount with
  "cannot allocate memory". `/v1/capacity` says `native_sandbox` and
  `sandbox_overhead`. In a split run the job stays on the runner that has
  the run. The task cache keys it like any job: the native tool's manifest
  is pinned by digest.

What the same job does in a sandbox and as a WASIX job is checked case by
case (`crates/iwci-runtime/tests/sandbox.rs`, `conformance_*`): the files a
script lists, reads and writes, the changes and modes it leaves, the run's
`/tmp/workflow` and lent files, the addresses a program may and may not
reach with and without `network: false`, and how running out of memory, a
timeout, a stall and a cancel end it. What still differs:

- **Memory is measured differently.** A WASIX job's memory is its linear
  memories and V8's reservations; a sandbox's is the pages its cgroup
  holds, less the sandbox's own. The figures are of the same kind (what
  the job held), not equal. A program that allocates past the limit is
  refused as in a WASIX job while it is a WASIX program; native Bun past it
  is killed with the whole sandbox, and the job fails as out of memory.
- **Bun's own refused connections** to an address the policy forbids
  arrive as a reset (`ECONNREFUSED`), not `ENETUNREACH` as for the WASIX
  programs beside it, which see what they see in a WASIX job.
- **The root has more in it.** `/` shows the sandbox's mount points
  (`/.iwci`, `/lib64`, `/lib/<arch>-linux-gnu`, `/usr/local/bin`) and
  gVisor's `/proc`, `/sys` and `/dev`, and the job's `/etc` gets
  `passwd`, `group`, `hosts` and `resolv.conf` when it has none. All of it
  is outside the clone, so none of it is a change. Those directories are
  read only to native programs.
- **Signals to Bun.** When the WASIX program that stands for Bun is
  stopped, Bun gets `SIGTERM` and two seconds later `SIGKILL`, whatever
  signal stopped it; what Bun writes after it exits is read for 200 ms
  more.
- **Speed.** A sandbox starts in about half a second more, and every file
  operation of a WASIX program in it crosses gVisor's kernel and the
  runner (roughly 1.5 times a WASIX job's time on the runtime's own test
  suite).
- **Bun is real**, so it can do more than a WASIX program: JIT, `bun:ffi`,
  native addons and `bun build --compile` all work inside the sandbox.
- **A native program the job has** (what `cargo build` or
  `bun build --compile` made, or one an npm package ships) runs when a
  WASIX process executes it, as on Linux: `./target/debug/app` from the
  script, by its path or found on `PATH`, or `child_process.spawn` from
  `node`. The runtime sees the file is an ELF for this machine and starts
  it natively with the caller's arguments (`argv[0]` too), environment,
  directory and standard streams, and the caller gets its exit status, as
  for a tool's command (`vendor/README.md`, "A native program is the
  runtime's to run"). Outside the sandbox the same exec fails with 126 and
  says the job needs a native tool on a runner with the sandbox; an ELF
  for another architecture, or one that is not a program, says that
  instead.

### Native binaries from npm

Some npm packages ship their program as a per-platform optional
dependency and a JavaScript wrapper that starts the right one: turbo
(`turbo-linux-64`), sherif (`sherif-linux-x64`), esbuild's binary and
others. A job is `wasm32` to the installers, so they leave those out, and
Edge.js says its platform is `wasi`, so the wrapper finds nothing. A job
that runs in the native sandbox can start them:

```yaml
workspace:
  deps: [{ pnpm: { native: true } }] # or `npm:` or `bun:`

jobs:
  lint:
    using: env:bash-node@24
    tools: [builtin:glibc@2.39] # the C library, so the job runs in the sandbox
    run: pnpm lint # turbo run lint
```

- **`native: true`** installs the optional dependencies built for the
  runner's own Linux (`linux`, `x64` or `arm64`, `glibc`) beside the
  `wasm32` ones it installs anyway, and keeps the executable bit their
  tarballs give (pnpm, npm and Bun install every package's that way now,
  and make each `node_modules/.bin` target executable as pnpm and npm do;
  the dependency layers carry the modes). It also sets
  `IWCI_NODE_PLATFORM` (`linux-x64`) for the workspace's jobs, so their
  `node` reports that platform and architecture rather than `wasi` and
  `wasm32` (`crates/iwci-runtime/node/host-platform.cjs`), and the
  wrapper picks the package that was installed. The workspace also
  writes it to `/etc/iwci/node-platform`, which `node` reads when it was
  started without the variable: turbo runs its tasks with only the
  variables they name (strict mode, its default), so a `node` under
  `turbo run` saw `wasi` before. A job cannot set it itself (`IWCI_`
  variables are the runner's).
- **`builtin:glibc@2.39`** is Ubuntu 24.04's C library and C++ runtime and
  nothing else: a native tool of files alone (no program, no commands),
  the same files as `builtin:bun` and `builtin:rust` carry, so a job with
  several mounts them once. Any native tool puts a job in the sandbox;
  this is the smallest.
- **The program runs natively** when the wrapper starts it (see above),
  and what it starts in turn (turbo's `pnpm run lint` in each package) is
  the environment's own command again. A native addon (`.node`) still
  cannot load into Edge.js; napi-rs packages fall back to their
  `wasm32-wasi` build when it fails, as they do now. Rollup, which has no
  such fallback, keeps its WebAssembly build: `native: true` adds
  packages and never takes one the isolate would have had away.
- **Without the sandbox** the wrapper's exec fails with 126 and says the
  job needs a native tool.

What each shape needs:

| A package that...                                                                          | Example                                             | Runs                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| has a JavaScript wrapper that starts its platform package's program                        | turbo, sherif, TypeScript 7's `tsc` (tsgo), esbuild | `native: true` and any native tool                                                                                                                                                                   |
| has a program as its `bin` (`node_modules/.bin/x` links to an ELF)                         | a platform package's own binary                     | the same: bash or `node` executes it natively                                                                                                                                                        |
| loads a Node-API addon (`.node`) in-process and has no `wasm32-wasi` build                 | oxlint 1.9x (`@oxlint/binding-linux-x64-gnu`)       | not under the environment's `node` (Edge.js cannot `dlopen`); under native Bun, `tools: [builtin:bun@1.4]` and `bun --bun run lint` (or `bunx --bun oxlint`), so Bun and not `node` runs its bin     |
| is pnpm 12 (`@pnpm/exe`), which pnpm 10 switches to for `packageManager` or `engines.pnpm` | tRPC, vercel/ai                                     | `native: true` and any native tool; pnpm 10 links the platform binary into place ([Hard links](#hard-links)), and `deps: [pnpm]` keeps pnpm 12 from installing again before a script ([pnpm](#pnpm)) |

The Bun case needs builtin:glibc beside builtin:bun because Bun's builtin
carries only the libraries Bun links, and an addon may want more
(`librt.so.1`).

Measured with `iwci run` on ci-1 on create-t3-turbo at 8f945b7: sherif
1.13.0 (`lint:ws`) ran natively and found no issues in 2.6 s, and turbo
2.5.8 (`lint`) ran natively, planned its 12 tasks and ran each through
the environment's pnpm, its 3 builds passing. Its eslint tasks need
Node's built-in TypeScript stripping for `eslint.config.ts`, which Edge.js
does not have, as in a job without the sandbox; and `pnpm lint` itself
needs `node_modules/.bin`, which the pnpm installer does not write yet.
With a build that also links `node_modules/.bin`: TypeScript 7.1.0-beta's
`tsc --noEmit` on tRPC's `packages/client` (e57a644) ran natively and
passed in 36 s, oxlint 1.92.0 under Bun found nothing in its 50 files in
1.2 s, and vercel/ai's `pnpm test` (700089c) ran turbo natively and each
package's vitest through pnpm, with `managePackageManagerVersions: false`
so pnpm 10 did not switch to the pnpm 12 it pins.

### Install scripts

The runner's own install of `deps:` runs no package's install script:
the jobs are `wasm32`, and a script that builds or downloads a native
binary has nothing to build it for. With `install-scripts: true` at the
top of the pipeline, a workspace with a pnpm, npm or Bun install then runs
the scripts its package manager would have run, in a Linux
[virtual machine](#platforms), and every job starts from what they wrote:
generated code (`prisma generate`), patched files (`patch-package`), a
project's `prepare` build, and native addons for jobs in the native
sandbox.

```yaml
install-scripts: true
workspace:
  deps: [pnpm]
```

- **Only what the package manager would run.** pnpm 10 and later builds
  only what `allowBuilds` or `onlyBuiltDependencies` allows (from
  `pnpm-workspace.yaml` or `package.json`'s `pnpm` field;
  `dangerouslyAllowAllBuilds` allows the rest), and pnpm 9 everything but
  `neverBuiltDependencies`, by the project's `packageManager`. npm 12 runs
  what `allowScripts` in `package.json` allows, and a project without the
  field runs none on npm 12 (by `packageManager` or `devEngines`) and every
  package's otherwise, as npm 11 did. Bun runs `trustedDependencies`, or
  without it its own list of trusted packages (Bun 1.4.5's). The projects'
  own `preinstall`, `install`, `postinstall` and `prepare` scripts run too,
  workspace packages included. `ignore-scripts` (`.npmrc`, pnpm's
  `ignoreScripts`, `bunfig.toml`'s `install.ignoreScripts`) runs nothing,
  and pnpm's `ignoreDepScripts` only the projects'. A line on the run names
  the packages left out.
- **In the order the package managers run them**: each package after the
  packages it depends on, found as Node finds them, and the projects last.
  `install` is `node-gyp rebuild` for a package with a `binding.gyp` and
  neither `preinstall` nor `install`. Each script runs in its package's
  directory with npm's lifecycle variables (`npm_lifecycle_event`,
  `npm_package_name`, `INIT_CWD` and the rest), the `node_modules/.bin`
  directories above it on its `PATH`, and node-gyp building against the
  image's Node.js 24 headers, so nothing is downloaded for them.
- **No machine when there is nothing to run.** The plan is made on the
  runner from the installed tree, and a workspace whose packages have no
  script to run starts none.
- **One machine per workspace and commit**, with 4 GiB of memory, the
  network, no secrets and 30 minutes for every script together. What the
  scripts changed under the clone comes back and is written into the
  workspace before any job starts; a script that fails fails the jobs of
  that workspace, with its output.
- **Kept for the same commit.** What they wrote is kept with the
  repository's caches, under the commit, the workspace and the plan, so a
  retried run and another pipeline file of the same commit take it from
  there. A new commit runs them again: any
  script can read the commit's files (`prisma generate` reads the schema),
  so nothing narrower would be safe. A pull request's scripts write only
  to its own scope, as its `cache:` entries do.
- **A runner with machines takes the run.** A pipeline with
  `install-scripts: true` needs `linux` as a `platform: linux` job does, and
  the jobs of such a workspace stay on the runner that has the run. On a
  runner without machines, a workspace with scripts to run fails, saying
  so.
- Native addons are built for the machine, Linux on the runner's
  architecture with glibc and Node.js 24's ABI: they load in the native
  sandbox, not in an isolate.

### kubectl

`tools: [builtin:kubectl@1.37]` puts kubectl on an environment's `PATH`.
It is Kubernetes' own `cmd/kubectl` (1.37.2, `kubectl version` says so),
built by `builtins/kubectl/build.sh` with `env:go`'s toolchain, whose
WASIX patches give it sockets, and it reads the kubeconfig a
[lent connection](#connections-ssh-keys-and-resources) writes
(`KUBECONFIG`).

```yaml
deploy:
  using: env:bash@5
  tools: [builtin:kubectl@1.37]
  connections: [Production cluster]
  run: |
    kubectl get pods
    kubectl rollout restart deploy/web
    kubectl rollout status deploy/web --timeout=5m
```

What to know:

- **Exec credential plugins need their CLI.** A lent kubeconfig carries a
  short-lived token, so it needs none. One that runs `aws eks get-token`
  finds `aws` in `env:aws` (see [Cloud CLIs](#cloud-clis); kubectl running
  it is not tested yet); one that runs
  `gke-gcloud-auth-plugin`, `kubelogin` or `doctl` cannot log in, since a
  job has none of them.
- **The cluster's API must be public**, or reached through a public jump
  host: jobs reach public addresses only (see [Networking](#networking)).
- **No terminal.** A job has none, so `kubectl exec -it` and `kubectl
attach -it` run without a TTY, as from any CI. Three vendored packages
  that assume a terminal (`moby/term`, kubectl's `util` and `util/term`)
  get wasip1 files that say so, which is the whole change to kubectl's
  source; `build.sh` checks each file it touches.
- **It is a 128 MB module.** A runner compiles it once (`iwci serve` warms
  it), after which a command starts in a fraction of a second.
- Tested end to end (`builtins/test.sh bash kubectl`) against a small TLS
  API server on the job's own loopback (`builtins/kubectl/fake-apiserver.go`):
  version, discovery, `get`, `-o jsonpath`, `rollout restart`, a refused
  token, and a lent kubeconfig whose token is masked in the log. Streams
  that upgrade the connection (`exec`, `logs -f`, `port-forward`) are not
  tested yet.

### OpenSSH

`tools: [builtin:ssh@10.6]` puts OpenSSH's own `ssh` on an environment's
`PATH`; `scp`, `sftp`, `ssh-keygen` and `ssh-keyscan` are builtins of their
own, at the same version, and `scp` and `sftp` start `ssh`, so a job that
copies lists both. They are OpenSSH portable 10.6p2, built from its release
by `builtins/openssh/build.sh` for WASIX with OpenSSL 3.5.9, and read what a
[lent connection or SSH key](#connections-ssh-keys-and-resources) writes:
`~/.ssh/config`, the connection's `known_hosts` file and the key.

```yaml
deploy:
  using: env:bash@5
  tools: [builtin:ssh@10.6, builtin:scp@10.6]
  connections: [web-1] # a Host entry, its pinned host key, ProxyJump if any
  ssh-keys: [deploy]
  run: |
    scp dist/app.tar.gz web-1:/tmp/
    ssh web-1 'tar -xzf /tmp/app.tar.gz -C /srv/app && sudo systemctl restart app'
```

What to know:

- **Host keys are checked.** A host whose key is not in `known_hosts` fails
  ("Host key verification failed"), since there is no terminal to ask, and
  so does one whose key changed. A lent connection brings the key pinned
  for it in Infrawrench, as a `known_hosts` line its `Host` entry reads
  (`UserKnownHostsFile ~/.ssh/iw_<name>.known_hosts`); the app reads the
  key from the host when it lends it and lends nothing if the host offers
  another. For any other host, add its key to `~/.ssh/known_hosts` from a
  variable or the repository. `ssh-keyscan` is there, but trusting what it reads is trusting
  the network.
- **Every key type and algorithm OpenSSH has**, OpenSSL's included: Ed25519,
  RSA and ECDSA keys (user and host, and certificates), the ML-KEM,
  sntrup761, Curve25519 and NIST curve key exchanges, ChaCha20-Poly1305 and
  AES-GCM/CTR. No security keys (`sk-` types, there is no USB) and no
  compression (`-C` is accepted and changes nothing).
- **Keys are held to their modes, as on Linux.** A private key a job writes
  itself needs `chmod 600`, or ssh refuses it as "UNPROTECTED PRIVATE KEY
  FILE"; a lent one already is (see [File modes](#file-modes)). A private
  key file must end with a line feed.
- **ProxyJump and ProxyCommand work**, through the job's shell, as do `Match
exec` and `LocalCommand`. A jump host must be public, like any host a job
  reaches (see [Networking](#networking)).
- **Tunnels work**: `ssh -N -L 5432:db.internal:5432 bastion &` in a job's
  script, then `wait-for-port 5432`, reaches a database behind a bastion.
- **No terminal.** `ssh -t` says so and runs without one, as from any CI.
- **No background ssh.** WASIX built this way has no `fork()`, so OpenSSH
  starts its children with `posix_spawn()` (`openssh-spawn.patch`), and
  what can only fork fails with "Function not implemented": `ssh -f`,
  `ControlPersist`, `KnownHostsCommand`, `ssh-askpass`. A job has no Unix
  sockets, so no `ControlMaster` either. There is no `ssh-agent` (`-A`
  forwards nothing) and no `sshd`.
- Tested end to end (`builtins/test.sh bash openssh`) against small SSH
  servers on the job's own loopback (`builtins/openssh/sshd-fixture`), lent
  connections in the shape the `ssh` plugin lends them:
  commands with stdin and exit status, `scp` both ways and `sftp`, ProxyJump
  through a second server, a `-L` tunnel, RSA host and user keys, `ssh-keygen` and
  `ssh-keyscan`, and as failures a changed host key, an unknown host, a key
  without `chmod 600`, a refused connection and a connection the app did
  not lend. The lent key is printed and must come out masked. Remote (`-R`)
  and dynamic (`-D`) forwarding are not tested.

### GitHub CLI

`tools: [builtin:gh@2.104]` puts the GitHub CLI on an environment's
`PATH`. It is cli/cli's own `gh` (2.104.0, `gh --version` says so), built
by `builtins/gh/build.sh` with `env:go`'s toolchain, whose WASIX patches
give it sockets and child processes, and it reads the token a job is lent
(`GH_TOKEN`, `GH_REPO`; see [GitHub token](#github-token)).

```yaml
release:
  using: env:bash@5
  tools: [builtin:gh@2.104]
  github-token: { contents: write, pull-requests: write, issues: write }
  run: |
    gh release create "v$VERSION" --notes-file CHANGELOG.md dist/*.tgz
    gh pr create --head bump --base main --title "Bump to $VERSION" --body ""
    gh issue close 42 --comment "Released in v$VERSION"
    gh api "repos/$GH_REPO/releases/latest" --jq .tag_name
```

What to know:

- **It needs no checkout.** The clone's `.git` names no remote, so gh
  finds the repository in `GH_REPO`, which the lent token sets;
  `gh pr create`
  takes `--head` (a branch the job pushed) and `--base`.
- **No terminal, no prompts.** The package sets `GH_PROMPT_DISABLED`,
  so a command that would ask fails and says which flag it wants, as gh
  does in any CI. There is no clipboard (copying fails with a reason) and
  no browser.
- **No telemetry and no update checks**: the package sets
  `GH_TELEMETRY=disabled` and `GH_NO_UPDATE_NOTIFIER`, which a job's
  `env:` can change.
- **Certificates** are Mozilla's, in the package (`SSL_CERT_FILE`); Go's
  `wasip1` port looks in no default place.
- **Use the lent token.** `gh auth login`'s browser and device flows have
  nothing to open; `GH_TOKEN` is all gh needs. Two gh processes refreshing
  its configuration at once are not locked against each other (WASIX has
  no `flock`). Precompiled extensions are Linux or macOS binaries and do
  not run; only what the fixture below covers is tested.
- **Seven packages** (five vendored, two of gh's own) that assume a
  terminal, signals, a clipboard, file locks or process groups get wasip1
  files that say there are none (`builtins/gh/shims/`), which is the whole
  change to gh's source;
  `build.sh` checks each build line it changes.
- **It is a 73 MB module.** A runner compiles it once, after which a
  command starts in a fraction of a second.
- Tested end to end (`builtins/test.sh bash gh`) against a fake GitHub on
  the job's own loopback (`builtins/gh/fake-github.go`): an HTTPS proxy
  that answers for `github.com`, `api.github.com` and `uploads.github.com`
  with a CA the job trusts, so gh and Git run unchanged against "GitHub":
  `git push` of a branch and a tag with the lent Git configuration,
  `gh pr create/list/edit/view`, `gh issue create/edit/close/view`,
  `gh release create` with an asset, `gh api`, and as failures a token
  GitHub refuses, a job that asked for none, permissions the app refused,
  and a token that expired before the job started. The token is printed
  and must come out masked.

### Git

Every environment has Git 2.56.1 on `PATH`, built for WASIX from its
release by `builtins/environments/git/build.sh`: the real `git`, so
scripts get its exact behaviour and output, with its built-in commands,
the subcommands that are shell scripts (`git submodule`, `git merge -s
octopus`, `git mergetool`, `git filter-branch`, ...) and `git init`'s
templates.

```yaml
release-notes:
  using: env:bash@5
  env: { GIT_AUTHOR_NAME: ci, GIT_AUTHOR_EMAIL: ci@example.com }
  run: |
    git clone --depth=50 https://github.com/example/project.git /tmp/p
    git -C /tmp/p log --oneline v1.2.0..HEAD
```

What works:

- **Repositories a job makes or clones**: everything local (`init`, `add`,
  `commit`, `diff`, `log`, `status`, `show`, `rev-parse`, `ls-files`,
  `config`, `checkout`, `switch`, `branch`, `tag`, `merge`, `rebase`,
  `stash`, `worktree`, the plumbing), hooks, and Git run from Node's
  `child_process`, Python's `subprocess` or PHP.
- **Remotes**: a path or `file://` (fetch, push, `--depth`, a hook on the
  receiving end), and HTTP and HTTPS (`git-remote-https`, on libcurl 8.23.0
  and OpenSSL 3.5.9), over the job's [network](#networking), so not with
  `network: false`. Certificates are checked against Mozilla's CA bundle in
  the package (`/usr/share/git-core/ca-certificates.crt`); `GIT_SSL_CAINFO`
  names another. A token goes in the URL
  (`https://x-access-token:${TOKEN}@github.com/...`) or a credential helper
  such as `store` (with `HOME` set).

What to know:

- **Nobody answers a prompt.** A remote that asks for a user name or
  password (a private repository without a token, a mistyped URL on a host
  that answers 401) fails Git at once with "could not read Username ...:
  terminal prompts disabled" and status 128, because the runner sets
  `GIT_TERMINAL_PROMPT=0` for every job. A job that sets it back to `1`
  fails the same way, without that suffix: Git asks on `/dev/tty`, which a
  job has with nothing to read, as at a terminal that is closed. In older
  environments (before `bash` 5.1.20 and the others listed under
  [Tools and environments](#tools-and-environments)) Git's HTTP helper
  waited for the answer on the pipe from Git instead, until the job's
  timeout.
- **The checkout is a shallow repository.** Beside the commit's files the
  runner writes a `.git` holding the commit and every tree under it, with
  `shallow` marking the end of history and `HEAD` on the run's branch
  (detached on the commit for a pull request or another ref, as
  `actions/checkout` leaves one), and an index of every file. So
  `git ls-files`, `git rev-parse HEAD`, `git describe --always`,
  `git status` and Go's version stamping work in `/app`, and the clean
  checkout reads as clean. `git log` has the one commit, and the files'
  old contents are not there: `git diff` on a file the job changed, or
  `git show HEAD:<path>`, says the object is missing. Clone what a job
  needs for history. What git writes in `.git` stays in the job: it is
  never one of its `changes:`, and `hashFiles` does not read it.
- **No identity and no `HOME`.** A commit needs `user.name` and
  `user.email` (`-c`, `GIT_AUTHOR_*` and `GIT_COMMITTER_*`, or `git config`
  in the repository), and `git config --global` needs `HOME` set, which a
  job's environment does not have.
- **File modes are Git's to record**: `git init` sets `core.filemode`
  true, so `git add` records a file made executable as `100755`, and
  checkouts get their modes, executables included.
- **A status of 80 or more reads as 79** to the script that ran Git
  ([#1053](https://github.com/Infrawrench/Infrawrench/issues/1053)), so a
  fatal error (128) is 79 in `$?`; it is still a failure, and a job whose
  last command is Git ends with Git's own status.
- **Git makes no hard links**: it was built before the job's file system
  had them (`git-no-hard-links.patch`), so it renames object files into
  place and a clone from a path copies.
- **Not built**: the Perl and Python commands (`send-email`, `svn`, `p4`,
  `cvsimport`, ...), `git daemon`, `git http-backend`, `git imap-send`,
  `git shell`, the dumb HTTP protocol, the `ssh://` transport (there is
  no `ssh`), translations (messages are English) and `scalar`.

Git starts its own subcommands, hooks and the other end of a local remote
as child processes. It does that by forking, and the C library it is built
on (Edge.js's, with exception handling) has no `fork()`, so one patch
starts them with `posix_spawn()` instead; `build.sh` lists the three
patches and why. The package is 9 MB: Git's module is 3.6 MB and
`git-remote-https`'s, with OpenSSL, 4 MB.

### tar and OpenSSL

`env:bash@5` and `env:bash-node@24` have GNU tar 1.35, GNU gzip 1.14
(`gzip`, `gunzip`, `zcat`) and OpenSSL 3.5.9's `openssl`. tar and openssl
are built for WASIX here, with the toolchain Git is built with
(`builtins/environments/{tar,openssl}/build.sh`, sharing
`wasix-toolchain.sh`); gzip is Wasmer's build.

```yaml
package:
  using: env:bash@5
  run: |
    tar -czf /tmp/site.tgz -C dist .
    tar -xzOf /tmp/site.tgz ./index.html | head
    openssl req -x509 -newkey rsa:2048 -nodes -subj /CN=localhost \
      -keyout /tmp/key.pem -out /tmp/cert.pem
```

- **tar starts its compressor**: `-z`, `-j`, `-J`, `--use-compress-program`
  and recognising a compressed archive without one. tar forks for that, and
  the C library has no `fork()`, so one patch starts it with
  `posix_spawn()`, as Git's does; only gzip is in the environments, so
  `-j` and `-J` need `bzip2` or `xz` on `PATH` from somewhere else.
  What else tar forks for still fails: a remote archive (`host:file`),
  `--to-command`, `--info-script`, `--checkpoint-action=exec` and
  `--interactive`'s shell.
- **No owners restored**: a job's `TAR_OPTIONS` defaults to
  `--no-same-owner`, since extracting as root otherwise ended in "Cannot
  change ownership" for every entry, which WASIX cannot set.
- **openssl reads `/etc/ssl`**: `openssl.cnf` (OpenSSL's default
  configuration; `OPENSSL_CONF` points at it, which a job can change) and
  `cert.pem`, Mozilla's CA certificates, which `s_client` and `verify`
  check against by default. `s_client` reaches hosts over the job's
  [network](#networking), so not with `network: false`; a host name is
  looked up without `AI_ADDRCONFIG`, which needs a socket a job cannot
  open (`openssl-addrconfig.patch`).
- **openssl is built without** assembly (slower bulk crypto), engines and
  loadable modules, DTLS, AF_ALG, the console UI (no passphrase prompt:
  `-passin`, `-passout` and `-pass`), and fork() (no `ocsp -port` or
  `cmp -port` server and no `speed -multi`).

### pnpm

`deps: [pnpm]` installs a pnpm workspace's `node_modules` from
`pnpm-lock.yaml` in pnpm's isolated layout (`node_modules/.pnpm`, its
hoisting settings, `node_modules/.bin`), without running pnpm. It reads
lockfile formats 9 (pnpm 9 to 12) and 6 (pnpm 8), including:

- the two documents pnpm 11 and later write when a project pins pnpm
  (`devEngines.packageManager`, or `packageManager` naming pnpm 12) or has
  config dependencies: the project's lockfile is the last document, and the
  first (pnpm itself and the config dependencies) installs nothing;
- pnpm 12's registry revisions (`revision: N` in a resolution), fetched
  from `<registry>/<name>@<version>+r<N>` and checked against the hash of
  their uncompressed tar, and `settings.integrityTarget: tar`, under which
  every registry package and tarball (a git host's archive aside) is checked
  that way too, whether the registry serves a `.tgz` or a tar;
- directory dependencies (`file:` directories and injected workspace
  packages, `dependenciesMeta.injected` or `injectWorkspacePackages`), copied
  out of the repository as pnpm copies them: the files `files` names (minus
  its `!` entries) plus `package.json`, the `README`, the licence and the
  `main` file, or everything when there is no `files`, never `node_modules`
  or `.git`. `.npmignore` is not read, so such a package can get more files
  than pnpm gives it, never fewer. A file added to the directory reinstalls;
- patches (`patchedDependencies`), npm aliases, peers, `link:` workspace
  dependencies, tarballs by URL and `file:` tarballs.

Refused, saying so: git dependencies, tarballs without an integrity, and
`nodeLinker: hoisted` or `pnp`.

Jobs get `pnpm_config_verify_deps_before_run=false`, which a job's `env:`
can override. pnpm 11 and later check before `pnpm run` and `pnpm exec`
that `node_modules` is up to date, against the state their own install
records, and with none to read they installed everything again from the
registry, running the install scripts this install leaves out (tRPC's
pnpm 12 failed on tree-sitter's `node-gyp`). The install here is the
lockfile's, so there is nothing for the check to find; pnpm sets the same
variable for the scripts it starts.

### Bun

`deps: [bun]` installs a Bun project's `node_modules` from `bun.lock`, the
text lockfile Bun has written since 1.2, without running Bun:

```yaml
workspace:
  deps: [bun] # bun.lock at the root; `- bun: { dir: web }` for another

jobs:
  test:
    using: env:bash-node@24
    run: node --test
```

Bun itself is `tools: [builtin:bun@1.4]`, the official release run
natively in a gVisor sandbox beside the environment (see
[Native tools in a sandbox](#native-tools-in-a-sandbox)), on a runner
started with `--native-sandbox`:

```yaml
jobs:
  test:
    using: env:bash@5
    tools: [builtin:bun@1]
    memory: 8GiB
    run: |
      bun install --frozen-lockfile
      bun run lint
      bunx turbo run build test
```

`bun` and `bunx` are on the script's `PATH`; from Bun, the environment's
`bash`, `sh`, `node`, `git` and the rest are on its own, so `bun run` of a
package script, `Bun.spawn(["node", ...])` and `#!/usr/bin/env node` files
run them. Bun's JIT, `bun:sqlite`, `bun:ffi`, native addons and
`bun build --compile` work as they do anywhere, since the program is real.
The builtin is Bun 1.4.4 for `x86_64-linux` and `aarch64-linux` and
Ubuntu 24.04's C library (`libc`, `libm`, `libpthread`, `libdl`, `librt`,
`libutil`, `libresolv`, `libanl`, `libmvec`) and C++ runtime, every file
pinned by SHA-256 (`builtins/bun/build.sh`), published as `1.4.4.1`: the
first build, `1.4.4`, had only the libraries Bun itself links.
`builtin:bun@1`, `@1.4` and `@1.4.4` all take the newest rebuild, and
`@1.4.4.1` pins it; another version fails before the job starts, listing
the ones there are. A `packageManager: bun@...` in `package.json` does not
choose it.

What to know when a job runs Bun:

- **Install in the job, with Bun.** `bun install --frozen-lockfile` in the
  script installs what Bun installs on Linux: the native builds of packages
  that have them (turbo, oxlint, rolldown, esbuild, Next's SWC, each run
  natively in the sandbox), `node_modules/.bin`, and the install scripts Bun
  runs (the workspace's own, `trustedDependencies` and the packages Bun
  trusts by default). It fetches from the registry on every run unless a
  [job cache](#job-caches) keeps Bun's own cache,
  `cache: { key: "bun-${{ hashFiles('bun.lock') }}", paths: [/root/.bun/install/cache] }`.
  `deps: [{ bun: { native: true } }]` (below) is the other way: installed
  once per lockfile before the jobs, checked against its hashes and cached,
  with every package's `.bin` and, with `native: true`, the Linux builds
  beside the `wasm32` ones, so `bunx turbo`, `bun run lint` (oxlint) and
  `bun run build` work over it from `env:bash@5`. It runs no install
  scripts, and esbuild, Rollup and Lightning CSS are their WebAssembly
  builds there (esbuild-wasm under Bun: 131 ms for a bundle `bun install`'s
  native esbuild made in 15 ms). Use it when no install script matters;
  install in the job when one does or those three are hot. Without
  `native: true` it has none of the native packages (`bunx turbo`: "is
  not executable").
- **`env:bash@5` is the environment for a Bun project.** With no `node` in
  the environment, Bun stands in for it, as it does on a machine without
  Node: package scripts, `#!/usr/bin/env node` bins and install scripts run
  on Bun, against the Linux packages it installed. In `env:bash-node`,
  `node` is the environment's WASIX Node, whose `process.platform` is
  `wasi`, and Bun hands it every install script whatever `--bun` or
  `[run] bun = true` say: a `postinstall` that loads a native package fails
  (esbuild: "Unsupported platform: wasi wasm32 LE"; with a `native: true`
  dependency in the workspace, `node` reports the runner's `linux` and `x64`
  instead), and so does a `bun run`
  of a bin that does, unless it is `bun --bun run` or the project's
  `bunfig.toml` says `[run] bun = true` (a `~/.bunfig.toml` is not read for
  that). Bun makes its stand-in only for what it runs as a package script: a
  file it runs (`bun run ./scripts/build.mts`) that spawns `node` finds
  none, so give it one,
  `mkdir -p /tmp/bin && ln -s "$(command -v bun)" /tmp/bin/node` with
  `/tmp/bin` first on `PATH`. `env:bash@5` has no `npm` either, so a script
  that runs `npm pack` needs it some other way (`bunx npm@11 pack`).
- **The checkout is a shallow repository** (see [Git](#git)): `git ls-files`
  and `git status` work without setup.
- **Next.js** runs its dev server under Bun with Turbopack and its native
  SWC: `bun --bun next dev --turbopack &` compiles and answers the requests
  the rest of the script makes.

Without it, there is no `bun` in a job: `deps: [bun]` is for projects that
install with Bun and whose scripts run under Node. What a job gets is the
`node_modules` `bun install --frozen-lockfile` makes, in the layout Bun
would pick:

- **hoisted** for a single package: `bun.lock` records that tree itself
  (a package's key is its path in it), so every package is unpacked where
  its key says.
- **isolated** for a workspace whose lockfile says `"configVersion": 1`
  (new lockfiles since Bun 1.3.2): every package in
  `node_modules/.bun/<name>@<version>`, its dependencies symlinked beside
  it, each workspace's own dependencies linked into its `node_modules`,
  and a package with peer dependencies once per set of peers, in a
  directory with Bun's own hash of that set. `hoist`, `hoistPattern` and
  `publicHoistPattern` are read from `bunfig.toml`.
- `[install] linker = "hoisted"` or `"isolated"` in `bunfig.toml` decides
  it either way, as it does for Bun. `registry` and `scopes` are read from
  the same table (their URLs; a registry that needs a token is not
  reachable).

What it installs, each checked against the hash in `bun.lock`: registry
packages and `npm:` aliases, tarballs by URL or by a path in the
repository, and GitHub dependencies (the archive Bun hashed, from
`codeload.github.com`, so public repositories). Workspace packages and
`link:` dependencies are symlinks. `overrides` and catalogs are already
applied in the lockfile, and `patchedDependencies` patches are applied to
the packages they name. Optional dependencies are matched against the
job's platform as for pnpm (cpu `wasm32`, no operating system), so native
builds are left out and `wasm32` ones installed, and Rollup and esbuild
are installed as their WebAssembly builds, as for pnpm (see
[Tools and environments](#tools-and-environments)).

What it refuses, saying so:

| In the repository                         | Why, and what to do                                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `bun.lockb` and no `bun.lock`             | The binary lockfile is not read. `bun install --save-text-lockfile --frozen-lockfile --lockfile-only`, commit `bun.lock`. |
| a package with no integrity in `bun.lock` | Nothing to verify it against (GitHub dependencies locked by Bun 1.2). Run `bun install` with a current Bun.               |
| a git dependency that is not on GitHub    | It would need a clone, which no hash covers. Depend on a tarball or a GitHub repository.                                  |
| a `file:` directory dependency            | Bun copies the directory. Make it a workspace or a `link:` dependency.                                                    |
| a dependency with no entry in `bun.lock`  | The lockfile is behind `package.json`. Run `bun install` and commit it.                                                   |
| a `lockfileVersion` above 3               | Written by a Bun newer than this runner knows.                                                                            |

As for pnpm, each `node_modules` gets a `.bin` with the commands of the
packages in it (see [Tools and environments](#tools-and-environments)), and
no install script runs. A package in `trustedDependencies` that has one is named in a
warning on the run; Bun's built-in list of packages it trusts by default
is not consulted.

### npm

`deps: [npm]` installs an npm project's `node_modules` from
`package-lock.json` (or `npm-shrinkwrap.json`, which npm prefers), without
running npm:

```yaml
workspace:
  deps: [npm] # package-lock.json at the root; `- npm: { dir: web }` for another

jobs:
  test:
    using: env:bash-node@24
    run: npm test
```

What a job gets is the tree `npm ci` makes, `node_modules/.bin` included,
so `npm run lint` with `"lint": "eslint ."` finds `eslint`. A lockfile from npm 7 or later
records that tree itself, every package under the path it is installed at,
so each is unpacked where its entry says: a version that conflicts with
the hoisted one nested under the package that needs it
(`node_modules/a/node_modules/b`, or `packages/web/node_modules/b` for a
workspace's own copy), workspaces and `file:` directories as symlinks
(`node_modules/@acme/web -> ../../packages/web`), an `npm:` alias under the
alias's name, and a package another one bundles (`inBundle`) from that
package's own tarball. Dev dependencies are installed, as `npm ci` installs
them. Entries npm would prune (`extraneous`) are left out.

What it installs, each checked against the lockfile's `integrity`
(`sha512-`, or `sha1-` for packages old enough to have no other hash):
registry packages, tarballs by URL and tarballs in the repository
(`file:vendor/x.tgz`). `registry`, `@scope:registry` and
`replace-registry-host` are read from the project's `.npmrc`, so a
`resolved` URL on `registry.npmjs.org` comes from the configured registry,
as npm does it (a registry that needs a token is not reachable).

Optional dependencies are matched against the job's platform as for pnpm
(cpu `wasm32`, no operating system): an optional package whose `os`,
`cpu` or `libc` rule it out is skipped together with what npm calls its
optional set, the packages that need it without being optional about it
and what only they depend on. A package that is not optional is installed
whatever its platform fields say, as inert files: real npm stops there
with `EBADPLATFORM` (`systeminformation`, for one, lists every operating
system but `wasi`), which is why `npm ci` in a job fails and `deps: [npm]`
does not. Rollup 4, esbuild and Lightning CSS from the registry are
installed as their WebAssembly builds, as for pnpm (see
[Tools and environments](#tools-and-environments)).

Each `node_modules` gets the `.bin` npm links into it: the commands of
every package in it (nested and bundled packages in theirs, a workspace's
own dependencies in the workspace's), and, beside a workspace's or a
`file:` directory's link, that project's commands through the link
(`node_modules/.bin/tool -> ../@acme/tool/cli.js`). The project's own
`bin` is not linked. When two packages in one `node_modules` name the same
command, the first to link it keeps it, as with npm: packages before
workspaces, each in npm's path order. A command whose file the package
does not have is left out.

What it refuses, saying so:

| In the repository                                 | Why, and what to do                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| a `lockfileVersion` 1 lockfile (npm 5 and 6)      | It does not record the tree. Run `npm install --lockfile-version 3` with npm 7 or later and commit it. |
| a `lockfileVersion` above 3                       | Written by an npm newer than this runner knows.                                                        |
| a `package.json` dependency the lockfile lacks    | The lockfile is behind, which `npm ci` refuses too. Run `npm install` and commit it.                   |
| a git dependency                                  | The lockfile pins a commit but no hash of what npm builds from it. Publish it, or depend on a tarball. |
| a directory installed as a copy (`install-links`) | Drop `install-links`, so npm links it, or make it a workspace.                                         |
| a remote tarball with no `integrity`              | Nothing to verify it against. Run `npm install` and commit the lockfile.                               |

Not done: npm's hidden lockfile (`node_modules/.package-lock.json`), and
no install script runs; a warning on the run names the packages `npm ci`
would have run one for. `engines` is not checked.

### Python

`env:python@3.13` is CPython 3.13.15 built for WASIX, with pip, beside the
tools of `env:bash@5`. It is Wasmer's `python/python` 3.13.20 (the package's
version is Wasmer's own), which loads compiled extension modules at run
time, with file locks put in (`builtins/environments/python/build.sh`):
`fcntl.flock` and `fcntl.lockf` lock between a job's processes, as on Linux
(#1216; before, they failed with "Function not implemented"). `python`,
`python3` and `pip` are commands, and the console scripts pip installs
(`pytest`) are on `PATH`.

```yaml
test:
  using: env:python@3.13
  run: |
    pip install -r requirements.txt
    pytest
```

What `pip install` can install:

- **Pure Python packages** from PyPI, wheels and source distributions
  alike (`requests`, `pytest`, `docopt` from its sdist).
- **Packages with compiled code that Wasmer's WASIX wheel index has**
  (`https://python-registry.wasix.org/simple/`, about 220 projects with
  `wasix_wasm32` wheels: numpy, pandas, scipy, pydantic-core,
  cryptography, lxml, psycopg-binary, grpcio, duckdb, ...). pip looks there
  as well as on PyPI.

What it cannot:

- **Build native code from source.** A job has no C compiler, so a package
  with a C, C++ or Rust extension that the WASIX index lacks fails to
  install.
- **Run pipx.** pipx starts pip with `start_new_session=True`, and
  CPython's `subprocess` on WASIX refuses that ("start_new_session is not
  supported on wasix"), so `pipx install` and `pipx run` fail. Use one of
  the ways below.

Packages install into the interpreter itself by default, which is the
job's own copy. To keep a set apart:

- **The user site**: `pip install --user <package>` installs into
  `/root/.local` (`PYTHONUSERBASE`), and its commands are on `PATH`
  (`/root/.local/bin`, first).
- **A directory**: `pip install --target <dir> <package>`, then
  `PYTHONPATH=<dir>`.
- **A virtual environment of copies**: `python -m venv --copies .venv`
  works, with pip in it, and its `activate` script (#1310; before, venv's
  ensurepip ran as the base interpreter, which kept pip out of the venv,
  so it had to be followed by `.venv/bin/python -m ensurepip`). After
  `activate`, a bare `python` or `python3` is the venv's, and
  `python -m pip install` installs into it (#1334; before, the interpreter
  bash started by that name could not find itself on `PATH` and ran as the
  base one). Without
  `--copies` it fails: venv links the interpreter, and a command run
  through a symbolic link fails here (#1199). virtualenv works as well
  (`pip install virtualenv`, then `virtualenv .venv`).

pip and the tools it installs need these defaults, which the environment
sets and a job's `env:` can override:

| Variable                        | Value                                       | Why                                                                                                                                                                     |
| ------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PYTHONUSERBASE`                | `/root/.local`                              | CPython on WASIX has no user site without it, so `pip install --user` refused ("User site-packages are disabled"). Its commands are first on `PATH`.                    |
| `_PYTHON_HOST_PLATFORM`         | `wasix-wasm32`                              | The interpreter reports its platform as `wasi_0_0_0_wasm32`, under which pip takes none of the `wasix_wasm32` wheels and tries to build numpy and the like from source. |
| `PIP_EXTRA_INDEX_URL`           | `https://python-registry.wasix.org/simple/` | The WASIX wheel index, next to PyPI.                                                                                                                                    |
| `PIP_PREFER_BINARY`             | `1`                                         | Otherwise pip takes a newer sdist on PyPI over the index's wheel of the previous release, and fails to build it.                                                        |
| `PIP_BREAK_SYSTEM_PACKAGES`     | `1`                                         | The interpreter is marked externally managed; installing into it is what a job wants.                                                                                   |
| `PIP_ROOT_USER_ACTION`          | `ignore`                                    | A job runs as root, which pip warns about on every install.                                                                                                             |
| `PIP_DISABLE_PIP_VERSION_CHECK` | `1`                                         | No request to PyPI for pip's own newest version.                                                                                                                        |
| `PYTEST_ADDOPTS`                | `-p no:faulthandler`                        | pytest's faulthandler plugin cannot start ("Value too large for data type"). pytest adds this to a repository's own `addopts`; a job that sets its own must keep it.    |

`pip install` downloads when the job runs, over the job's
[network](#networking), checked only as far as pip checks (its
`--require-hashes`), and every job downloads its packages again.
`deps: [pip]` installs a lock before the job instead, the way the pnpm, Go
and Cargo installers do
([#1015](https://github.com/Infrawrench/Infrawrench/issues/1015)):

```yaml
workspace:
  deps:
    - pip # pylock.toml, else requirements.txt, at the root
    - pip: { dir: service, file: requirements/ci.txt }
jobs:
  test:
    using: env:python@3.13
    network: false # nothing to download
    run: python -m pytest
```

The lock is a requirements file whose every entry is pinned with `==` and
carries `--hash=sha256:` lines (`pip-compile --generate-hashes`, `uv pip
compile --generate-hashes`, `poetry export`), or a PEP 751 `pylock.toml`
(`pip lock`, `uv export --format pylock.toml`). `uv.lock` and `poetry.lock`
go through those exporters: each is its resolver's whole graph for every
platform, and the exported file is where the WASIX wheels come in (below).
What the installer does with it:

- **Markers.** Each entry's markers are evaluated for `env:python`
  (CPython 3.13.15, `sys_platform` `wasix`, `platform_system` `wasi`,
  `platform_machine` `wasm32`) and the entries that do not hold are left
  out, as pip would leave them out there.
- **Which file.** A requirements entry's files are looked up on the file's
  own `--index-url` and `--extra-index-url`, then on PyPI and
  `https://python-registry.wasix.org/simple/`; a `pylock.toml` names its
  files itself. Only a file whose SHA-256 the lock lists is a candidate,
  so an index is trusted for where to look and nothing else. Of the
  candidates, the wheel whose tags suit CPython 3.13 on `wasix_wasm32`
  best is taken, ranked as pip ranks them: a WASIX build, then pure
  Python. A wheel only for other platforms, or only a source distribution,
  is refused with the files it found: a job cannot build one.
- **Verified, then installed.** The wheel is checked against its hash
  before anything is unpacked, then installed as pip installs it, without
  running pip: its files in the site directory and its `.data` schemes
  where they belong, a script for each console entry point, `INSTALLER`,
  and a `RECORD` of where everything went. Nothing runs at install time.
- **Missing dependencies** an installed distribution declares
  (`Requires-Dist`, markers evaluated) and the lock does not install are
  reported as warnings, since only the lock decides what is installed.

Packages go into the interpreter's user site: the job gets
`PYTHONUSERBASE=/root/.local`, so they are in
`/root/.local/lib/python3.13/site-packages` with their `.pth` files read,
and `/root/.local/bin` (the console scripts) goes first on `PATH`. `pip
list` in the job shows them. The install is cached like the others (see
[Caching](#caching)).

**WASIX wheels in a lock.** A package with compiled code needs its WASIX
build's hash in the lock, and a lock made on a laptop does not have it:
Wasmer's index publishes its builds under a local version
(`numpy 2.5.1+wasix.3`), and `pip-compile --generate-hashes
--extra-index-url https://python-registry.wasix.org/simple/` hashes only
the files of the version it resolved for the laptop (`2.5.1`, PyPI's). The
simplest lock is one made where the job runs, with `pip lock` (pip 26.2 in
`env:python`), which picks the files for that interpreter and records
them, the WASIX wheel included:

```yaml
lock:
  using: env:python@3.13
  run: |
    pip lock -r requirements.in -o pylock.toml
    cat pylock.toml # commit what it prints
```

A requirements file works as well when the WASIX wheel's hash is added to
its entry by hand: `==2.5.1` matches `2.5.1+wasix.3`, and the index lists
each file's SHA-256 (`https://python-registry.wasix.org/simple/numpy/`).
A lock without a WASIX build for such a package fails the install, naming
the wheels it found.

`python -c` (multi-line included), `python - <<EOF` and a script piped to
`python` work, and so does pytest-xdist (`pytest -n auto`), whose workers
import compiled modules while a thread of theirs waits on a pipe; that
import used to wait for the thread for good (vendor/README.md). `-n auto`
starts as many workers as the job has CPUs (`cpus:`, or one without; see
[Limits](#limits)), with psutil installed or not: psutil reads the cores
from the job's `/proc/cpuinfo`.

### Cloud CLIs

`env:aws@1.46`, `env:az@2.92` and `env:gcloud@593` are `env:python@3.13`
with a cloud provider's CLI installed beside it: the AWS CLI 1.46.3, the
Azure CLI 2.92.0, and the Google Cloud CLI 593.0.0 (`gcloud` and `bq`).
Lend the job a connection and the CLI is signed in:

```yaml
deploy:
  using: env:aws@1.46
  connections: [Production AWS]
  tools: [builtin:kubectl@1.37]
  run: |
    aws s3 sync dist/ s3://my-site --delete
    aws cloudformation deploy --template-file stack.yml --stack-name web
    aws eks update-kubeconfig --name prod
    kubectl rollout restart deploy/web # its kubeconfig runs `aws eks get-token`
```

What a lent connection gives each CLI (the AWS, GCP and Azure plugins'
`lendCiCredential`; see [Connections](#connections-ssh-keys-and-resources)):

| CLI      | Lent as                                                                                                                                                                                                                                                                                                                                                                                |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aws`    | STS session credentials, minted per run from the connection's access key (never the key): `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_REGION` and `AWS_DEFAULT_REGION`, and a profile named after the connection in `~/.aws/credentials` (`--profile` with two lent).                                                                                      |
| `gcloud` | An access token for the service account (never its key) in a file `CLOUDSDK_AUTH_ACCESS_TOKEN_FILE` names, which gcloud uses in place of any account, with the project in `CLOUDSDK_CORE_PROJECT`; `GOOGLE_OAUTH_ACCESS_TOKEN` for Terraform. An hour, or the run's length where the organization allows longer tokens.                                                                |
| `az`     | The service principal: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_SUBSCRIPTION_ID` (and `ARM_*`). The Azure CLI reads none of these itself, so the first `az` command of a job that has them and is signed in to nothing runs `az login --service-principal` with them and `az account set` with the subscription; `az login` in the script does it yourself. |

Each environment sets what its CLI needs to run unattended, which a job's
`env:` can override:

| Variable                                           | Value              | Why                                                                                                                        |
| -------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `AWS_PAGER`                                        | empty              | No pager: output goes to the log.                                                                                          |
| `AWS_EC2_METADATA_DISABLED`                        | `true`             | The CLI never asks the instance metadata service for credentials or a region; a job cannot reach it, and would wait on it. |
| `CLOUDSDK_CORE_DISABLE_PROMPTS`                    | `1`                | No prompts: nobody answers one.                                                                                            |
| `CLOUDSDK_CORE_CHECK_GCE_METADATA`, `NO_GCE_CHECK` | `false`, `True`    | gcloud's and Google's auth libraries' metadata server probes, off for the same reason.                                     |
| `CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK`  | `true`             | No check for a newer gcloud, which this one cannot install.                                                                |
| `CLOUDSDK_PYTHON`                                  | `/usr/bin/python3` | The environment's CPython, for what gcloud starts.                                                                         |
| `AZURE_CORE_COLLECT_TELEMETRY`                     | `no`               | The Azure CLI uploads usage data from a process it leaves behind.                                                          |
| `AZURE_CORE_SURVEY_MESSAGE`, `AZURE_CORE_NO_COLOR` | `no`, `true`       | No survey prompt, and plain text in the log.                                                                               |

What to know:

- **Each CLI is apart from the job's packages.** `aws`, `az`, `gcloud` and
  `bq` run on the environment's CPython with `-E -s -S`, from their own
  directories under `/opt`, so what a job installs with `pip` (an older
  `urllib3`, a `PYTHONPATH`) does not change them, and they do not appear in
  `pip list`. pip is there for the job's own packages, as in `env:python`.
- **The AWS CLI is version 1.** Version 2 cannot start without `awscrt`,
  the AWS Common Runtime's C libraries, which it imports in its core
  (credentials, checksums, logging) rather than only for the CRT transfer
  client. No WASIX build of `awscrt` exists (not on Wasmer's index, nor in
  Wasmer's build recipes), and making one means building the AWS C
  libraries (`aws-c-io`'s event loop, s2n-tls and AWS-LC, or OpenSSL) as a
  WASIX extension module for this interpreter. Version 1 is in maintenance
  mode until July 2027: no new services or APIs, security fixes only. Its
  commands are version 2's for everything below: `sts`, `s3` and `s3api`,
  `ecr get-login-password`, `cloudformation deploy`, `lambda
update-function-code`, `eks update-kubeconfig` and `eks get-token`.
- **gcloud has no gsutil and no components.** gsutil is left out (`gcloud
storage` does what it did) and so is everything native: the component
  manager cannot install anything here, `gke-gcloud-auth-plugin` included,
  so a kubeconfig from `gcloud container clusters get-credentials` cannot
  log in. Write one with a token instead (`gcloud auth print-access-token`).
- **Azure CLI extensions** (`az extension add`) are not tested: pure
  Python ones should install into the job, and ones with compiled code
  need a WASIX build on Wasmer's index, as with pip.
- **Startup.** A job's first CLI command took 3 to 4 s on ci-1 (x86_64),
  most of it CPython's own start (`python -c 0`, a job's first, 2.3 s), and
  later ones 0.2 to 0.6 s (`az version` 0.16 s, `gcloud version` 0.4 s,
  `aws sts get-caller-identity` 0.6 s). The packages ship no bytecode,
  which would double them past the store's 256 MiB per file; a job
  compiles what it imports into its own copy as it goes.
- Tested end to end (`builtins/test.sh aws az gcloud`) against a fake of
  the calls (`environments/cloud-clis/fake-cloud.py`) on the job's
  loopback, in jobs with no network, with each connection lent as the app
  lends it and its secrets masked in the report: every AWS command above, a
  refused session and no credentials at all; `gcloud projects describe`,
  `gcloud storage ls` and a refused token; and the Azure CLI signing itself
  in over HTTPS, `az group list`, `az account show` and a refused secret.

Each CLI is installed by `environments/cloud-clis/build.sh` and pinned by
hash in `environments/build.sh`. The AWS and Azure CLIs come from a lock of
every distribution with its SHA-256 (`<tool>/requirements.lock`, made by
`cloud-clis/lock.sh` with pip inside env:python's own interpreter, so
markers read `sys_platform` `wasix` and compiled projects are WASIX wheels:
`cryptography`, `cffi`, `PyNaCl`, `bcrypt`, `psutil`, `PyYAML`); gcloud is
Google's versioned archive, pinned by hash. To move a CLI to a new
release, change its version, run `lock.sh`, `build.sh` and the tests, and
pin the new hashes.

### PHP

`env:php@8.1`, `@8.2`, `@8.3`, `@8.4` and `@8.5` are PHP 8.1.34, 8.2.35,
8.3.36, 8.4.27 and 8.5.12, from Wasmer's `phpix` packages (0.3.1), beside
the tools of `env:bash@5` and Composer 2.11.2:

```yaml
test:
  using: env:php@8.4
  run: |
    composer install
    vendor/bin/phpunit
```

Every version has the same extensions, `bcmath ctype curl date dom exif
fileinfo filter ftp gd hash iconv igbinary imagick intl json libxml
mbstring mysqli mysqlnd openssl pcre PDO pdo_mysql pdo_pgsql pdo_sqlite
pgsql Phar posix Reflection session SimpleXML soap sodium SPL sqlite3
standard tokenizer xml xmlreader xmlwriter zip zlib` and OPcache, plus the
ones PHP itself added since 8.1: `random` from 8.2, `lexbor` and `uri` in
8.5. There is no Xdebug or PCOV, so no code coverage, and no JIT.

phpix is not php-cli: it is a server and script runner of Wasmer's that
embeds PHP. The environment's own `php` (`builtins/environments/php-cli`,
first on `PATH`, ahead of phpix's) makes up the differences a pipeline
meets:

- **The working directory.** phpix changes into a script's own directory
  before running it, and ignores its `-C`, so `php vendor/bin/phpunit`
  looked for `phpunit.xml` in `vendor/bin` and Composer for
  `composer.json` beside its phar. `php` changes back to where it was
  started (a file prepended to the script), so scripts, `vendor/bin/*` and
  `composer` work in the job's directory, with no `--working-dir`.
- **`PHP_BINARY`** is that `php`, so a PHP that Composer (`@php`, scripts)
  or PHPUnit starts behaves the same.
- **`php -m` and `php -l`**, which phpix does not have, when they come
  first. `-l` checks syntax with PHP's parser, so errors only the compiler
  finds (a function declared twice) pass.

What still differs from php-cli:

- Of php-cli's options only `-r`, `-f`, `-d`, `-c`, `-n`, `-v`, `-h` and
  `-S` (a server) work, plus `-m` and `-l` above: no `-i` (`phpinfo()`
  prints HTML), `-a`, `-s` or `-w`, and no script on standard input.
- A fatal error (an uncaught exception) exits with 79, not 255.
- `mail()` fails: sendmail has no backend.
- A repository's own `auto_prepend_file` is replaced by the environment's.
- Composer has no `unzip` or `7z`: it unpacks archives with the zip
  extension (and says so). [Git](#git) is there, but a package installed
  from source, which needs it, has not been tried.

The environment sets `PATH` (php-cli first), `COMPOSER_ALLOW_SUPERUSER=1`
(a job runs as root, which Composer warns about on every command) and
`COMPOSER_NO_INTERACTION=1` (nobody answers, and every descriptor reads as
a terminal, [#1008](https://github.com/Infrawrench/Infrawrench/issues/1008)).

`composer install` downloads from Packagist when the job runs, over the
job's network, checked only as far as Composer checks. `deps: [composer]`
installs `composer.lock` before the job instead
([#1015](https://github.com/Infrawrench/Infrawrench/issues/1015)):

```yaml
workspace:
  deps: [composer] # composer.lock at the root; `- composer: { dir: api }` for another
jobs:
  test:
    using: env:php@8.4
    network: false
    run: vendor/bin/phpunit
```

What is verified, package by package:

- **A dist with a `shasum`** (a private repository, Satis) is downloaded
  and checked against that SHA-1 before it is unpacked.
- **A dist without one**, which is nearly every package on Packagist (the
  lock points at a GitHub archive and records `"shasum": ""`), is
  installed from the commit the lock names in `source.reference`: the
  runner fetches that commit from `source.url` (https only, without
  credentials) into its git cache, and git's object ids tie every byte of
  the tree to the commit id. The tree is laid out as the archive would
  have it (GitHub makes it with `git archive`): what the package's
  `.gitattributes` mark `export-ignore` is left out. `export-subst` is not
  applied, so a file that uses it keeps its placeholder.
- **A `path` package**, a directory of the repository, is linked from
  `vendor/`, as Composer links it.
- **Anything else is refused**: a dist without a hash whose source is not
  a git commit (a branch, an `hg` or `svn` source, a non-https URL), and
  `target-dir`.

Then it writes what `composer install` writes: `vendor/bin` with
Composer's own proxies, `vendor/composer/installed.json` and
`installed.php`, Composer's `ClassLoader` and `InstalledVersions` (from
Composer 2.11.2, MIT, the environment's version), and the autoloader:
PSR-0, PSR-4, the class map (Composer's way of finding classes, over each
`classmap` path less `exclude-from-classmap`) and `files`, for every
package and the root's `autoload` and `autoload-dev`. The autoloader is
written on every run rather than cached with the packages, since a root
`classmap` scans the repository's own files. Dev packages are installed,
as `composer install` installs them by default. Plugins and scripts do not
run (as with `--no-plugins --no-scripts`), so a package a plugin would put
elsewhere (`composer/installers`) stays in `vendor/`, and there is no
`platform_check.php`.

**Where it comes from.** phpix is libphp from `wasix-org/php` (MIT) inside
a host program of Wasmer's whose source is not public, and the OpenSSL and
curl built into it report development versions (OpenSSL 3.2.0-dev, curl
8.4.0-DEV). The packages are pinned by hash, so nothing changes under a
pin, but what is inside them can only be checked by running it. Composer's
phar is pinned by the SHA-256 getcomposer.org publishes.

### Ruby gems

`bundle install` downloads from rubygems.org when the job runs, over the
job's [network](#networking), and compiles native extensions with a
compiler a job does not have. `deps: [bundler]` installs `Gemfile.lock`
before the job instead, the way the pip and Composer installers do:

```yaml
workspace:
  deps:
    - bundler # Gemfile.lock at the root
    - bundler: { dir: api, ruby: "3.4", without-extensions: [redcarpet] }
jobs:
  test:
    using: env:ruby@4.0
    network: false # nothing to download
    run: bundle exec rspec
```

What the lock must say, and what is checked:

- **Checksums.** Every gem from a gem server is checked against the
  SHA-256 in the lock's `CHECKSUMS` section before anything is unpacked.
  Bundler 2.6 and later write that section for a new lock; an older lock
  gets it with `bundle lock --add-checksums`. A gem without one refuses the
  install, naming it. Only https gem servers are fetched, without
  credentials.
- **The `ruby` platform.** No gem publishes a build for the WebAssembly
  Ruby a job runs, so each gem's `ruby` build (its source) is installed,
  and the lock must list `ruby` under `PLATFORMS` with a `ruby` build of
  every gem. The lock `rails new` writes lists only machine platforms
  (`x86_64-linux`, `arm64-darwin`, ...) and, for nokogiri, sqlite3, ffi
  and prism, only their builds for those.
  `bundle lock --add-platform ruby` adds the platform and each gem's
  source build, with its checksum. Bundler in the job refuses a lock
  without its platform too. Run it on its own: Bundler 4.0.3 given
  `--add-checksums --add-platform ruby` in one command adds the platform
  without the builds, which the install refuses, naming the gems;
  `bundle lock --remove-platform ruby` and then `--add-platform ruby`
  mends such a lock.
- **`GIT` sources** are fetched by the commit the lock's `revision` names
  (https only, without credentials) into the runner's git cache, as
  Composer packages are, so git's object ids tie every byte to the commit,
  and checked out where Bundler looks (`bundler/gems/<repo>-<rev>/`).
  `submodules: true` is refused. Bundler evaluates such a gem's gemspec
  when the bundle loads, as it does after `bundle install`; one that shells
  out to `git ls-files` needs `git` in the job.
- **`PATH` sources** are directories of the repository and need nothing
  installed.
- **Missing dependencies** a gem declares and the lock does not install
  are reported as warnings.

Each gem is installed where `bundle install` puts it with
`BUNDLE_PATH=vendor/bundle`, without running Ruby: its files under
`vendor/bundle/ruby/<version>/gems/`, its specification (the Ruby
RubyGems writes, from the gem's metadata) under `specifications/`, and RubyGems' wrapper for each executable under
`bin/`, which `bundle exec` puts on `PATH`. Nothing in a gem runs at
install time. The job gets `BUNDLE_PATH=vendor/bundle`, which Bundler reads
relative to the Gemfile's directory, so one value serves every Gemfile,
and `BUNDLE_FROZEN=true`, so it never resolves or reaches a gem server.
Nothing writes `.bundle/config`; a committed one that sets another
`BUNDLE_PATH` wins over the job's, and the install warns. The install is
cached like the others (see [Caching](#caching)).

**Which Ruby.** Gems are installed for Ruby 3.4 or 4.0, which decides the
directory (`ruby/3.4.0`, `ruby/4.0.0`) and the extension directory below.
The Ruby is `ruby:` when the pipeline names one, else the lock's
`RUBY VERSION` (written when the Gemfile has a `ruby` line), else
`.ruby-version`, else 4.0. A `ruby:` that disagrees with the lock's
`RUBY VERSION` is refused, since Bundler in the job would refuse it.

**Native extensions.** A gem with a C extension (`extensions:` in its
gemspec) cannot be compiled before a job (the installer runs no gem's
code), and a job has no compiler. Its extension comes from the runner's
builds instead: `builtins/environments/ruby/gems/` builds the extensions of
the gem versions [Rails](#rails) lists for each Ruby, as WASIX side modules
the way [Ruby](#ruby) says to build one, into one archive per Ruby that
the runner pins by SHA-256 (`crates/iwci/src/gem_builds.rs`) and reads from
its store. The installer puts a gem's build in its extension directory
(`extensions/wasm32-wasi/<api>/<gem>-<version>/`), where RubyGems looks for
it, with the `gem.build_complete` marker that makes Bundler count the gem
as installed, and the install is cached with the archive's digest in its
key.

A gem with an extension and no build of that version for the job's Ruby
stops the install before the job, naming the gem and the versions there
are builds of:

```text
bundler in /app: nokogiri-1.19.6: has a native extension (ext/nokogiri/extconf.rb), which a job cannot compile, and there are builds for Ruby 4.0 of nokogiri 1.19.7; lock one of those (`gem "nokogiri", "1.19.7"` in the Gemfile, then `bundle lock`). If the job never loads it, list nokogiri in this install's `without-extensions` to install it without (README.md, "Ruby gems")
```

Failing there, rather than installing the gem without its compiled part,
keeps the failure where it is caused: otherwise the bundle would load and
the first test to require the gem would fail with a `LoadError`, possibly
far into the run. A gem the jobs never load is listed in
`without-extensions`, and is installed with its Ruby files and the marker
only, so requiring its compiled part raises a `LoadError`: a Markdown
renderer that only a release script uses, say. A name there that has a
build gets the build, and a name the lock does not install, or one without
an extension, is a warning.

**The job's environment.** Besides `BUNDLE_PATH` and `BUNDLE_FROZEN`, a
lock that installs Rails (`activesupport`) gets `PARALLEL_WORKERS=1`; see
[Rails](#rails).

### Rails

A Rails app's tests run with `deps: [bundler]` and `bin/rails test`, with
no network in the job:

```yaml
workspace:
  deps: [bundler]
jobs:
  test:
    using: env:ruby@4.0
    network: false
    run: bin/rails test
```

`builtins/test.sh`'s `ruby@*/rails-passes` runs the tests of a `rails new`
app (Rails 8.1, SQLite, minitest; `builtins/environments/ruby/apps/rails`)
that way, and `rails-fails` the same app with a test that must fail. The
app is `rails new`'s with two lines changed in its Gemfile, both below:
selenium-webdriver is `require: false`, and tzinfo-data is on every
platform (then `bundle lock`, which adds it).

What works:

- **The default stack's native gems**, each with its extension built for
  the job's Ruby (the table below): SQLite through `sqlite3`, HTML and
  `assert_select` through `nokogiri`, bootsnap's cache, and the rest of a
  `rails new` lock, which the Rails job loads one by one and checks each
  came from the runner's build.
- **Models, fixtures, controller and integration tests** against the
  app's SQLite database in `storage/`, which `bin/rails test` prepares from
  `db/schema.rb`.
- **PostgreSQL through `pg`**, against `env:postgres@18` as a
  [service](#background-services) (`builtins/test.sh`'s `databases-passes`
  queries one, and `databases-fails` gets PostgreSQL's error for a missing
  table). pglite serves one connection at a time, so a test suite holds
  one; `pglite-server` serves more.
- **mysql2 and trilogy over TLS** to a server that asks for it: trilogy
  with OpenSSL, mysql2 with MariaDB Connector/C, which checks the server's
  certificate and name against `sslca:` (`databases-tls-passes`, against a
  stand-in that speaks only the handshake and ping).
- **Tests run in one process.** Rails runs a suite of more than 50 tests in
  forked workers, one per processor (the `parallelize` line in
  `test_helper.rb`), and a job's Ruby has no `fork`. The installer sets `PARALLEL_WORKERS=1` in the jobs' environment
  when the lock installs Rails (`activesupport`), which turns the workers
  off; a job's own `env:` wins over it, so a suite that wants workers can
  run them as threads, `parallelize(workers: 4, with: :threads)` with
  `PARALLEL_WORKERS: 4`.
- **bootsnap** caches compiled Ruby under `tmp/cache`, which is the job's
  and goes when it ends. Spring, which `rails new` stopped adding in 7.1,
  forks its server and does not run; `DISABLE_SPRING=1` in an older app.

What does not:

- **System tests** (`test/system`, Capybara with Selenium) drive a browser,
  which a job does not have. Run `bin/rails test:system` as a
  [cloud job](#cloud-jobs).
- **No zoneinfo.** A job has no `/usr/share/zoneinfo`, so Active Support's
  time zones need the tzinfo-data gem, as on Windows: `rails new` adds it
  for `platforms: %i[ windows jruby ]` only, and Rails fails at boot with
  "tzinfo-data is not present". Drop the `platforms:` and lock again
  (`bundle lock`).
- **selenium-webdriver raises when it is loaded** ("unknown os: wasix": it
  knows Windows, macOS, Linux and the BSDs by `RbConfig::CONFIG["host_os"]`),
  and `rails new` puts it in the Gemfile's `test` group, which
  `Bundler.require` loads before any test runs. Give it `require: false`,
  which changes nothing for system tests on a developer's machine
  (Capybara requires it when a system test drives a browser).
- **puma and nio4r load, and a server is not tested.** puma's cluster mode
  forks and cannot run; single mode starts threads, but stopping it with a
  signal while its main thread waits on its socket ends the process at once
  rather than gracefully ([Ruby](#ruby), signals). puma is built without
  TLS.
- **ffi has no libraries to call but the C library.** Active Storage loads
  ffi at boot (through ruby-vips), and `ffi_lib` failing to find libvips is
  the `LoadError` it expects, so the app boots. `attach_function` works,
  with callbacks into Ruby (`builtins/test.sh` sorts with the C library's
  `qsort` and a Ruby comparison), but a job has no libvips, ImageMagick or
  other shared library for it to load, and ffi has no `types.conf` for
  this platform, so typedefs such as `:size_t` do not resolve.
- **nokogiri reads no gzipped documents**: its libxml2 is built without
  zlib, which the interpreter has but does not offer to extensions.
- **No MySQL to test against.** `mysql2` and `trilogy` are built and
  load, and connect over the job's network to a MySQL or MariaDB server
  elsewhere (a [lent connection](#connections-ssh-keys-and-resources), say), but no environment
  runs one as a service: there is no MySQL or MariaDB for WASIX
  ([Background services](#background-services)). `builtins/test.sh` checks that each loads and
  that a refused connection is its own error, not that it talks to a
  server.

**The builds.** `builtins/environments/ruby/gems/gems.txt` lists them,
one line per gem version, with the SHA-256 of its `.gem`:

| Gem              | Version | Notes                                                                                |
| ---------------- | ------- | ------------------------------------------------------------------------------------ |
| bcrypt           | 3.1.22  | `has_secure_password`; commented out in `rails new`'s Gemfile                        |
| bcrypt_pbkdf     | 1.1.2   | kamal, through net-ssh                                                               |
| bigdecimal       | 4.1.3   | the lock's, in place of the interpreter's own                                        |
| bindex           | 0.8.1   | web-console                                                                          |
| bootsnap         | 1.26.1  |                                                                                      |
| date             | 3.6.0   |                                                                                      |
| debug            | 1.11.1  |                                                                                      |
| ed25519          | 1.4.0   | kamal, through net-ssh                                                               |
| erb              | 6.0.7   |                                                                                      |
| ffi              | 1.17.4  | libffi from wasix-org's port, its closures from libffi (`--enable-libffi-alloc`)     |
| io-console       | 0.9.5   | its extconf.rb skips any platform matching `wasi`; built as the interpreter's own is |
| json             | 3.1.0   |                                                                                      |
| msgpack          | 1.8.7   | bootsnap                                                                             |
| mysql2           | 0.5.7   | MariaDB Connector/C 3.4.11, with OpenSSL 3.5.9 and its authentication plugins        |
| nio4r            | 2.7.5   | Action Cable, puma                                                                   |
| nokogiri         | 1.19.7  | libxml2 2.13.9 and libxslt 1.1.43 from the gem's own archives, with its patches      |
| pg               | 1.7.0   | libpq from PostgreSQL 18.7, with OpenSSL 3.5.9                                       |
| prism            | 2.1.0   |                                                                                      |
| puma             | 8.1.2   | without TLS                                                                          |
| racc             | 1.8.1   |                                                                                      |
| rbs              | 4.2.0   |                                                                                      |
| sqlite3          | 2.10.2  | SQLite 3.54.1 from the gem's own archive, with its packaged build's options          |
| trilogy          | 2.13.3  | with OpenSSL 3.5.9                                                                   |
| websocket-driver | 0.9.0   | Action Cable                                                                         |

These are the versions Rails 8.1.4.1's `rails new` locks
(`crates/iwci-deps/src/bundler/fixtures/rails-8.1.lock`), bcrypt, and the
newest releases of the drivers of the databases `rails new --database`
offers besides SQLite (pg, mysql2, trilogy). A lock with
another version of one of them fails the install, naming the versions in
the table, until that version is added.

**Adding a gem or a version** is one line in `gems.txt` (name, version,
and the SHA-256 rubygems.org serves for its `ruby`-platform `.gem`, which
is the lock's `CHECKSUMS` entry), and a case in `gems/build.sh`'s
`prepare` if its extension needs a library or an `extconf.rb` flag. Then,
on x86_64 or aarch64 Linux, for each Ruby:

```sh
bash builtins/environments/ruby/gems/build.sh 4.0
bash builtins/environments/ruby/gems/build.sh 3.4
```

Each prints the archive's SHA-256 and size; those go in `GEM_BUILDS`
(`crates/iwci/src/gem_builds.rs`), which is what runners read. The build
is reproducible (source paths mapped away, the archive sorted and dated),
so the build cache and the other architecture check the same digest, and a
changed build of the same gems is a new `GEMS_BUILD` number in the script.
`builtins/publish.sh` uploads the archive as a blob beside env:ruby
(`dist/blobs/ruby-gems/`), and a runner whose store lacks it fails an
install that needs it, naming the archive.

How each is built, and why the installer places them rather than
env:ruby carrying them: the extensions are built against the environment's
own package (unpacked from the webc environments/build.sh pins) the way
[Ruby](#ruby) says to build one, with the libraries a gem links compiled
into its module from the source the gem ships. Keeping them out of the
environment lets the install fail early, naming what is missing, before a
job starts; puts each gem's build where RubyGems already looks, with no
hook in the interpreter; ties the install's cache key to the builds; and
lets a new build of the gems ship without a new version of the
environment, since every `env:ruby@4.0.x` has the same extension ABI.

### Go

`env:go@1.23` to `env:go@1.27` are the five newest Go minor releases
(1.23.12, 1.24.13, 1.25.14, 1.26.11 and 1.27.4), each a whole toolchain
running as WASIX programs beside the tools of `env:bash@5`. `go` and
`gofmt` are commands, and `go build`, `go vet`, `go test`, `go run` and
`go install` work, with the module's dependencies from the Go installer:

```yaml
workspace:
  deps: [go]
jobs:
  test:
    using: env:go@1.27
    run: |
      go vet ./...
      go test ./...
```

Upstream Go's `wasip1` port cannot host itself: `go build` runs `compile`
and `link` as child processes, and `wasip1` has none, nor real sockets.
wasix-org/go's `wasix` branch (Wasmer's `golang/go` 1.25.5-wasix-1) keeps
`GOOS=wasip1` and gives `syscall`, `os/exec` and `net` WASIX's processes and
sockets, but it is one release and, as published, does not run.
`builtins/environments/go/build.sh <minor>` builds each minor from go.dev's
release archive with a patch series in `builtins/environments/go/<minor>/`:
that branch's change ported to the release, then one patch per fix, each
written as a commit whose message says what it fixes:

| Patch                                 | Fixes                                                                                                                                    |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| take the working directory from WASIX | Relative paths resolved against nothing (`go version`: "cannot determine current directory"); `getcwd`'s length is passed by pointer.    |
| decode wait statuses                  | Every child exited 0, so a failing `go test` or a `go build` that did not compile exited 0.                                              |
| socket addresses as pointers          | `Listener.Addr()` was nil, and `httptest.NewServer` panicked.                                                                            |
| resolve names through WASIX           | Lookups went to `[::1]:53` over UDP.                                                                                                     |
| nonblocking sockets                   | Sockets blocked in the host, which blocks every goroutine: closing a connection took 60 s, so each `http.Get` and `httptest` server did. |
| report bind errors                    | Listening on a port in use succeeded.                                                                                                    |
| a NUL byte, not `string(0)`           | `go vet std` failed.                                                                                                                     |
| the file tests against `newPollFD`    | `go vet net` failed on the branch's own test file.                                                                                       |
| children in their `Dir`               | `exec.Cmd.Dir` was ignored, so a test read its parent package's `testdata`; `os.Chdir` did not move where children start.                |
| nothing written from the stubs        | `syscall.Umask` and friends printed debugging lines into the program's output.                                                           |
| `Dup` and `Dup2` with `fd_dup`        | A program using them could not start (it imported calls WASIX does not have).                                                            |
| arguments and environment as arrays   | An argument or variable with a line feed in it (a multi-line script, a PEM key) reached a child as several.                              |

Each minor's build has, besides the toolchain:

- **The standard library already compiled and vetted**, as entries of
  `GOCACHE`. A job's first `go build` compiles only the module's own
  packages: on one CPU, 1.5 s for a small module with one dependency,
  where compiling the standard library first takes 42 s. `go vet` of it
  takes 0.9 s and `go test` 2.7 s.
- **The rest of the build cache kept between runs**: what a job adds to
  `GOCACHE` (its dependencies and its own packages, compiled, vetted and
  tested) comes back on its next run, so a run compiles only what changed.
  It is the environment's `go-build` cache (see
  [Environment caches](#environment-caches)); `env-cache: false` turns it
  off.
- **Mozilla's CA certificates**, for HTTPS.

Two packages make up each environment, the toolchain and the cache, since
together they are over the store's 256 MiB limit for one file, which is
also why `src/` has no tests or `testdata`. The build is reproducible and
pinned by hash like Edge.js's. The first job to use a minor on a runner
also waits for Wasmer to compile the toolchain's programs (`compile` alone
is 40 MB of wasm): about 30 s, once, after which the compiled code is in
the runner's module cache. `iwci serve` compiles `go` and `gofmt` ahead of
time, but not `compile`, `link` and `vet`, which are files in `GOROOT`
rather than package commands.

The environment sets these, and a job's `env:` can override them:

| Variable        | Value                                       | Why                                                                                                       |
| --------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `PATH`          | `/usr/local/bin:/usr/bin:/bin:/root/go/bin` | The default, plus where `go install` puts programs.                                                       |
| `GOROOT`        | `/go`                                       | The toolchain's tree in the package; the wasm `go` cannot find it from its own path.                      |
| `GOPATH`        | `/root/go`                                  | The module cache the Go installer fills is `/root/go/pkg/mod`.                                            |
| `GOCACHE`       | `/root/.cache/go-build`                     | Where the compiled standard library is. What a job adds is kept between runs (`go-build`).                |
| `GOTOOLCHAIN`   | `local`                                     | No toolchain on the module proxy runs here; a `go` line newer than the environment's Go fails, saying so. |
| `SSL_CERT_FILE` | `/etc/ssl/certs/ca-certificates.crt`        | The package's certificates; Go's `wasip1` port looks in no default place.                                 |

What to know:

- **Programs are WebAssembly.** `go build` makes `GOOS=wasip1` programs,
  which `go run`, `go test` and the job's script run like any other
  command. `GOOS=linux GOARCH=amd64 go build` cross-compiles a Linux
  binary as it would anywhere, but the job cannot run it.
- **Pick the minor the `go` line asks for**, or a newer one: a `go.mod`
  that asks for a newer Go fails rather than fetching a toolchain.
- **Networking is the job's**: a test can listen on the loopback and
  connect to itself, and reach the internet unless the job sets
  `network: false`. Names resolve through the runner.
- **Not there**: cgo (`CGO_ENABLED=0`), `-race`, `os/signal`,
  `syscall.Kill` and file modes, and anything built on
  `golang.org/x/sys/unix` without a fallback for `wasip1`. The tools that
  read binaries and profiles (`go tool pprof`, `trace`, `objdump`, `nm`,
  `addr2line`) are not built; from 1.25 `go tool` builds one when it is
  run.
- **One thread per program.** A Go program here runs its goroutines on one
  thread, and the go command waits for each compile before it starts the
  next, so a build uses one CPU.
- Each process has at most 4 GiB of memory (wasm32).
- **`go vet` can trap** ("out of bounds memory access" in
  `runtime.mapaccess2`) in its `errorsas` and `hostport` analyzers on some
  packages. That is upstream Go's WebAssembly port: go.dev's own `vet` built
  for `wasip1` does the same under wasmtime. Turning both off gets past it:
  `go vet -errorsas=false -hostport=false`.
- **A process can start any number of children**, one after another, as
  long as no more than the job's 512 threads and processes are alive at
  once: `go vet ./...` on a module with a few hundred dependencies starts
  over 600. Each used to count until its parent exited, so the 512th
  `os/exec` (or Node `child_process`) failed with "Operation not
  permitted" ([#1082](https://github.com/Infrawrench/Infrawrench/issues/1082)).

### Ruby

`env:ruby@3.4` and `env:ruby@4.0` are CRuby 3.4.12 and 4.0.9, built from
the release tarballs for WASIX here (`builtins/environments/ruby/build.sh`),
beside the tools of `env:bash@5` and [Git](#git). `ruby` is a command, and
RubyGems, Bundler, `gem`, `bundle`, `rake`, `irb`, `erb`, `rdoc`, `ri`
and `racc` are on `PATH`, with the default and bundled gems of the release
(minitest, test-unit, rake, power_assert, rexml, rss, net-ftp, ...):

```yaml
test:
  using: env:ruby@4.0
  run: |
    bundle install
    bundle exec rake test
```

What works, each in `builtins/test.sh`'s `ruby@*` jobs:

- **Threads are native threads.** `Thread`, `Mutex`, `Queue`,
  `ConditionVariable`, `Timeout`, Fibers and Enumerators, with the
  collector running while several threads hold objects.
- **Sockets.** `TCPServer` and `TCPSocket` on the job's loopback,
  `Net::HTTP`, and TLS through `openssl` (OpenSSL 3.5.9, Mozilla's CA
  certificates at `/opt/ruby/ssl/cert.pem`), out to the internet as well.
- **Child processes with real exit statuses.** `system`, backticks,
  `spawn`, `Process.wait`, `IO.popen` and `Open3`, with redirections,
  environments and `chdir:`; a failing command fails, a missing one
  returns `nil` from `system` and raises `Errno::ENOENT` from `spawn`, and
  `exec` replaces the process, passing the environment as `ENV` has it
  (so `bundle exec ruby script.rb` runs the script with the bundle).
  `fork` and `IO.popen("-")` raise `NotImplementedError`
  (`Process.respond_to?(:fork)` is false), as on Windows: WASIX has no
  fork.
- **The standard library's extensions**, each loaded by `require`:
  `etc`, `fcntl`, `zlib`, `psych` (libyaml 0.2.5), `json`, `bigdecimal`,
  `date`, `ripper`, `prism`, `racc`, `strscan`, `digest`, `openssl`,
  `io/console`, `io/wait`, `socket`, `stringio`, `objspace` and
  `coverage`. Not built: `fiddle` (no libffi), `pty` (no pseudo-terminals)
  and `readline` (`irb` uses Reline).
- **`gem install` and `bundle install`** from rubygems.org, into the
  job's `GEM_HOME`, with installed commands on `PATH`. A gem with a C
  extension does not install: a job has no C compiler. `deps: [bundler]`
  installs one with a build made ahead of time ([Ruby gems](#ruby-gems),
  [Rails](#rails)).

What does not, or differs:

- **A thread waiting on a descriptor looks for interrupts every 100 ms.**
  WASIX cannot end a blocking call with a signal to a thread, which is how
  Ruby wakes one on Linux, so a thread in `IO.select`, a read or an
  `accept` waits in slices instead, and `Thread#kill`, `Thread#raise`,
  `Timeout` and the program's exit reach it within 100 ms. A thread in
  `Process.wait` cannot be interrupted.
- **Signals, as far as WASIX has them.** `trap` handlers run, in a child
  process too (`Process.kill(:TERM, pid)` reaches a child's handler), but
  a signal that arrives while the main thread waits on a descriptor takes
  its default action, and a child ended by a signal reports an exit status
  rather than `termsig`. WASIX cannot wait for exceptional conditions
  (out-of-band data), so none is ever reported: `IO#wait_priority` waits
  until its timeout, `IO.select`'s error set comes back empty, and a wait
  for `IO::READABLE | IO::PRIORITY` (as the pg gem's) is a wait for
  readable.
- **No JIT** (YJIT and ZJIT generate native code), and each process has at
  most 4 GiB of memory (wasm32).
- `spawn`'s `rlimit_*:`, `uid:` and `gid:` raise `Errno::ENOTSUP`.

The environment sets these, which a job's `env:` can override:

| Variable   | Value                                                              | Why                                                                                                                                                     |
| ---------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GEM_HOME` | `/root/.local/share/gem/ruby/<ruby_version>` (`4.0.0`, `3.4.0`)    | `gem install` and `bundle install` install here rather than into the interpreter's own directory, as RubyGems' `--user-install` would (`Gem.user_dir`). |
| `PATH`     | `$GEM_HOME/bin`, `/usr/local/bin`, `/opt/ruby/bin`, then the usual | The commands gems install come first, then the interpreter's own (`gem`, `bundle`, `rake`, `irb`, ...). `ruby` itself is `/usr/bin/ruby`.               |

No `BUNDLE_*` variable is set, so Bundler behaves as it does elsewhere:
`bundle install` installs into `GEM_HOME`, and a repository's own
`.bundle/config` (`BUNDLE_PATH: vendor/bundle`) is honoured.

**C extensions.** The interpreter is a WASIX dynamic main module and every
extension, the standard library's included, is a side module it opens
with `dlopen()` when it is required, as on Linux: `.so` files under
`/opt/ruby/lib/ruby/<ruby_version>/wasm32-wasix`, and a gem's in its own
directories. Keeping them out of the interpreter, rather than linking them
in as `--with-static-linked-ext` would, is what lets a gem's newer
version of a default gem with an extension (`bigdecimal`, `json`, `date`)
load its own `.so`, as Bundler expects, and a gem's extension built
elsewhere load with a plain `require`. A job cannot compile one (no C
compiler), so one is built outside and brought in, the way
`builtins/environments/ruby/build.sh` builds its check extension
(`check-ext/`, loaded by `ruby@*/extension-passes`):

| `RbConfig::CONFIG` / RubyGems | 4.0                             | 3.4                   |
| ----------------------------- | ------------------------------- | --------------------- |
| `arch`                        | `wasm32-wasix`                  | `wasm32-wasix`        |
| `ruby_version`                | `4.0.0`                         | `3.4.0`               |
| `DLEXT`                       | `so`                            | `so`                  |
| `ENABLE_SHARED`               | `no` (there is no `libruby.so`) | `no`                  |
| `Gem::Platform.local`         | `wasm32-wasi`                   | `wasm32-wasi`         |
| `Gem.extension_api_version`   | `4.0.0-static`                  | `3.4.0-static`        |
| RubyGems                      | 4.0.20 (Bundler 4.0.20)         | 3.6.9 (Bundler 2.6.9) |

1. On x86_64 or aarch64 Linux, unpack the toolchain `build.sh` pins
   (wasixcc 0.4.3, wasix-org's LLVM 21.1.206, Binaryen 133 and the
   wasix-libc `sysroot-ehpic` of v2026-07-30.1; Edge.js's C library
   patches are only needed by the interpreter) and set wasixcc's
   environment as `build.sh` step 1 does:
   `WASIXCC_SYSROOT_PREFIX`, `WASIXCC_LLVM_LOCATION`,
   `WASIXCC_BINARYEN_LOCATION`, `WASIXCC_WASM_EXCEPTIONS=legacy`,
   `WASIXCC_PIC=yes`, `WASIXCC_RUN_WASM_OPT=no`, with wasixcc's
   executables and Binaryen's `bin` on `PATH`.
2. Take `/opt/ruby` out of the environment's `iwci/ruby` package:
   `wasmer package unpack ruby.webc --out-dir pkg` puts it in `pkg/ruby`
   (a job can also `tar` it into a download). Its
   `include/ruby-<ruby_version>` has the headers and
   `lib/ruby/<ruby_version>/wasm32-wasix/rbconfig.rb` the build settings:
   `CC` `wasixcc`, `CCDLFLAGS` `-fPIC`, `LDSHARED` `$(CC) -shared`,
   `DLDFLAGS` `ruby-wasix-stack-anchor.o` from that directory (a
   constructor that makes the module import `__stack_pointer`), no
   `DLDLIBS` (the interpreter has the whole C library), and `POSTLINK`
   `wasm-opt --flatten --coalesce-locals --spill-pointers -O2 --emit-exnref -g --strip-dwarf --strip-producers -o $@ $@`.
   The `POSTLINK` pass is not optional: Ruby's collector finds the objects
   a C function holds only on the stack, and `--spill-pointers` is what
   puts them there; without it an extension's objects can be collected
   while it uses them.
3. Run `extconf.rb` with a native Ruby of the same release, pointed at
   that `rbconfig.rb`, which finds the headers and libraries beside it:
   `ruby --disable-gems -I pkg/ruby/lib/ruby/<ruby_version>/wasm32-wasix -r rbconfig extconf.rb && make`.
   `mkmf`'s `have_func` and `have_library` checks link against the
   package's `lib/libruby-static.a` and work; checks that run a program
   (`try_run`) do not, as in any cross build. An `extconf.rb` that loads
   RubyGems (nio4r's) would then load the package's `monitor.so`, which is
   WebAssembly, into the native Ruby: give `-I` a directory holding only a
   copy of `rbconfig.rb` with its `TOPDIR` set to `pkg/ruby`'s absolute
   path, as `gems/build.sh` does. Built this way from the
   unpacked package, `check-ext` comes out byte for byte as `build.sh`
   makes it.
4. Put the `.so` where `require` finds it: on `$LOAD_PATH` (`-I`,
   `RUBYLIB`), or, for a gem, in its `lib/` or under
   `extensions/wasm32-wasi/<extension_api_version>/<gem>-<version>/`
   in the gem home (`GEM_HOME`), where RubyGems looks for an installed
   gem's compiled extension.

A side module links no C library of its own: the interpreter exports all
of it, and the module's undefined functions are resolved against the
interpreter when it is loaded. A library it needs (libxml2, SQLite) is
compiled into it as position-independent objects with the same
toolchain.

### Rust

`tools: [builtin:rust@1.100]` is the official stable toolchain, run
natively in a gVisor sandbox beside the job's environment (see
[Native tools in a sandbox](#native-tools-in-a-sandbox)), on a runner
started with `--native-sandbox`; elsewhere the job fails, saying so.
rustc cannot host itself in WebAssembly, so this is how a job compiles
Rust. With `deps: [cargo]`, a commit's crates come from the vendor
directory the Cargo installer writes, checked against `Cargo.lock`, and
nothing is downloaded:

```yaml
workspace:
  deps: [cargo] # Cargo.lock at the root; `- cargo: { dir: rust }` for another

jobs:
  test:
    using: env:bash@5
    tools: [builtin:rust@1.100]
    memory: 8GiB
    timeout: 30m
    run: cargo test --locked --workspace
  lint:
    using: env:bash@5
    tools: [builtin:rust@1.100]
    memory: 4GiB
    run: |
      cargo fmt --all --check
      cargo clippy --locked --workspace --all-targets -- -D warnings
```

- **What it is.** Rust 1.100.0's minimal profile (rustc, cargo, rust-std)
  with rustfmt and clippy, for `x86_64-linux` and `aarch64-linux`, at
  `/opt/rust` (rustc's sysroot), and Ubuntu 24.04's GCC 13 with binutils,
  glibc's and Linux's headers and crt objects. `cargo`, `rustc`,
  `rustdoc`, `rustfmt`, `cargo-fmt`, `cargo-clippy`, `clippy-driver`,
  `cc`, `gcc`, `cpp`, `as`, `ld`, `ar`, `ranlib`, `nm`, `objcopy`,
  `objdump`, `strip` and `readelf` are on the script's `PATH`. Every file
  is pinned by SHA-256 (`builtins/rust/build.sh`, whose header says why it
  is laid out as it is): the Rust components against the release's signed
  channel manifest, Ubuntu's packages against the signed archive index.
- **Linking and C.** rustc links by running `cc`, which on x86_64 hands
  the link to rustc's own rust-lld (Rust's default there since 1.90) and
  on aarch64 to `ld`. A build script that compiles C, with the `cc` crate
  or by running `cc` and `ar` itself, works as on Ubuntu, so `*-sys`
  crates that build their bundled C (ring, zstd-sys, pcre2-sys,
  libsqlite3-sys's `bundled`) do. C++ (`g++`, which the `cc` crate's
  `cpp(true)` runs) is not there, nor `pkg-config` or system libraries
  beyond the C library: a `*-sys` crate that links a system library
  (OpenSSL without `vendored`, libpq) fails to build.
- **Offline.** The Cargo installer sets `CARGO_NET_OFFLINE=true` and
  points `.cargo/config.toml` at the vendor directory, so `cargo` never
  reaches the network for crates; git dependencies and other registries
  are not vendored (see [Known limitations](#known-limitations)). Without
  `deps: [cargo]`, cargo fetches from crates.io while the job runs, which
  needs the job's network.
- **Files.** `CARGO_HOME` is `/root/.cargo` and the target directory is
  the workspace's `target/`, both in the job's own file system: they are
  the job's changes (so `changes: fail` on a job that builds fails; give
  a formatter's job its own), they can be kept between runs with
  `cache:`, and what the build writes counts against the job's
  `memory:`, beside what its processes hold (a debug build of ripgrep's
  workspace and its tests writes about 730 MiB). `CARGO_INCREMENTAL=0` is
  set (a job's own `env:` wins): a CI build starts from nothing, and
  incremental compilation's extra files only cost memory.
- **Memory.** Size `memory:` for both halves: the processes (rustc maps
  about 370 MiB of its own libraries, and each test binary is its own)
  and the target directory. Rust jobs here sit well inside the 2 GiB
  default (ripgrep's whole workspace came to 1.9 GiB, its docs to 0.8),
  so give a build and test job 4 to 8 GiB and read `peak_memory_mib`
  from its report to size it. Threads and processes are real: cargo runs
  a rustc per CPU the job is told it has (one without `cpus:`, so give a
  build `cpus:`), each with its codegen threads, test binaries run their
  tests on as many threads, and a sandbox may hold 4096
  tasks.
- **Toolchain files.** `rust-toolchain.toml` is not read, and there is no
  `rustup`: the builtin's version is the toolchain, with its one target
  (the runner's own architecture's).
- **Programs it builds** run as on Linux: from the script
  (`./target/debug/rg --version`), from cargo (`cargo run`, a test that
  spawns `env!("CARGO_BIN_EXE_<name>")`, as ripgrep's do), and in a later
  job that is handed them (`artifacts:`) with only `builtin:glibc` (see
  [Native binaries from npm](#native-binaries-from-npm)), which gets it
  with its executable bit (see [Artifacts](#artifacts)).

Measured with `iwci run` on ci-1 (x86_64, 8 vCPUs, other work keeping its
load near 25; the job was told all 8, as `cpus: 8` tells it now) on
ripgrep at 178cc02, running what ripgrep's own CI does
(`cargo build` and `cargo test --workspace --features pcre2`, which builds
PCRE2's C with the `cc` crate): 23 test binaries, 1,243 tests,
passed in 73 s with a peak of 1,878 MiB, against 39 s for the same
commands with the same toolchain natively on the host at the same time.
`cargo fmt --all --check` took 3 s and `cargo doc --no-deps
--document-private-items --workspace` with `RUSTDOCFLAGS=-D warnings`
37 s.

Any tool compiled to `wasm32-wasip1` or WASIX still runs as a builtin or
a `repo:` tool without the sandbox.

## Job caches

A job can keep files between runs, for what the dependency installers and
its environment's own caches do not cover (`.tsbuildinfo`, `.turbo`, a
downloaded fixture):

```yaml
jobs:
  typecheck:
    cache:
      key: tsc-${{ matrix }}-${{ hashFiles('pnpm-lock.yaml', 'app/packages/web/**/*.ts') }}
      restore-keys: ["tsc-${{ matrix }}-"]
      paths: [app/packages/web/.tsbuildinfo, /tmp/fixtures]
```

- Before the job runs, the exact `key` is restored, or else the newest
  cache saved under the first `restore-keys` prefix that has one.
- After the job passes, `paths` are saved under `key`, unless it started
  from an exact hit. A failed job saves nothing.
- `hashFiles('glob', ...)` hashes the matching files (relative to the
  clone) as the commit has them, by path and content. It only works in
  `key` and `restore-keys`. In a `[...]` list, quote anything with `${{`.
- `paths` are relative to the clone or absolute: anywhere in the job's
  file system, `/tmp` and an environment's directories (`/root/...`)
  included. In an environment's directory only what the job added or
  changed is saved, never the environment's own files. Restored files
  belong to the cache, not the repository: they never count as changes for
  `changes: fail` or `changes: commit`.
- Restored files count against the job's `memory:` like any other write
  (and spill to disk with the rest, past half of it).
- Restored files have the Unix epoch as their modification time, in a
  machine and in an isolate alike: older than anything the job writes, so
  a tool that trusts times (pnpm's store, checked again when a file looks
  newer than its last check) does not take a restore for a change.
- Files and directories keep their modes, so a program saved executable
  comes back executable. A cache saved by a runner from before modes were
  kept is a miss, and the next pass saves over it.
- A cache bigger than 64 MiB compressed (a pnpm or Gradle store easily
  is) is split into 64 MiB parts beside it, written in parallel and read
  back in parallel; eviction and clearing take the parts with it.
  A runner from before split caches reads one as a miss.
- A save is on the job's time, so one over 16 MiB is compressed on up to
  eight threads, into the same single zstd stream any runner reads: a
  1.1 GB pnpm store took 4.9 s to save on one thread and 1.0 s on eight.
- **Scoped by branch, so a pull request cannot poison the default
  branch.** A push saves into its branch's scope and reads that, then the
  default branch's (`--default-branch`, default `main`). A pull request
  saves into a scope of its own, which nothing on the default branch reads.
  The exact `key` is read in both scopes at once, and the run's own scope
  wins when both have it; `restore-keys` are read one scope after another.
- **Counted against the owner's storage quota** (see below). A save that
  would pass the quota evicts the owner's oldest caches first; one larger
  than the whole quota is refused. Listing an owner's storage takes a
  request per thousand objects, so a runner counts from its last listing
  plus what it saved since: one under two minutes old stands, and one
  under an hour old stands while a tenth of the quota is free, the owner
  being listed again in the background. Past either, the save lists
  first. A runner that starts counts every owner in the background, so
  its first save for one does not wait for a listing either.
- Jobs that restore the same entry at the same moment (a matrix sharing
  a package store) read and unpack it once between them.
- **Saved after the job, not as part of it.** A save compresses and
  uploads (a pnpm store of 3.6 GB took 22 s to R2), and the job's result
  does not depend on it, so the job is reported done first: the jobs that
  need it start, and its line in `caches` reads
  ``cache `pnpm-…`: saving 1117709 KiB after the job`` while the upload
  goes on. The run is not finished until every save has landed or
  failed, and the line is then the one it always was (`saved … in …`, or
  `could not save (…)`: a warning, never a failure). Until its saves end
  the job keeps that much of its memory reservation: the files and half
  as much again for their compressed copy. A save claims its key, so a
  restore of it on this runner, or of a `restore-keys` prefix it falls
  under, waits for the upload (at most ten minutes) instead of missing it
  or reading an older entry: a run started straight after this one reads
  what it saved. A drain waits for its runs, so for their saves.
  Environment caches are saved the same way. A helper in a
  [split run](#split-runs) still saves before its job ends, since it
  gives back everything the moment its own runner wants it.
- What each cache did is a line in the job's `caches`, with how long a
  restore or a save took (``cache `pnpm-…`: restored in 2.1 s``,
  ``cache `pnpm-…`: saved 412000 KiB in 9.8 s``). The runner's log says
  how long each workspace's checkout and installs took, and where each
  run's time went outside its jobs.

Caches live in the object store beside the tools, so on R2 every runner
shares them.

**`iwci serve` keeps a copy of each cache on its own disk too**
(`adapters/cache_disk.rs`, in `<cache>/job-caches`), so a warm run does
not download what this runner saved or read a moment ago. A runner on a
1 Gbit port reads eight caches at once at about 835 Mbit/s where one on a
fast network reads 2.8 Gbit/s; the copy takes the network out of a warm
restore altogether.

- **An entry is revalidated on every read**, with a conditional GET
  against the version the copy is of (its ETag). An unchanged entry costs
  one round trip and no body; one another runner saved since is read
  again and replaces the copy; one that is gone (evicted, cleared, expired
  from the quota) removes the copy and is a miss. So the disk never
  restores anything the store no longer has, and clearing a repository's
  caches clears them on every runner at once.
- **A part of a split entry is never revalidated**: a new save writes new
  parts under a new name, and a part is only read through an entry that
  was just revalidated and names it.
- **A save writes through**, so the runner that saved a cache restores it
  from its disk.
- Every copy carries its SHA-256, checked on every read; a copy that does
  not match is read from the store again. Files are named by the SHA-256
  of their key. The copies are held to `--cache-disk` (default a quarter of
  the file system, at most 256 GiB; `off` turns them off), least recently
  used first, and nothing is written while the file system has under 10%
  free. `iwci run` reads the store every time.

### Turborepo's remote cache

A repository built with Turborepo gets a remote cache without configuring
one: every job with a network is given `TURBO_API`, `TURBO_TOKEN` and
`TURBO_TEAM`, which point `turbo` at a cache the runner serves, so a task
whose inputs an earlier run built already is restored rather than run
again, and on every runner (the artifacts are in the object store).

- `TURBO_API` is `http://10.0.2.2:7410`, port 7410 of the job's gateway
  (the address its network's default route goes to), which the runner
  answers from a Unix socket of its own (`--remote-cache on|off`, default
  on). No host port is opened and nothing else reaches it. Jobs in a
  sandbox (native programs) and in machines reach it; a `network: false`
  job has no gateway and is given none of the variables.
- `TURBO_TOKEN` is the run's own, masked in logs like a secret, and
  refused once the run ends. `TURBO_TEAM` is `iwci`.
- A job that sets any of `TURBO_API`, `TURBO_TOKEN`, `TURBO_TEAM`,
  `TURBO_TEAMID` or `TURBO_LOGIN` itself (in `env:` or from a secret) is
  given none of them, so a remote cache of the repository's own keeps
  working.
- Artifacts are kept like [job caches](#job-caches): scoped by branch, so
  a pull request reads the default branch's and writes its own, which no
  push to the default branch reads; counted against the owner's storage
  quota and evicted with the rest, oldest first; cleared with the
  repository's caches. One over 200 MiB is refused, which `turbo` warns
  about and carries on. Signed artifacts (`remoteCache.signature`) keep
  their signature.
- The API served is Turborepo's (`/v8/artifacts/...`: `GET`, `HEAD`,
  `PUT`, the `POST` query and events, and `status`).
- Every connection is served on a thread of its own for as long as it is
  open (up to 512 at once, each closed after 5 minutes without a request,
  at most 64 of them a run's; a request on one more is answered 429).
  Artifacts in the runner's memory, uploads as they are read and
  downloads until they are sent, are held to 2 GiB across every run, and
  16 requests are answered at once: one that finds no room within 10 s
  is answered 503 with `Retry-After` (an upload is read and let go
  first), which `turbo` takes as a miss or a failed upload and carries on.
  `turbo` opens several keep-alive connections together and keeps them
  open; on tiny_http's connection pool, which this replaced, one of them
  could go unread until another closed, which `turbo` does only at its
  30 s timeout, so a lookup that hung rebuilt its task and an upload that
  hung was never kept (tRPC's `pnpm build` took 31 s for 3 s of work, cold
  and warm alike).

### Environment caches

An environment can keep a directory's additions between runs on its own,
with no `cache:` entry: `env:go@*` keeps Go's build cache, so a job's
second run compiles only the packages that changed. Each one works like a
job cache that the environment wrote:

- **Only what the job added.** An environment's directories are mounted
  under the job's file system, not copied into it, so what a job writes
  there is all the job's file system holds: the environment's own files
  (Go's prebuilt standard library) are never saved, since every run has
  them already.
- **One per job and environment build.** The key is the repository (and
  its scope, below), the job's id (matrix values included), the
  environment's name and exact version, and the runner's architecture: a
  different Go, or a V8 code cache from another machine, is never read.
  Saving replaces it, so a job reads the newest save in its scope, or else
  the default branch's.
- **Scoped like job caches**, through the same store: a pull request reads
  the default branch's cache and saves into a scope of its own, which
  nothing on the default branch reads. These caches hold compiled code that
  later builds link or run, so this matters more here, not less.
- **Saved once the script ends on its own, and only when it changed the
  directory.** A job whose script exited non-zero saves what it added too:
  these caches hold toolchains and packages keyed by version, not test
  results, so a suite that fails still warms the next run. A job stopped
  mid-write saves nothing, since what it left may be half an install: one
  that timed out, stalled, ran out of memory, had a write refused or was
  cancelled, as well as one that never ran its script. Nor does a run that
  leaves the directory as it was restored. Job `cache:` entries still save
  only after a pass, as GitHub's `actions/cache` does.
- **Bounded.** A cache keeps at most its declared `max-bytes`, and never
  more than a quarter of the job's `memory:` (restored files are in the
  job's memory). Past that, only what that run wrote or changed is kept,
  so a cache that has grown with entries no build reads any more starts
  over from what the last build needed; a run that alone wrote more than
  the limit saves nothing. Go never trims its own cache here (the
  environment's entries are dated 2100), so this is the only bound.
- **Counted against the owner's storage quota**, with the job caches.
- **Left to the job's own `cache:`.** One whose directory a `cache:`
  entry of the job keeps, or lies under one, or holds one, is neither
  restored nor saved: the job's entry is, under its key. Both at once
  wrote the environment's copy over the files the job's key chose, and
  on a machine asked for the directory back after an exact hit, which
  otherwise stays in the machine. guava's test jobs cache
  `~/.m2/repository` (190 MB in 5,000 files) themselves, and the image's
  `m2` restored it a second time, brought it back and saved it again
  after every warm run, since Maven rewrites files in it as it resolves:
  on ci-2 that save kept the warm run going 6.4 s after its last job.
- Its lines are in the job's `caches`: ``env cache `go-build`: restored
12345 KiB``, `miss`, `unchanged`, `saved ...`, ``left to the job's cache
of `/root/.m2/repository` ``.

`env-cache: false` turns them all off for a job; `env-cache: { go-build:
false }` turns off the ones it names.

A virtual machine's image declares caches the same way, in its
`image.json`: the Linux image keeps `nvm` (`/root/.nvm/versions`),
`rbenv` (`/root/.rbenv`), `goenv` (`/root/.goenv`), `m2` (`/root/.m2/repository`), `gradle` (`/root/.gradle/caches`), `uv-python` (`/root/.local/share/uv/python`) and `uv` (`/root/.cache/uv`), keyed by the image's name rather than its
version (`machine:ubuntu-24.04`), so a rebuild of the image on the same
Ubuntu release keeps them. Only what the job added is saved there too:
the image's own files are its read-only root, never the job's.

An environment declares them in its `build.json` (which `iwci publish`
turns into its manifest), beside `env`:

```json
"env": { "GOCACHE": "/root/.cache/go-build" },
"caches": [
  { "name": "go-build", "path": "/root/.cache/go-build", "max-bytes": 1073741824 }
]
```

`name` is what `env-cache:` and the report call it (`[a-z0-9][a-z0-9_-]*`),
`path` an absolute directory, and `max-bytes` between 1 MiB and 4 GiB; up
to 8 per environment, none inside another. The variable that tells the
program to use the directory goes in `env`, as `GOCACHE` does. The
directory may be one a package ships (Go's) or one nothing ships yet. In
`builtins/environments/build.sh`, set `CACHES` for the `build_env` call (as
`GO_CACHES` is for Go), and give the environment a new version: a
published version never changes. A runner older than the `caches` field
refuses such a manifest (manifests reject unknown fields), so publish the
new versions only once every runner is on a release that has it.

## Networking

Each job has a loopback of its own, in memory, shared by that job's
processes and nothing else. A test suite can start a server on `127.0.0.1`
(or `0.0.0.0`, which means the same here) and connect to it; `localhost`
resolves to it, a closed port refuses rather than reaching some other
listener, a closed listener's port can be listened on again (a server
stopped and restarted, or one per test), and two jobs never see each
other's ports. A listener on `::`,
which is where Node listens when it is given no host, takes connections to
`127.0.0.1` as well as `::1`, as a dual-stack socket does. A connection to
the unspecified address (`::` or `0.0.0.0`) reaches the loopback, as on
Linux, where tests often connect to the address a server listening with no
host reports. Nothing a job listens on appears on the host.

Unix domain sockets on a path work between a job's processes too: a Node
server listening on `/tmp/app.sock` (tsx's IPC, test runners' workers) and
a client in another process. A socket on a path is a connection on the
job's loopback under that name, and its path a file in the job's file
system, so it reaches nothing outside the job; binding a path that exists
fails with `EADDRINUSE` and connecting to one nobody bound with `ENOENT`,
as on Linux. Abstract names and datagram Unix sockets are not supported.

Jobs also reach the **public internet** by default: names resolve through
the host and connections to public addresses go out over host sockets, so a
job can fetch from a registry or call an API. Only public unicast addresses
qualify, checked on the address actually connected to: never the runner's
own loopback (where its API listens), private ranges, link-local addresses
(including cloud metadata at `169.254.169.254`), shared, multicast,
documentation or reserved ranges, in IPv4, IPv6 or IPv4 inside IPv6, nor the host's own addresses, which from the host itself would skip any outside firewall. DNS
answers that point inside are dropped. UDP is not offered.

`network: false` on a job keeps it off the internet, leaving only its
loopback. A job with a network also reaches the runner's own
[remote cache](#turborepos-remote-cache), on port 7410 of its gateway
(`10.0.2.2`), and no other port there. The `iwci` command turns the internet on for its jobs; the
runtime's own tests never use it.

### Background services

A job's `services:` are programs the runner starts before the job and
stops when it ends: a database, or the job's own API server, for its tests.

```yaml
jobs:
  db-tests:
    using: env:python@3.13
    services:
      postgres:
        using: env:postgres@18
        run: pglite-server
        ready: { port: 5432 }
    run: |
      pip install 'psycopg[binary]'
      pytest   # connects to postgres:5432, any user and database
```

| Key     | Meaning                                                                                                                                                                                                               |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `using` | Required. `env:<name>@<version>`, with `run:`, or a `builtin:` or `repo:` tool, with `args:`.                                                                                                                         |
| `run`   | For an environment: a bash script that starts the service (`pglite-server`, `node server.js`), with `set -euo pipefail`. It starts in the job's `cwd`.                                                                |
| `args`  | For a tool: its arguments, as a job's.                                                                                                                                                                                |
| `env`   | Its environment variables, over the runner's (`CI`, `HOME`, `IWCI_COMMIT`, `IWCI_JOB`, ...). Nothing of the job's `env:`. `${{ secrets.<name> }}` works here as in a job's.                                           |
| `ready` | When the job may start: `{ port: 5432 }`, `{ log: "<regex>" }` or `{ command: "<script>" }`, each with an optional `timeout` (default `60s`, at most the job's). Without `ready`, as soon as the service has started. |

`workspace.services` gives every job the same services. A job's own
`services:` are added to them, one of the same name taking its place, and
`services: false` turns them off for that job. Up to 8 per job.

- **Where it runs.** In the job's isolate, never on the host: on the job's
  own loopback (a service listening on `127.0.0.1:5432` is what the job
  connects to, and nothing else can), over the job's files, so what it
  writes counts as the job's (its changes and its `memory:`), with a
  `/bin`, `/tmp` and `/dev` of its own and process ids of its own.
- **Its name** resolves to `127.0.0.1` inside the job, so `postgres:5432`
  works as on other CI systems; `localhost` and `127.0.0.1` work as well.
  Nothing on the host is changed for it.
- **Its output** goes to the job's stderr, each line after
  `[service <name>] `, and is masked like everything else the job prints:
  a secret in a service's `env:` shows as `***`.
- **Ready.** `port` waits until something in the job listens on that port
  of the loopback, from the runner's table of listeners: it never
  connects, so a service that takes one client (pglite) still has its one
  client for the job. `log` waits for a line of the service's output, on
  either stream, to match a regular expression
  ([Rust's `regex` syntax](https://docs.rs/regex/latest/regex/#syntax),
  which reads like `grep -E` for ordinary patterns). `command` runs a
  script in the service's environment, with its `env:`, every half second
  until it exits 0 (each attempt has 10 s); only an `env:` service has one.
  A service that exits first, or is not ready in time, fails the job
  without running it, and the reason names it: ``service `postgres` exited
with 3 before it was ready``, ``service `postgres` was not ready after
60s: nothing listened on port 5432`` (a `command` check's last output is
  in the log).
- **While the job runs**, a service that exits is reported in the log
  (``iwci: service `postgres` exited with 0 while the job ran``); whether
  that fails the job is up to the job.
- **Stopping.** When the job's script ends, passed, failed or timed out,
  every process of every service gets SIGTERM, then SIGKILL two seconds
  later, and is marked finished a second after that whatever it is doing:
  a service never keeps a job running. A service's output and CPU time are
  the job's, though, so a busy or chatty service keeps a hung job from
  being stopped as stalled (see [Limits](#limits)) before its timeout.
- **Memory.** Each of a service's processes is held to the job's
  `memory:` as each of the job's own is, and a Node service's heaps share
  the job's V8 budget.
- A `task-cache:` job's key covers its services, and a job whose services
  read secrets cannot be task-cached, as with its own `env:`.
- `builtin:typescript` (the tsc-host ABI) has no network or processes, so
  a job using it cannot have services, nor can it be one.

A script can also start a service itself, with `&`, and the runner ends
whatever is still running when the script finishes. Two commands on every
environment's `PATH` wait for it to be ready, so a job need not guess with
`sleep`:

- `wait-for-port PORT [--host 127.0.0.1] [--timeout 30s]` returns once
  something in the job listens on the port (`--host` is `127.0.0.1`, `::1`
  or `localhost`; a job can only wait for its own services). It never
  connects: the runner knows every listener on the job's loopback, and a
  port with one is a port a connection would be accepted on.
- `wait-for-log FILE PATTERN [--timeout 30s]` returns once a line of the
  file matches the pattern, an extended regular expression as `grep -E`
  reads it.

Each exits 1 when its time runs out, saying what it waited for
(`wait-for-log` also prints the file's last lines), and 2 on a usage error.
Durations are seconds, or a number with `ms`, `s`, `m` or `h`.

```yaml
api-tests:
  using: env:bash-node@24
  run: |
    node server.js > server.log 2>&1 &
    wait-for-port 3000
    npm test
```

#### PostgreSQL

`env:postgres@18` is [`wasmer/pglite`](https://wasmer.io/wasmer/pglite)
0.2.0, PostgreSQL 18.4 compiled for WASIX, and `pglite-server` in front of
it, beside the tools of `env:bash@5`. The data is in memory, and the
extensions are `plpgsql`, `dict_snowball` and a `pgcrypto` (below).

```yaml
services:
  postgres:
    using: env:postgres@18
    run: pglite-server
    ready: { port: 5432 }
env:
  DATABASE_URL: postgres://app:app@localhost:5432/app
```

pglite is PostgreSQL's single-user backend behind a socket of its own: one
session, which serves one connection and exits when that client
disconnects. `pglite-server` starts it, keeps that one connection, and
serves PostgreSQL clients on port 5432 (`-port`), as many as connect, so
connection pools, migration tools and test suites that open several
connections work. It prints `pglite-server: ready on port 5432` once they
can.

Every connection gets the one session in turn, **a transaction at a
time**: from a client's first statement until the session is idle outside
a transaction block with nothing of that client's outstanding, nobody else
runs (an extended-protocol exchange runs whole to its `Sync` too). That is
transaction pooling over one backend, and it is what a test that needs
real concurrency should know:

- **Transactions never overlap.** A second one waits until the first has
  committed or rolled back, so it never meets the first one's row locks.
  Claims with `FOR UPDATE SKIP LOCKED` from several connections still take
  each row exactly once, but because they run one after another, not
  because one skipped what another held. A test that holds a lock in one
  connection to watch another skip it cannot pass here.
- **A wait on a transaction that is doing nothing fails** with SQLSTATE
  `55P03` after 15 seconds (`-wait 30s` to change it), naming the
  connection that holds the session. Code that opens a transaction and,
  inside it, waits for a statement on another connection would otherwise
  wait forever; on a real server it would not wait at all. A transaction
  that is running a statement is never given up on.
- **Session state is shared**: `SET`, session advisory locks (the one
  session holds them all, so `pg_advisory_lock` never blocks), `LISTEN`,
  temporary tables. Prepared statements are not: each connection's
  protocol-level statements are its own, and its SQL `PREPARE`s are
  deallocated when it disconnects. A connection that disconnects inside a
  transaction has it rolled back. Once no connection that has used the
  session is left, the session is reset (`DISCARD ALL`), so the next client
  starts from a clean one.
- **Any user, database and password are accepted**, and every client gets
  the database `postgres` as the user `postgres` (`current_user` and
  `current_database()` say so). No TLS; a cancel request does nothing (a
  statement runs to its end).

`pgcrypto` here is a stand-in, since pglite is built without OpenSSL:
`CREATE EXTENSION pgcrypto` installs `digest`, `hmac` and
`gen_random_bytes`, with pgcrypto's signatures and results, for `md5`,
`sha224`, `sha256`, `sha384` and `sha512` (PostgreSQL's own hash
functions). The rest of pgcrypto (`crypt`, `gen_salt`, `sha1`, the PGP and
raw encryption functions) is missing, so calling it fails as an undefined
function. `gen_random_uuid()` is PostgreSQL's own.

`pglite` alone is still there: one connection, ended when that client
disconnects (`ready: { port: 5432 }` never connects, so a readiness check
does not use it up; its log line `OLIPHAUNT_WASIX_SOCKET_READY 5432` works
as `ready: { log: ... }`). PostgreSQL with backends that really run at the
same time needs `fork` with memory shared between processes, which WASIX
does not have: a forked WASIX process gets a copy of its parent's memory.

#### ClickHouse

`env:clickhouse@26.11` is ClickHouse 26.11 behind its HTTP interface on
port 8123, beside the tools of `env:bash-node@24`. The data is in memory.

```yaml
services:
  clickhouse:
    using: env:clickhouse@26.11
    run: clickhouse-server
    env: { CLICKHOUSE_DB: app, CLICKHOUSE_PASSWORD: secret }
    ready: { port: 8123, timeout: 120s }
env:
  CLICKHOUSE_URL: http://localhost:8123
```

The engine is [CloudHouse](https://github.com/Infrawrench/CloudHouse),
Infrawrench's fork of ClickHouse, built with Emscripten for one-thread
WebAssembly (wasm64): its `clickhouse-ci` target, which our
`builtins/environments/clickhouse/cloudhouse-ci.patch` adds. It registers
what `clickhouse-local` does (every function and format, the whole
`MergeTree` family, materialized views, every system table), so DDL and
queries are ClickHouse's own, with 26.11's defaults. `clickhouse-server` is
a Node program in front of it (Edge.js, like any Node in a job), serving
what clients use of the HTTP interface: `/ping`; the query in `query` or
the body, with an `INSERT`'s data after it; settings, `database`,
`default_format` and `param_<name>` from the URL or a multipart body;
Basic or `X-ClickHouse-User`/`X-ClickHouse-Key` auth; gzip both ways; and
errors as a server sends them (`Code: N. DB::Exception: ...`, with its HTTP
status and `X-ClickHouse-Exception-Code`). `@clickhouse/client` works
against it unchanged. It reads the official image's variables,
`CLICKHOUSE_USER` (`default`), `CLICKHOUSE_PASSWORD` (none) and
`CLICKHOUSE_DB` (created at start), and `CLICKHOUSE_HTTP_PORT` (8123),
`CLICKHOUSE_COMPATIBILITY` (an older server's setting defaults, the
`compatibility` setting, for every query) and `CLICKHOUSE_LOG_QUERIES=1`
(each query and its time on stderr). It starts in about a second.

One thread is the difference to know:

- **Nothing runs in the background.** Merges, mutations and TTL never run
  on their own. `FINAL` and `OPTIMIZE TABLE ... FINAL` work (in the query),
  and `DELETE` and `ALTER TABLE ... UPDATE` return at once and apply when a
  table is read (`apply_mutations_on_fly`).
- **There is no asynchronous insert queue.** An insert with `async_insert`
  = 1 is written before it returns, and `SYSTEM FLUSH ASYNC INSERT QUEUE`
  succeeds and does nothing.
- **Queries run one at a time**, and `max_threads` and the other thread
  settings are 1 and cannot be raised.
- **Memory**: the engine takes about 850 MiB before any data, counted
  against the job's `memory:`, and grows to at most 4 GiB.
- There is no native protocol (port 9000), no Keeper, no dictionaries and
  no table engines that reach outside the job (S3, Kafka, URL).

What else is and is not available:

- **No real MySQL, MariaDB or Redis exists for WASIX**, nor for WASI. A
  MySQL-compatible server (go-mysql-server, an in-memory engine that speaks
  the MySQL protocol) runs, but no environment carries it, and it is not
  MySQL: no InnoDB semantics, and partial isolation and dialect coverage.
- **SQLite** needs no server: Python's `sqlite3` is in `env:python`.
- **A service of your own** is a script in an environment, such as a Node
  server in `env:bash-node@24`, or a WASI or WASIX program uploaded as a
  `repo:` tool.

## The `iwci` command

```sh
iwci validate .infrawrench/ci/*.yml [--json]      # check files, all errors at once
iwci plan .infrawrench/ci/tests.yml [--json]      # the expanded jobs
iwci run --repo https://github.com/org/repo (--sha <commit> | --branch <name>) \
         [--repo-id <id>] [--owner <owner>] [--event push|pull-request|schedule|manual] \
         [--base <sha>] [--default-branch main] [--pipeline <file>] \
         [--pipeline-file .infrawrench/ci/<file>.yml] [--input NAME=value]... \
         [--cpus <n>] [--jobs-per-cpu 4] \
         [--memory <size>] [--memory-admission limit|estimate] [--storage-quota <size>] \
         [--stall-after 5m] [--json] [--store <dir>] \
         [--keep-installs-unpacked 24h] [--no-task-cache] [--module-memory 2GiB] \
         [--pin-module-under 64MiB] [--pinned-module-memory 512MiB] \
         [--download-max-file 256MiB] [--download-max-run 1GiB] [--download-max-retention 90d] \
         [--spill-disk 20GiB] [--remote-cache on|off]
IWCI_SERVER_KEY=... iwci serve [--listen 127.0.0.1:8547] [same limits as run] [--memory-reserve 5GiB] [--helping 2] \
         [--machines <dir>] [--machine-cpus 2] [--machine-burst on|off]
iwci publish dist/builtin/gofmt/1.27.3 ...        # upload builtins/*/build.sh output
```

Without `--sha`, `--branch` runs that branch's head as it is now. The owner
(who storage and usage count against) defaults to the GitHub organisation
or user in the URL, as `github.com-<org>`; the repository id to its name.

`--store <dir>` uses a local directory laid out like the bucket; without
it, R2 comes from `IWCI_R2_ACCOUNT_ID`, `IWCI_R2_BUCKET`,
`IWCI_R2_ACCESS_KEY_ID` and `IWCI_R2_SECRET_ACCESS_KEY`, with a disk cache
in front. A private repository's token is `IWCI_GIT_TOKEN`. Credentials come
from the environment only. `--base` gives the changed paths that `paths:`
and `changed()` read. Caches (git, fetched packages, compiled modules,
objects) live under `--cache`, `$IWCI_CACHE_DIR` or `~/.cache/iwci`.

Jobs see `CI=true`, `HOME=/root` and `GIT_TERMINAL_PROMPT=0` (unless they
set their own), `IWCI_COMMIT`, `IWCI_BRANCH`, `IWCI_REPO_ID`, `IWCI_JOB` and
`IWCI_OUTPUT`, `IWCI_CPUS` when the job has `cpus:` (the vCPUs it holds),
plus `PWD` set
to their `cwd`. That is the only way a plain WASI tool learns its working
directory: Go's `wasip1` port reads it, and a wasi-libc tool must (see
[Known limitations](#known-limitations)). A `run:` script and what it starts
also see `SHELL=/bin/bash` (unless the job or its environment sets one), and
a user database that agrees: `/etc/passwd` and `/etc/group` with `root`
(uid and gid 0, home `/root`, shell `/bin/bash`) and `nobody`, so Node's
`os.userInfo()`, Python's `pwd` and Go's `os/user` answer for the root a job
runs as. They sit under the environment's own files, so an environment that
brings a user database keeps it. Installers add their own: Go
jobs get `GOMODCACHE`, `GOPROXY=off`, `GOFLAGS=-mod=readonly` and friends,
Cargo jobs `CARGO_NET_OFFLINE=true`.

On a warm cache, a five-job pipeline (bash, a dynamic matrix, gofmt with a
commit) runs in about 0.35 s.

## Caching

Everything a run builds is cached under `--cache`, so the second run of a
commit, and of most commits after it, does almost nothing:

| What             | Kept under  | Keyed by                                                                                                                                                                                                                                                                                                                                 |
| ---------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| git objects      | `git/`      | One repository per remote (the run's, and Composer packages and Bundler `GIT` sources fetched by commit). A commit already there costs no network.                                                                                                                                                                                       |
| downloads        | `deps/`     | The lockfile's hash: npm `integrity`, Cargo `checksum`, Go's `h1:` from `go.sum` (checked over the zip's files), a pip lock's `sha256`, a Composer dist's `shasum`, a `Gemfile.lock`'s `CHECKSUMS`; for a WebAssembly build installed in place of a native npm package, the integrity its registry publishes. Re-verified on every read. |
| installs         | `installs/` | What the install read. See below.                                                                                                                                                                                                                                                                                                        |
| compiled modules | `modules/`  | The module's sha256 and the Wasmer version, compiler and CPU features.                                                                                                                                                                                                                                                                   |
| tools from R2    | `objects/`  | sha256.                                                                                                                                                                                                                                                                                                                                  |

**Installs** (`node_modules`, the `GOMODCACHE`, `vendor/`, a Python user
site, `vendor/bundle`) are cached whole. An install runs in a layer over the checkout that records every read
reaching the checkout, including files it looked for and did not find, and
keeps every write to itself. Both are stored, and a later run reuses the
result only when every recorded read still sees the same thing. So a bumped
lockfile, an edited patch file or a newly added `.npmrc` is a miss, without
any installer having to list its inputs. A runner process keeps recent
installs in memory and replays them by sharing buffers. On disk an install
is kept **unpacked** while it is in use: its files' bytes back to back
after an index, with a SHA-256 per 8 MiB. A new process restores one by
mapping the file and checking the hashes on every core, with no decoding
and no copy, so the restored files are page cache the kernel can reclaim
rather than the runner's own memory. Infrawrench's own `node_modules` (1.8
GB in 209,000 files) is read and checked in 0.16 s and in the workspace 1 s
later. An install nobody has used for `--keep-installs-unpacked` (default
`24h`, on `run` and `serve`) is **packed** into one zstd stream with a
checksum (371 MB for that one, about 3 s) and its unpacked copy removed;
the next use unpacks it again, 1.2 s more, and keeps both until it goes
unused again. `iwci serve` packs in the background at start and every ten
minutes, `iwci run` after its run. Each file's modification time is the
install's last use, so the window survives a restart. A damaged file of
either kind, or one an older runner wrote, is a miss. An install's key
names its installer and that installer's version
(`iwci_deps::cache::Installer::version`), which is bumped in the same
change as anything that alters what the installer writes for the same
files, so a runner never replays an install an older build of the
installer made. Those, and installs a runner cached before keys recorded
themselves, are removed by the next packing pass. Disk use is bounded
per install (installer, directory and options): the four most recently used
states of its inputs are kept, each unpacked at its full size while in use
(plus its packed copy, if it has been packed before) and packed after, so a
runner holds about the raw size of the installs it ran in the last day. In
the end-to-end run above, pnpm and Go together took 4.3 s cold (downloads,
unpacking and first compilation) and came from the cache in 0.25 s for the
whole pipeline.

## Limits

`--cpus <n> --jobs-per-cpu <k> --memory <size>` (or `IWCI_CPUS`,
`IWCI_JOBS_PER_CPU` and `IWCI_MEMORY`; flags win) limit the whole runner:

- **Slots.** The runner has `cpus × jobs-per-cpu` job slots, shared by
  every run it is doing, whatever repository or owner each is for. Four
  jobs share a vCPU by default: CI work waits on its subprocesses and its
  files often enough that a core interleaves several jobs better than it
  runs one, and the operating system time-slices them. `--cpus` also sizes
  the runtime's threads, the pool Wasmer compiles on and the installers'
  threads. A WASIX program's own threads and subprocesses (bash running
  `sed`) are not capped, because a script waiting on its child would
  deadlock. Default: the machine's cores.
- **`cpus:`** gives a job whole vCPUs instead of a share of one: it holds
  `cpus × jobs-per-cpu` slots, every slot of that many vCPUs (all of the
  runner's when it asks for more than there are; `iwci run` has a slot per
  vCPU). While it waits for them no job takes a slot, so jobs of one slot
  coming and going cannot keep it waiting; one such job gathers at a time,
  and the others wait behind it. A helper of a split run starts one only
  when all its slots are free. The job is told the number it holds:
  `IWCI_CPUS`, and the CPU count below. A sandboxed job's sandbox has that
  many CPUs (gVisor's `--cpu-num`), with its cgroup's `cpu.weight` that of
  as many one-slot jobs as it holds slots; gVisor runs its kernel's threads
  on that many, which caps such a job at about that much CPU time (four
  busy threads of Bun took 2.8 times as long as one at `cpus: 2` on a
  runner with four free). A WASIX job is not capped: CPU time no other
  job wants is still its to use, as for any job.
- **The CPU count** a job is told is its `cpus:`, or 1 without: a slot is
  `1 / jobs-per-cpu` of a vCPU, which rounds up to one, whatever
  `--jobs-per-cpu` is. Told the cores of the runner's machine (48 on a
  production runner), a job of a quarter of a vCPU had `pytest -n auto`,
  vitest, Jest, cargo and every tool that sizes a pool from the count start
  a worker per core, each with its own memory. Every way a program asks
  says the same: the count WASIX reports (`thread_parallelism`, which
  `nproc`, Python's `os.cpu_count()`, `os.process_cpu_count()` and
  `multiprocessing.cpu_count()`, Node's `os.availableParallelism()` and
  `navigator.hardwareConcurrency` read), `/proc/cpuinfo` (below, and so
  psutil), and in a sandbox a native program's affinity (Bun's
  `navigator.hardwareConcurrency` and `availableParallelism()`, `nproc`,
  Rust's `available_parallelism`, Go's `runtime.NumCPU`). Only the count
  changes: a job without `cpus:` still uses whatever CPU time no other job
  wants, and its sandbox keeps the runner's CPUs (gVisor does not pin a
  thread to its affinity, so four busy threads of Bun told one CPU took
  1.6 times as long as one, as before). Three counts do not follow:
  Node's `os.cpus()` lists one CPU whatever the job holds (Edge.js has no
  CPU list); Go's WebAssembly port counts one CPU (`runtime.NumCPU`,
  `GOMAXPROCS`), its programs running on one thread; and in a sandbox
  without `cpus:`, what gVisor itself lists, `/proc/cpuinfo`,
  `/sys/devices/system/cpu` and so Bun's `os.cpus()` and the C library's
  `sysconf(_SC_NPROCESSORS_ONLN)`, is the sandbox's CPUs (the runner's
  `--cpus`). A [Linux machine](#linux-machines) is told its own vCPUs,
  which are real ones, more than its `cpus:` when it may use idle CPUs,
  and held to its `cpus:` share when the host is busy.
- **`/proc/cpuinfo`** is the one file the runner puts in a job's `/proc`
  (WASIX has no procfs): a `processor` section per CPU the job is told, all
  cores of one package (`physical id`, `siblings`, `core id`,
  `cpu cores`), which is what psutil's `cpu_count(logical=False)` reads,
  and so pytest-xdist's `-n auto` when psutil is installed. There is no
  `/proc/stat`, `/proc/self` or `/sys`. Node's `os.cpus()` reads none of
  them: Edge.js builds libuv for WASI without its CPU list and answers
  with one CPU. Under it, `/proc/iwci` is the runner's own (modes, ports,
  native programs).
- **`--memory`** is a budget across running jobs. A job reserves its
  `memory:` before it starts and waits until that fits, also when other
  runs hold the memory (any run giving memory back wakes the rest); a job
  asking for more than the whole budget is an error, not a hang. Which
  of a run's waiting jobs gets memory first is its [job order](#job-order):
  a job further down starts ahead of the first only when that does not keep
  the first waiting. The reservation
  stands for the job's program and its files together. The frozen workspace
  snapshots are not counted: they are built once and shared. Default: no
  budget for `iwci run`; see `--memory-reserve` for `iwci serve`.
- **`--memory-admission`** (or `IWCI_MEMORY_ADMISSION`; `limit`, the
  default, or `estimate`) is what a job reserves of `--memory`. With
  `limit` it is the job's `memory:`, as above. Jobs hold far less than
  that: measured on this repository's Test pipeline, a Vitest suite held
  15 to 28% of its `memory:` and `tsc` 35 to 70%, because `memory:` is
  sized from `peak_memory_mib`, which charges every V8 heap for the room it
  may grow to, and with room above that for a bad run. So a runner that
  reserves `memory:` queues jobs behind memory nothing is using. With
  `estimate`:
  - **A job reserves what it is expected to hold**: what it held the last
    times it ran (`held_memory_mib`, below) and half as much again, at
    least 256 MiB and never more than its `memory:`. The margin means that
    with every estimate right, the running jobs hold two thirds of what is
    reserved. What a job held is remembered per job id beside its expected
    time ([Job order](#job-order)): a run that held more replaces what was
    remembered at once, and one that held less lowers it by a quarter of
    the difference, so one light run (a suite that failed early) does not
    undo it.
  - **A job with no history reserves its `memory:`**, as does every job
    when the history cannot be read.
  - **Nothing about the job changes.** It is held to its `memory:` exactly
    as before (linear memory, V8 heaps, files), billed for it
    (`memory_mib`), and refused as before when its `memory:` is more than
    the whole budget.
  - **A job that comes to hold more than it reserved is topped up at
    once**: when what it holds is within an eighth of its reservation, the
    reservation is raised to what it holds and a quarter more, up to its
    `memory:`, whether or not the budget has that much. The job is never
    paused for it. A paused job gives nothing back, its timeout and its
    stall check go on counting, the places memory is asked for (a program
    growing its memory, V8 in a garbage collection) are not places a
    thread can wait, and jobs that passed their estimates together would
    wait on each other. Instead the budget goes over, by no more than the
    running jobs' `memory:` allow, and **no job starts until enough have
    ended to bring it back under**: the queue takes the wait, not the job
    that was wrong.
  - **No job starts while the host is short of memory**: less than an
    eighth of its memory available (`MemAvailable`), or programs stalled
    on memory for a tenth of the last ten seconds (`some avg10` of
    `/proc/pressure/memory`, or of the service's own cgroup). It is read
    at most four times a second, and looked at again every half second
    while jobs wait on it. The one exception is a runner with no job
    running at all, which starts the first whatever the host says, so a
    host kept short by something else still gets through its runs one job
    at a time.
  - **It wants swap under it.** The estimate is the bet that jobs go on
    holding what they held; the budget no longer bounds what they can hold
    (that is the sum of the running jobs' `memory:`, three to five times
    the budget on this repository). The guard above stops the runner
    adding to a host that is short, but cannot take memory back from jobs
    already running, so the host should have compressed swap in RAM (zram)
    for the kernel to fall back on: `infra/ci-runners` sets it up with the
    option (`zram`, with why each setting is what it is). Without swap a
    host that runs out kills the runner and every run on it.
  - `iwci serve` says at start that it admits by estimate, and
    `/v1/capacity` says so too (`memory_admission`, and `memory_short`
    while the host is short). `memory_used` and `memory_waiting` are then
    what jobs reserve, which is what the proxy should place by.

  Measured on ci-2 (16 vCPUs, the live 25.7 GiB budget, zram under it)
  with one pull request's worth of this repository's Test pipeline: 30
  jobs with 95 GiB of `memory:` between them, which peaked at 50 GiB as
  `peak_memory_mib` counts and held 29 GiB as `held_memory_mib` does.
  By `memory:` the run took 95 to 100 s with 690 to 916 job-seconds queued
  for memory; by estimate 98 to 103 s with 159 to 165, and the host used
  22.6 GiB at most where it had used 20. So one run alone ends no sooner:
  those jobs already keep 16 cores busy, and the six longest suites took
  414 to 420 s between them side by side where they took 334 to 364 s
  queued behind each other. `memory:` at 4 to 6 GiB a suite was also what
  kept the suites from all running at once. The gain is for runs that
  overlap: two such runs started 5 s apart on one runner (a 22.5 GiB
  budget) took 132 and 206 s by `memory:` and 127 and 187 s by estimate.
  Nothing was swapped in any of them. `limit` is the default until the
  pool has run with it.

- **`--memory-reserve`** (or `IWCI_MEMORY_RESERVE`, `iwci serve` only,
  default `5GiB`) is what the server keeps for itself outside the job
  budget: the compiled modules it keeps in memory (below; the server says
  so at start when their budgets do not fit in it), the environments jobs
  are using, workspace snapshots, logs. Jobs run inside the server's process, so the job budget
  is held to the host's memory (or the service's cgroup `memory.max`, if
  lower) less this reserve, and without `--memory` it is all of that. A
  `--memory` larger than that is lowered, and the server says so when it
  starts. It logs its resident and anonymous memory against the budget
  every ten minutes, and at once when its anonymous memory beyond what jobs
  have reserved passes the reserve (`iwci serve: memory: ...`), and
  `/v1/capacity` reports the same numbers. Every half minute it lets go of
  what no job uses: finished runs' reports and logs five minutes after they
  end (the reports stay in the store), and the allocator's free memory. It
  fixes glibc's allocator thresholds (a 2 MiB trim threshold) so that
  includes the top of every thread's arena, which glibc's own adjustment
  stops trimming after the first large block it frees (#1066).
- **A Node job's JavaScript heaps count against its own `memory:`, and
  nothing else (#1158).** Every `node` and worker thread of a job is an
  isolate of the runner's one V8, with a pointer-compression cage of its
  own, so no address space is shared between jobs. Each isolate is charged
  to its job's `memory:` for the most its heap may hold: an old generation
  that starts at 256 MiB (64 MiB for a worker thread) and grows by half
  through grants the job's `memory:` has room for, a 48 MiB young
  generation (all V8 can use of one with the runner's 16 MiB semi-spaces;
  left uncharged where less than 192 MiB of `memory:` is there to plan
  with) and 24 MiB of overhead and slack. A heap the job's `memory:` cannot
  grow is stopped, a `node` it has no room for is refused, and the job is
  told so. One heap grows to 3.5 GiB at most, whatever `memory:` is left:
  its cage is 4 GiB, and a job that needs more JavaScript heap than that
  has to split it across `node`s or worker threads (its note says so).
  Since every job reserves its `memory:` out of `--memory` before
  it starts, the heaps of all jobs together stay inside the job budget, and
  so inside the host less `--memory-reserve`: that is what keeps Node jobs
  from exhausting the host, however many run. (With
  `--memory-admission estimate` jobs reserve less than their `memory:`,
  and what keeps the host is the top-up, the pressure guard and swap
  described above.) The one thing outside it is
  the heap of an isolate V8 ran out of memory in (below): it stays mapped
  after its job has given its `memory:` back, in the server's own memory,
  and `iwci serve` restarts before such heaps hold a quarter of
  `--memory-reserve` (see
  [Deploying, draining and updating](#deploying-draining-and-updating)).
  Until V8 15.9 every isolate shared one 4 GiB cage, which the runner held
  to an account of its own with waits and refusals; that is gone, and more
  `--memory` now does buy more JavaScript heap.
- **Compiled modules in memory.** A module a job starts that is not in
  memory loads from the disk cache: on ci-1 that adds about 0.5 s to a
  `node` start (Edge.js is a 92 MiB artifact) and tens of milliseconds to a
  `bash` or `tsc` one. Wasmer frees a module's native code only with the
  engine it was loaded into, so every module is loaded into an engine of
  its own and can be freed on its own. Two settings decide what stays,
  both counted as the size of the modules' artifacts:
  - **`--pin-module-under`** (or `IWCI_PIN_MODULE_UNDER`, default `64MiB`,
    `0` for none) and **`--pinned-module-memory`** (or
    `IWCI_PINNED_MODULE_MEMORY`, default `512MiB`): a module whose artifact
    is no larger than the first is pinned, loaded once and kept for the
    life of the process, while the pinned modules together stay within
    the second. bash (10 MiB), coreutils (34 MiB), tsc-rs (33 MiB), git,
    gofmt and oxfmt are all under it, and every job of an environment
    starts several of them. A small module past the pinned budget joins
    the LRU instead.
  - **`--module-memory`** (or `IWCI_MODULE_MEMORY`, default `2GiB`): every
    other module (each Edge.js version, Python, PHP, Go, ClickHouse) is in
    one LRU, weighed by its size. Once the modules in it pass this, the
    least recently used of those no job is using are freed until it fits;
    the default holds several Node versions beside the other environments
    a runner sees. One budget rather than one per kind, so a runner that
    runs mostly Node keeps more Node versions, and one that runs Python
    keeps Python, with nothing set aside for whatever is idle.

  A job never loses a module it is using: it holds every module it got
  until its last process ends, so the LRU can be over its budget while
  jobs use more than it holds, and frees the excess once they end (at the
  next load or within 30 seconds). Both budgets count against
  `--memory-reserve`, and `/v1/capacity` reports each module, pinned or
  in the LRU, in use or not (see [HTTP API](#http-api-iwci-serve)).

- **A task cache lookup takes neither.** A `task-cache:` job holds a slot
  and its `memory:` only if it misses and runs (see
  [The task cache](#the-task-cache)).
- **`--stall-after`** (or `IWCI_STALL_AFTER`, default `5m`, `0` for
  never) stops a job that has written no output and used no CPU time for
  that long, instead of letting it hold its slot until its timeout. Its
  report's reason starts `stalled: no output and no CPU use for`, and its
  `execution.stalled_after` holds the seconds. CPU time is read from the
  CPU clock of every thread working for the job: the ones running its
  processes and their threads (bash and each command it spawns, libuv's
  pool, `worker_threads`), the one driving the job, and V8's worker
  threads while they run its garbage collection or background
  compilation. A process being instantiated counts as work as well, and
  so does a module being loaded or compiled, for every job at once: a job
  that needs the same module waits for it. So a silent
  compile or test run keeps using CPU and is never stopped, and a process
  waiting on a wake-up that never comes (#938) is. Under 2% of one core
  over the window (six seconds in five minutes) counts as none: a hung
  program's timers still wake it, and each wake-up costs a guest about a
  quarter of a millisecond, so a hung Vitest used a third of a percent
  (#986). Waiting is not work: a job that only sleeps or waits on the
  network in silence for that long is stopped too, so print something now
  and then. Measured on Linux only; elsewhere jobs wait for their timeout.
  tsc jobs are not watched.
- **A job's `timeout:`** is at most 6 hours (`MAX_TIMEOUT_SECS` in
  `iwci-spec`). The cap is not a billing rule: a job is billed for the
  time it runs, and neither the proxy nor the app holds a plan to less.
  It is what a runner promises the things that stop it: a drain (a
  signal, an update, `POST /v1/drain`) waits for the longest job, so a
  systemd unit's `TimeoutStopSec` covers it (`infra/ci-runners` sets 6
  hours and 5 minutes), and an update waits that long behind one. Raising
  it again means raising those with it. Credentials the app lends a job
  are minted for 4 hours from dispatch (less where a provider caps them),
  so a job longer than that should not need them near its end.

Inside a job, `memory:` holds its program memory (Wasmer's linear-memory
limit) and, separately, the files it writes, which start in memory. That is
every file it writes, in `/tmp` and in its environment's directories
(`GOCACHE`) too. Once they come to half its `memory:`, the files read or
written least recently move, whole, to the runner's disk (unlinked files
under the cache directory's `spill/`) until those in memory are back under
three quarters of that half; a file on disk stays there until it is
truncated to nothing. What a job writes is held to the runner's
`--spill-disk` (20 GiB by default, or its `memory:` if that is more), and a
write over it is refused before any of it lands, as a full disk refuses
one; the job's report says so. With `--spill-disk 0` every file stays in
memory and is held to `memory:`, as before.

**Sizing `memory:`.** A job's report says what it used beside what it
reserved (`memory_mib`): `peak_memory_mib` is the most it held at once,
adding up the linear memories of its programs and its services (every
process has one, each at the size it had grown to), the room its V8 heaps
had reserved (read five times a second, so a heap that lived for less can
be missed) and the files it had written in memory (at most half its
`memory:` when they spill), each at its own peak. A `memory:`
at or above it would have refused the job nothing; leave room above it,
since a suite's peak moves from run to run and with what else shares the
runner. `queued_ms` is how long the job waited, once its `needs` had
finished and its task cache had missed, for the runner's memory to have
room for its `memory:` and then for a job slot: a pipeline whose jobs
queue for long while the runner's cores are idle reserves more than it
uses. Neither is set for a job that did not run here (a task cache hit, a
skipped job, a cloud job).

`held_memory_mib` is the most of the runner's memory the job held at once:
the same sum, but with each V8 heap at what it had committed after its last
garbage collection (V8's `total_heap_size`) rather than the room it had
reserved. For a job that runs no JavaScript it equals `peak_memory_mib`;
for a Node job it is a half to a fifth of it, since a `node` reserves
256 MiB of old generation before it has allocated anything and a suite's
workers each reserve their own. Linear memories count at the size they
have grown to, which for the jobs measured is within a few hundred MiB of
what is resident. Do not size `memory:` from it: a heap is stopped by the
room it has reserved, which is what `peak_memory_mib` counts.
`held_memory_mib` is what a runner that admits by estimate reserves from
(`--memory-admission`, above). Left out, like the others, for a job that
did not run here.

A Node job's V8 heaps, one per `node` and per worker thread, and the
`ArrayBuffer` memory they share are held to its `memory:` too. When a heap
cannot grow, its JavaScript is stopped and the runner ends the job; when a
`node` or worker thread cannot start, or a buffer is refused, the program
gets an error to handle (`ERR_WORKER_INIT_FAILED`, "Failed to initialize
runtime environment"). Either way, a job that fails then has
`out_of_memory: true`, a reason that says it ran out of its memory (beside
a timeout or a stall, when it hung waiting on a worker that never started),
and a note at the end of its stderr saying which of these happened (#964).
A Vitest suite that forks a `node` per test file needs room for that many
heaps at once (`--maxWorkers`). One job's heap running out never ends the
runner (#972, see `vendor/README.md`).

### A job that dies of a signal

A program killed by a signal says only which one: wasix-libc prints
`Program recieved fatal signal: Bad system call` and exits with 127 (or the
host ends it with 128 plus the signal), and by then nothing shows who sent
it (#955). The runner keeps, for every job, the last signals its processes
sent (`raise`, `kill`, `abort`) with the syscalls the sending thread made
just before and how its task began, the signals delivered to a handler,
and the syscalls that returned `ENOSYS` or `ENOTSUP`, and when a job ends
that way it adds them to the end of the job's stderr:

```text
Program recieved fatal signal: Bad system call
iwci: the job exited with 127 after a signal. What the runner saw of it (#955):
  0ms before the end, a guest called proc_signal(pid=1 sig=Signal::Sigsys)
    its thread's syscalls before that: proc_id x2 proc_parent stack_checkpoint x2 fd_filestat_get stack_checkpoint x6
    its thread's task had started 48 syscalls before
  0ms before the end, delivered to a handler: pid=1 signal=Signal::Sigsys
  0ms before the end, a guest called thread_signal(tid=1073741823 sig=Signal::Sigabrt)
    its thread's syscalls before that: proc_parent stack_checkpoint x2 fd_filestat_get stack_checkpoint x6 callback_signal fd_write
    its thread's task had started 50 syscalls before
  no syscall returned ENOSYS or ENOTSUP
```

The `thread_signal` with `Sigabrt` is `abort()`, which is how wasix-libc
ends a process after a fatal signal. A thread's task is the process or
guest thread it runs: it either `started` there or `resumed from a deep
sleep`, a wait long enough that wasmer-wasix unwound its stack, gave the
host thread back and later rebuilt it on another. `[task start]` among
the syscalls is where that happened, and `[deep sleep]` where a thread
went into one. A signal that was delivered
without a guest having sent it came from the host runtime, and one that
libc names but that was never delivered was raised inside the guest; the
lines say which. A job that fails any other way gets nothing added.

A crash is added the same way. When a command the script runs, or one
thread of a process, traps, the script may carry on and fail somewhere
else, and wasmer-wasix prints the trap only on the runner's own stderr;
the job's stderr gets `iwci: a process or thread of the job crashed, which
its exit status (1) does not say:` and the trap.

The lines are part of the job's stderr, so they are in the live log and
the report and are masked like the rest of it. The signal lines hold
syscall names, ids, signal names and error names, never the job's own
text; a trap's lines can name functions of the job's module.
`iwci-runtime/src/signals.rs` is the recorder, a `tracing` subscriber over
what wasmer-wasix already traces. It reads every syscall's return value;
`IWCI_SIGNAL_LOG=0` turns it off.

## HTTP API (`iwci serve`)

`iwci serve` runs the same runner as a service. Every route but `/healthz`
needs `Authorization: Bearer <key>`, with the key from `IWCI_SERVER_KEY`
(at least 32 characters). It listens on loopback unless `--listen` says
otherwise. Runners are meant to sit behind a plain load balancer: reports,
billing records and caches go to the shared object store, so any runner can
answer for any owner, and a full runner says so instead of queueing.

Each connection is served on a thread of its own for as long as it is open,
its requests in turn (a `?wait=true` run holds its connection until the run
ends), so a client's keep-alive connections are each answered at once (on
tiny_http's connection pool, which this replaced, one could go unread until
another closed). Up to 1,024 connections are open at once. A cloud job's
machine, known by its claim token, holds at most 16 of them, and requests
without a credential 64 between them; a request on one more is answered
`429` with `Retry-After`. The JSON bodies the routes read (each at most
1 MiB) are held to 256 MiB across every connection, and one that finds no
room within 10 s is answered `503` with `Retry-After`; an artifact upload
streams through and holds none. A connection idle for 5 minutes is closed.

| Route                                   | Does                                                                                                                                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                          | `200 ok`, unauthenticated.                                                                                                                                                             |
| `GET /v1/capacity`                      | Slots (total, free), active runs, memory reserved and waited for, the process's own memory (below), V8's out-of-memory losses (below), the `platforms` it runs, and its cores (below). |
| `POST /v1/runs[?wait=true]`             | Runs a request (below): `202` with an id, or with `wait=true` the result when done. With `notify`, posts each change of the run's state to the caller (below).                         |
| `GET /v1/runs/{id}[?owner=]`            | A run's state and report, and while it runs its `progress` (each pipeline's jobs and their states so far); `?owner=` reads it from the store when this runner lacks it.                |
| `GET /v1/runs/{id}/logs`                | The run's log as Server-Sent Events: everything so far, then live until it ends.                                                                                                       |
| `POST /v1/runs/{id}/cancel`             | Cancels a run on this runner, or only some of its pipelines (below).                                                                                                                   |
| `GET /v1/runs/{id}/jobs[/{job}]`        | The run's cloud jobs and their state, nothing secret (below).                                                                                                                          |
| `POST /v1/runs/{id}/jobs/{job}/claim`   | Claims a cloud job for its executor: the spec, the environment with its secrets, a claim token (below).                                                                                |
| `POST /v1/runs/{id}/jobs/{job}/log`     | A cloud job's output; every call renews the claim's lease.                                                                                                                             |
| `POST /v1/runs/{id}/jobs/{job}/finish`  | How a cloud job went.                                                                                                                                                                  |
| `GET .../jobs/{job}/inputs?claim=`      | A cloud job's input artifacts, a tar archive. The claim token instead of the key.                                                                                                      |
| `PUT .../jobs/{job}/artifacts?claim=`   | A cloud job's own artifacts, a tar archive. The claim token instead of the key.                                                                                                        |
| `POST /v1/concurrency`                  | The pipelines a request (below) would run and each one's `concurrency:` group, without running anything (below).                                                                       |
| `POST /v1/prepare`                      | Warms a request's clone, dependency installs and tools without running a job.                                                                                                          |
| `GET /v1/storage/{owner}[?quota=]`      | The owner's storage (caches and downloads), total and per repository, against its quota.                                                                                               |
| `DELETE /v1/storage/{owner}/{repo-id}`  | Deletes one repository's caches, never its downloads (below), and answers what went.                                                                                                   |
| `GET /v1/usage/{owner}[?month=YYYY-MM]` | The owner's billed usage for a month, total and per repository.                                                                                                                        |
| `POST /v1/schedules/read`               | A repository's scheduled pipelines on a branch (file, name, crons, the file's text and its `platforms`), and its `manual` ones (file, name and inputs).                                |
| `POST /v1/drain`                        | Stops taking runs; running ones finish. `/v1/capacity` shows `draining`.                                                                                                               |

`/v1/capacity`'s cores, for the proxy's placement (`crate::host`):
`core_speed` (how fast one core is, from a fixed single-threaded
workload timed at start, best of five; only a ratio between runners means
anything), `cores` (what jobs can keep busy at full speed: the physical
cores and a quarter for each further hardware thread, at most `cpus`),
`cores_physical`, `cpu_busy` (busy CPUs now, a moving average of
`/proc/stat` over about two seconds) and `store_mbps` (how fast it reads
objects of 16 MiB or more from the store, round trip included; `null`
until it has read one). Each is `null` where the host cannot say.

A request body (for `runs` and `prepare`):

```json
{
  "repo": "https://github.com/acme/web",
  "branch": "main",
  "sha": "optional: a commit; without it, the branch's head",
  "event": "push, pull-request, schedule or manual",
  "base": "optional: commit to diff against for paths: and changed()",
  "owner": "optional: defaults to github.com-acme",
  "repo-id": "optional: defaults to web",
  "default-branch": "main",
  "storage-quota": "10GiB, or bytes; overrides the server's --storage-quota",
  "pipeline": "optional: a pipeline file's text, run instead of the repository's",
  "pipeline-file": "a manual run's file to run, such as .infrawrench/ci/deploy.yml (or send pipeline instead)",
  "inputs": { "zone": "optional, a manual run's only: a string, a boolean or a number each" },
  "ref": "optional: the ref the commit is reachable from, such as refs/pull/12/head; default refs/heads/<branch>",
  "token": "optional: for a private repository; never stored or echoed",
  "secrets": { "NPM_TOKEN": "optional: never stored or echoed, masked in output" },
  "vars": { "REGION": "optional: for ${{ vars.<name> }}" },
  "no-task-cache": "optional: true runs every task-cache: job; passes still save",
  "trusted": "optional: false for a pull request from a fork; default false for a pull request, true otherwise",
  "lent": "optional: connections, SSH keys, resource outputs, environment files and secret files lent to the jobs, by name (below)",
  "split": "optional: { \"runner\": \"ci-1\" } shares the run; { \"of\": \"<run id>\", \"runner\": \"ci-2\" } helps another runner's run (below)",
  "notify": "optional, runs only: { \"url\": \"https://app.example/api/ci-notify/runs/<id>\", \"token\": \"<bearer>\" }; where to post each change of the run's state (below)"
}
```

`lent` is what the app lends the run's jobs (see
[Connections, SSH keys and resources](#connections-ssh-keys-and-resources)).
Like `secrets` it is never stored, echoed or put in a plan, every secret in
it is masked, and an untrusted run is given none of it:

```json
{
  "connections": {
    "Production cluster": {
      "env": { "KUBECONFIG": [{ "text": "/root/.kube/config" }] },
      "files": [
        {
          "path": "/root/.kube/config",
          "mode": "600",
          "content": [
            { "text": "apiVersion: v1\nkind: Config\nusers:\n- name: ci\n  user:\n    token: " },
            { "secret": "<a short-lived token>" }
          ]
        }
      ]
    },
    "staging": { "refused": "staging is not lent to CI for acme/web on feature/x" }
  },
  "ssh-keys": {
    "deploy": {
      "files": [{ "path": "/root/.ssh/id_deploy", "content": "<the private key>" }]
    }
  },
  "resources": {
    "prod-db": {
      "outputs": { "connectionString": "<value>" },
      "refused-outputs": { "adminPassword": "adminPassword of prod-db is not granted to CI" }
    },
    "r2-assets": { "env": { "AWS_ACCESS_KEY_ID": "<value>", "AWS_SECRET_ACCESS_KEY": "<value>" } },
    "stripe-key": { "refused": "stripe-key is not granted to CI for acme/web" }
  },
  "env-files": {
    "{\"path\":\".infraenv\",\"environment\":\"staging\"}": {
      "env": {
        "NODE_ENV": [{ "text": "staging" }],
        "DATABASE_URL": "<a granted resource's output>"
      },
      "secrets": { "STRIPE_KEY": "STRIPE_SECRET_KEY" }
    },
    "{\"path\":\".infraenv\"}": {
      "refused": "`CACHE_URL` in .infraenv reads restUrl of cache (upstash/redis), which is not granted to CI; grant cache to CI with the output restUrl for acme/web"
    }
  },
  "secret-files": {
    "config/prod.yaml": { "content": "<the plaintext, base64>", "mode": "structured" },
    "deploy/id_ed25519": {
      "refused": "secret files of acme/web are not lent to CI on feature/x; an administrator turns on Lend secret files to CI for the branch"
    }
  },
  "github-token": {
    "contents=write,pull-requests=write": {
      "env": {
        "GH_TOKEN": "<an installation token>",
        "GITHUB_TOKEN": "<an installation token>",
        "GH_REPO": [{ "text": "acme/web" }],
        "GIT_CONFIG_GLOBAL": [{ "text": "/root/.gitconfig" }],
        "GIT_TERMINAL_PROMPT": [{ "text": "0" }]
      },
      "files": [
        {
          "path": "/root/.gitconfig",
          "content": [
            {
              "text": "[http \"https://github.com/acme/web\"]\n\textraheader = AUTHORIZATION: basic "
            },
            { "secret": "<base64 of x-access-token:the token>" },
            { "text": "\n" }
          ]
        }
      ],
      "expires-at": 1794920400
    },
    "issues=write": {
      "refused": "the Infrawrench GitHub App's installation on acme does not have issues: write"
    }
  }
}
```

- **Values.** A string is secret as a whole. A list of parts says which
  pieces are: `{ "text": ... }` is shown as it is, `{ "secret": ... }` is
  masked. Each value is at most 64 KiB, without a NUL byte.
- **Files.** `path` is absolute, without `..`, and not under `/iwci`,
  `/dev`, `/proc`, `/usr/local/lib/iwci`, `/tmp/workflow` or the job's
  clone (a job whose file would land in its clone fails); `mode` is octal,
  default `600`; up to 16 per entry. Two entries the same job names that
  write one path (an SSH host's `~/.ssh/config` entry and a key's) are
  joined in the order the job lists them, connections before keys, with
  the stricter mode.
- **Variables** may not be `IWCI_*`. A connection's and key's come first,
  then `env-from`'s, then `env-files`', then the job's own `env:`, which
  wins.
- **Refusals.** `refused` (1 to 1024 characters) instead of the material,
  or `refused-outputs` per output, is what a job that names it fails with.
  A name the job uses that `lent` does not have fails it as "connection
  `X` was not lent to this run".
- **GitHub tokens** are keyed by the permissions jobs ask for, in order,
  `name=level` joined by commas (`contents=write,pull-requests=write`);
  a job is given the entry for exactly its own `github-token:`.
- **Environment files** are keyed by the job's `env-file:` as compact JSON:
  `path`, then `environment` and `vars` (sorted by name) when set, such as
  `{"path":".infraenv","environment":"staging"}`; a job is given the entry
  for exactly its own. `env` is the variables the app resolved; `secrets`
  names, per variable, a secret of the request's `secrets` (the
  repository's CI secrets), filled in when the job starts and masked. A
  secret the request does not have fails the job. Up to 2,000 variables per
  file. A runner before 0.3.45 refuses a request with `env-files`, and a
  pipeline with `env-file:`, rather than run without them.
- **Secret files** are keyed by their path relative to the repository's
  root, exactly as a job's `secret-files:` lists it (the same rule applies
  to the key). `content` is the file's bytes in standard base64 with
  padding, at most 64 KiB decoded, and `mode` is how the forge stored it:
  `file` (secret as a whole) or `structured` (keys kept visible), which
  decides what is masked (see [Secret files](#secret-files)). A job is
  given the entry for each path it names; one missing fails it as "secret
  file `config/prod.yaml` was not lent to this run". A runner without
  secret files refuses a request with `secret-files`, and a pipeline with
  `secret-files:`, rather than run without them.
- **Expiry.** `expires-at` (seconds since the Unix epoch), on any
  connection, key or token entry: a job that names it and starts less than
  a minute before then fails with that reason, and one whose timeout ends
  after it gets a note in its report.
- Up to 64 entries of each kind; the whole body is at most 1 MiB, which
  bounds a request's secret files together too.

- **Notices.** With `notify`, the runner posts
  `{ "run": "<its id>", "state": "running" }` to `url`, with
  `Authorization: Bearer <token>`, as each pipeline and each job starts
  and ends (never for output), at most once a second, changes in between
  being one notice; and `{ "run": ..., "state": "finished" }` (or
  `"error"`) once the run has ended and its entry and report are recorded,
  so a `GET /v1/runs/{id}` that follows finds it ended. Notices of a run go
  one at a time, each after the caller answered the last (or 30 s passed).
  A notice while it runs is tried once. The last is tried again for two
  minutes while the caller cannot be reached or answers `409`, `425`,
  `429` or `5xx`, then left to the caller's polling; any other answer ends
  it. A drain waits for it (`/v1/capacity` does not count it as a run).
  Redirects are not followed. `url` must be `https` to a host name, never
  an IP address or `localhost` (`400` otherwise, before the run starts);
  `token` is 1 to 512 printable characters without spaces, and is never
  stored, echoed or logged. A notice carries nothing the caller has to
  trust: it reads the run as it always does. An offer to help (`split.of`)
  ignores `notify`. `/v1/capacity` says `"notify": true` on a runner that
  takes the field; a runner from before refuses a request with it, so send
  it to no other.
- **Capacity.** A run is admitted when a slot is free and fewer runs are
  active than there are slots; otherwise `429` with `Retry-After` and the
  current capacity, so the balancer can try another runner. `prepare` takes
  a slot while it works and is refused the same way.
- **Split runs.** `"split": { "runner": "<name>" }` in a run's request
  lets its pipelines be shared (see [Split runs](#split-runs)); `runner`
  is what this runner is called in
  claims and reports, and one is made up when it is left out. The same
  request with `"split": { "of": "<run id>", "runner": "<name>" }`, sent
  to another runner, is an offer to help the run of that id (its id on the
  runner that has it). It answers `202` with an id of its own, takes no
  slot, and counts in none of `runs_active`, `slots_free`, `memory_used`
  or `memory_waiting`. It needs neither `secrets` nor `lent` and uses
  neither if sent (the secrets come sealed from the run's runner once it
  joins); it needs no `sha`, since it runs the commit the run it helps
  resolved, though one it is sent is fetched at once. An offer is not one of the runs a runner helps
  (`--helping`, default 2) until the run asks for help and the runner
  joins it, so offers are not refused for one another: only with `429`
  when the runner is draining, helps no runs (`--helping 0`), or holds 32
  offers already. Nothing has to follow or cancel it: it ends with the
  run it helps, and with a drain of its runner, which first hands its
  jobs back. It stores no report and no usage record. `/v1/capacity` says
  `"split": true` on a runner that takes the field (a request is refused
  for a field the runner does not know, so send it to no other),
  `runs_helping` for the runs it has joined, `runs_offered` for every
  offer it holds, and `slots_helping` and `memory_helping` for what its
  helper jobs hold now. Runners of different versions do not share a run.
- **Memory.** `memory_total` and `memory_used` are the job budget and what
  running jobs have reserved of it. `memory_waiting` is the memory asked
  for by jobs that are ready but not started (waiting for memory, or for
  one of their run's workers), across every run; a job whose `needs` have
  not finished counts only once it is ready. What a job reserves is its
  `memory:`, or what it is expected to hold when `memory_admission` is
  `"estimate"` rather than `"limit"` (`--memory-admission`); `memory_used`
  can then pass `memory_total` while jobs hold more than was expected of
  them, and `memory_short` is `true` while the host is too short of memory
  for another job to start (`null` with `"limit"`, which never asks). A
  runner from before these two leaves them out. The proxy places runs by these
  three with `cpus` (the cores jobs share), `runs_active` and the slots in
  use (`app/packages/ci-proxy`, "Placement"); a runner
  from before `memory_waiting` leaves it out. Beside them, each `null` where it
  cannot be read: `memory_host` (the host's memory, or the service's
  cgroup limit), `memory_reserve` (`--memory-reserve`), `memory_resident`
  and `memory_anonymous` (the process's resident memory and the part of it
  that is not backed by a file, jobs included) and `modules_resident` (the
  compiled modules in memory, counted as their artifacts' size). All in
  bytes. See [Limits](#limits).
- **Compiled modules.** `modules_pinned` and `modules_lru` split
  `modules_resident` into the pinned modules and the LRU's, against
  `modules_pinned_budget` and `modules_lru_budget`; `modules_lru_in_use`
  is the part of the LRU jobs are using now, which it cannot free, and
  `modules_pin_under` the largest artifact pinned. `modules` lists each
  one (`name` as a job last ran it, `sha256` of its wasm, `bytes`,
  `pinned`, `in_use`, `idle_secs`), pinned ones first, then the LRU from
  the most recently used. `modules_loaded_from_memory`,
  `modules_loaded_from_disk` and `modules_evicted` count since the process
  started.
- **V8's out-of-memory losses.** `/v1/capacity` also says what V8 running
  out of memory where it cannot recover has cost the process since it
  started: `v8_lost_isolates` (isolates abandoned, with their memory, which
  no job's `memory:` counts any more), `v8_parked_threads` (threads parked
  for good), `v8_parked_worker_threads` (those of them that were V8's
  worker threads, a pool every Node job shares) and `v8_lost_heap` (the
  most the abandoned isolates' heaps hold, in bytes: what each one's job
  was charged for it, which the server's own memory carries once the job
  has ended). `v8_heap_space_total`, `v8_heap_space_used`,
  `v8_heap_space_waits` and `v8_heap_space_refusals`, which reported the
  account of the cage every job's heaps shared before V8 15.9, are gone
  (#1158). The vendored bridge keeps
  each such out-of-memory to its job at that cost
  ([vendor/README.md](vendor/README.md)), and the server logs the counts
  whenever they grow and restarts itself once they are too high (see
  [Deploying, draining and updating](#deploying-draining-and-updating)).
- **Logs.** For each pipeline, `pipeline-started` (its jobs: `key`, `name`,
  `needs` and the `ids` their entries report under, or `null` while a matrix
  waits on another job), then `job-started`, `output` (one line, with its
  stream) and `job-finished` events; then `run-finished`. A finished job's
  report carries its `needs` too. A job another runner of a split run ran
  has `remote`, that runner's name, on its `job-finished` event, in
  `progress` and on its report. A task cache hit that waited for another
  run computing the same key has `waited_for`, that run's id, on its
  report (see [The task cache](#the-task-cache)). A client that connects late
  gets the backlog first. Up to 8 MiB of output is kept per run; past that a
  `truncated` event says so and job events still flow. A finished run's log
  is kept for five minutes after it ends; its report is read from the store
  after that, by `GET /v1/runs/{id}` on the runner that ran it or with
  `?owner=` on any. A comment every 15 s
  keeps idle connections open through proxies.
- **Billing.** Each run writes a record to
  `usage/<owner>/<yyyy>/<mm>/<started>-<id>.json`: the run, its jobs, and
  its usage. A job is charged its wall time at `1 / jobs-per-cpu` of a vCPU,
  or at the whole vCPUs of its `cpus:` that it held, which its line in
  `jobs` gives as `"cpus"` (`vcpu_seconds`), and the memory it reserved
  over that time
  (`memory_gib_seconds`). A cloud job ran on the customer's own account: it
  is in none of those, but in `external_jobs` and `external_seconds` (from
  its claim to its end), and its line in `jobs` is `"external": true` with
  that time as `duration_ms`. Failed and errored runs are recorded too,
  with no usage. The record's `schema` is 5: 2 added a job `status` of
  `cancelled` (1 had only `passed`, `failed`, `skipped` and `error`), 3 the
  external fields, 4 split runs, 5 a job's `cpus`. The runner that has a split run writes its
  one record, for every job: a job another runner ran is `"remote": true`
  and is in `usage` like the rest, at its time there and the memory it
  reserved. A helper writes none, so summing an owner's records is still
  its bill. Storage is read from `GET /v1/storage/{owner}`, for billing by
  GB-month: `used_bytes` is caches and unexpired downloads together, with
  `entries` (cache entries), `download_bytes` and `downloads` beside it and
  the same four per repository under `repos`. It answers from the runner's
  last listing of the owner: one under a minute old as it is, an older one
  at once while the owner is listed again behind it (an owner with tens of
  thousands of entries takes half a minute to list). An owner's first ask
  waits up to 12 s for its listing and otherwise answers `503` with
  `Retry-After`; ask again. Clearing a repository drops the listing.
- **Quotas.** An owner's caches and downloads across all its repositories
  are held to its storage quota: the request's `storage-quota`, else the
  server's `--storage-quota` (default 10 GiB). Only caches are evicted to
  make room.
- **Run ids.** A finished run's result carries its `run_id`, which is what
  its downloads are stored under.
- **Cancelling.** `POST /v1/runs/{id}/cancel` with no body, or `{}`,
  cancels the whole run; `{ "pipelines": [".infrawrench/ci/test.yml"] }`
  cancels only those pipeline files (a pipeline sent as `pipeline` text is
  `request`): the one running is stopped and the others never start. It
  answers `202 { "id", "state": "cancelling" }` for a run running on this
  runner, `200 { "id", "state": "finished" }` for one it has already
  finished (nothing changes), and `404` otherwise; asking twice is
  harmless. Stopping takes as long as a timeout's (at most a few seconds,
  services included). The run's result then has `"cancelled": true` and
  `"passed": false`, its stopped and never-started jobs
  `"status": "cancelled"` (see [Concurrency](#concurrency)), and the live
  log's `job-finished` events say `cancelled` and `run-finished` carries
  `cancelled`.
- **Concurrency groups, and what to lend.** `POST /v1/concurrency` takes
  the same body as a run and resolves it as a run would (the commit, the
  pipeline files or `pipeline`, `base` for `paths:`), without a job slot,
  answering only the pipelines the event triggers:
  `{ "commit", "pipelines": [{ "file", "name", "concurrency": { "group", "cancel-in-progress" }, "platforms": [...], "cores", "jobs": [...] }], "invalid": [{ "file", "errors" }] }`,
  with `"concurrency": null` for a pipeline without one. `platforms` lists
  the virtual machines its jobs run in (`linux`; sorted, empty
  when every job is `wasm`), which the app sends the proxy so it can place
  the run ([Platforms](#platforms)); a run request itself never carries
  it. `cores` is about the most cores the pipeline's jobs keep busy at
  once (`runner::pipeline_cores`): its jobs grouped by how many `needs`
  deep they are, each group's `cpus:` added up (one for a job without it,
  two for a machine job, none for a cloud job; a matrix counts each entry,
  one whose entries depend on outputs counts one), and the largest group.
  The app sends the run's total to the proxy as `cores`, which places by
  it and never sends it on. `jobs` lists each
  job key that runs on a cloud account or is lent anything, which is what
  the app resolves before it dispatches the run:
  `{ "key", "cloud"?: { "provider", "kind", "connection"?, "machine"?, "image"?, "region"?, "gpu"? }, "connections"?: [{ "name", "namespace"? }], "ssh-keys"?: [...], "resources"?: { "<name>": ["<output>", ...] }, "env-from"?: [...], "github-token"?: { "<permission>": "read" | "write" }, "env-file"?: { "path", "environment"?, "vars"?: { "<name>": "<value>" } }, "secret-files"?: ["<path>", ...] }`
  (a key is left out when empty; `cloud` holds the block as written, its
  `machine`, `image`, `region` and `gpu` possibly with `${{ matrix }}`
  still in them; `resources` includes what the job's services read). One
  route rather than a second, because the app already calls it before every
  dispatch, and a second would clone and parse the commit again. Files that
  do not parse are listed in `invalid` instead, with the errors a run
  reports them with; so an empty `pipelines` beside an empty `invalid`
  means a run would run nothing, which the app takes as reason not to send
  one (an older runner leaves `invalid` out, which says nothing). `400` for a bad
  request, `422` when the commit cannot be fetched. `POST
/v1/schedules/read` carries each scheduled pipeline's `concurrency` and
  `platforms` the same way.
- **Manual runs.** `"event": "manual"` with `pipeline-file` (or `pipeline`)
  runs that one file, as the commit has it, with `inputs`; anything but a
  manual run sending `inputs` or `pipeline-file` is a `400`, and so is an
  input that is not a string, a boolean or a number, or a name that is not
  one. The values are checked against the file's `on.manual.inputs` when it
  is parsed: a file without `on.manual`, or a value its input refuses,
  reports the pipeline `invalid` with the reason. `POST /v1/schedules/read`
  lists the branch's pipelines with `on.manual` under `manual`, each
  `{ file, name, inputs: [{ name, type, description?, required, default?,
options? }] }`, which is what the app builds its form from. A runner
  from before 0.3.34 refuses both fields (`deny_unknown_fields`), so only
  a manual run fails against one, with its reason.
- **Cloud jobs.** See [Cloud jobs: the executor's routes](#cloud-jobs-the-executors-routes).
- **Without the task cache.** A request with `"no-task-cache": true`, or
  `iwci run --no-task-cache`, runs every `task-cache:` job instead of
  replaying a passing run's entry, and each says so in its cache lines. A job that
  passes still saves under its key, so the next run that reads the task
  cache is cached again. `cache:` entries restore as usual; to drop those
  too, clear the repository's caches.
- **Clearing a repository's caches.** `DELETE /v1/storage/{owner}/{repo-id}`
  deletes everything under `caches/<owner>/<repo-id>/`: every branch's and
  pull request's `cache:` and `task-cache:` entries and their `restore-keys`
  pointers, which is what `GET /v1/storage/{owner}` counts for that
  repository. It answers
  `{ "owner", "repo-id", "deleted_objects", "deleted_bytes", "deleted_entries" }`.
  Its downloads (`artifacts/`) keep their own retention and are not
  touched. Other repositories, other owners, run reports, billing records and each
  runner's own caches (git objects, installs, compiled modules) stay. A run
  saving at the same moment can leave its new entry behind.

### Cloud jobs: the executor's routes

A cloud job that is ready (its needs done, its `if:` true) waits on the
runner that has its run as `external`: the run's `progress` shows its
`status` as `external` with its `cloud` block, the live log sends
`job-external` (`{ "job", "name", "cloud" }`), and it takes no slot or
memory. The executor (the app, through the proxy) then calls these. `{job}`
is the job's id, percent-encoded as one path segment (`build%5Bapp%2Fweb%5D`
for `build[app/web]`). Every body and answer is JSON unless it says tar.

- `GET /v1/runs/{id}/jobs` answers `{ "run", "jobs": [<spec>, ...] }`, and
  `GET /v1/runs/{id}/jobs/{job}` one `<spec>`: nothing secret in either.

  ```json
  {
    "run": "<run id>",
    "job": "image",
    "name": "image",
    "pipeline": ".infrawrench/ci/build.yml",
    "state": "external | claimed | finished | cancelled | lost | timed-out",
    "cloud": { "provider": "gcp", "kind": "build", "machine": "e2-highcpu-8" },
    "commit": {
      "repo": "https://github.com/acme/web",
      "sha": "...",
      "branch": "main",
      "ref": "refs/heads/main"
    },
    "clone": { "depth": 1, "into": "/app" },
    "cwd": "/app",
    "script": "docker build ...",
    "env_keys": [
      "CI",
      "IWCI",
      "HOME",
      "GIT_TERMINAL_PROMPT",
      "IWCI_COMMIT",
      "IWCI_BRANCH",
      "IWCI_REPO_ID",
      "IWCI_JOB",
      "TOKEN"
    ],
    "secret_env": ["TOKEN"],
    "files": [{ "path": "/root/.kube/config", "mode": "600", "bytes": 512 }],
    "timeout_secs": 1800,
    "deadline_secs": 2400,
    "lease_secs": 300,
    "outputs": ["digest"],
    "changes": "ignore | fail",
    "inputs": { "files": 3, "bytes": 1234 },
    "artifacts": { "paths": ["/app/out/sbom.json"], "max_bytes": 1073741824 }
  }
  ```

  `clone` is `null` for a job without one, `depth` a number or `"full"`;
  `inputs` is `null` when the jobs it needs kept nothing, `artifacts` when
  it keeps nothing. The commit's `repo` never has credentials in it.

- `POST /v1/runs/{id}/jobs/{job}/claim` with `{ "executor"?: "<what runs
it, shown on its report>" }` answers `200` with the spec and, **secret**:
  `claim` (the token for the calls below), `env` (every variable, with
  secrets, resource outputs and lent values filled in), `files` (`[{ "path",
"mode", "content" }]`, lent files with their content); `inputs.url` and
  `artifacts.url` are the two token routes below, with the token in them.
  `409 { "error", "state" }` when it is already claimed or has ended.
  The claim's lease is 5 minutes.
- `POST .../log` with `{ "claim", "stream"?: "stdout" | "stderr", "text"?: "<output, any number of lines>" }`
  answers `{ "state": "claimed", "lease_secs" }`. An empty `text` is a
  heartbeat; every call renews the lease. The runner splits text into lines
  and masks every secret and lent value before the live log or the report
  sees it. A report keeps 16 MiB of each stream.
- `POST .../finish` with
  `{ "claim", "status": "passed" | "failed" | "error", "exit_code"?, "output"?: "<the text of $IWCI_OUTPUT>", "error"?: "<why>", "timed_out"?: false, "changes"?: [{ "path", "kind": "added" | "modified" | "deleted" }] }`
  answers `{ "state": "finished" }`. `passed` checks `output` as a local
  job's `$IWCI_OUTPUT` is checked (an undeclared name fails the job) and,
  for `changes: fail`, fails it for any change; `failed` fails it with
  `error` or the exit code; `error` is for an executor that could not run
  it (no opted-in connection, a machine that would not start). Without
  `claim`, only an unclaimed job can be finished, and only with `status:
error`. Outputs, `error` and the log are masked.
- `GET .../inputs?claim=<token>` answers a tar archive of the artifacts
  of the jobs it needs, paths relative to `/` (`app/dist/app.txt`),
  oldest job first, so a later file wins when extracted with `tar -xf - -C
/`.
- `PUT .../artifacts?claim=<token>` takes a tar archive of its artifacts,
  paths relative to `/`, every entry at or under one of its `artifacts:`
  paths (a directory on the way to one is fine): files, directories and
  symbolic links, together within the run's `scratch:` room. Another upload
  replaces it. They are handed on only if the job passes.
- **Who may call.** The first three need the runner's key. The two token
  routes take the claim's token instead of the key, so the app can hand the
  URLs to the job's machine; a wrong token is `403`, and both stop working
  when the job ends.
- **How it ends.** `finish`; or the run (or pipeline) is cancelled; or its
  lease runs out (`lost`); or it is still claimed `timeout:` plus 10
  minutes after the claim (`timed-out`); or nobody claims it in its
  `timeout:` (at least 10 minutes, `lost`). From then on every call about it
  answers `409 { "state" }`, and `404` once its run has finished: either way
  the executor tears the machine down.
- An untrusted run's cloud jobs fail at once and are never listed.

### Warm builtins

`iwci serve` downloads and compiles every published builtin and environment
when it starts, then again every `--warm-every` (default `10m`), so a job
never waits on a cold tool: the newest release of each `major.minor`,
which covers every pin a pipeline can write. Blobs stay in the disk cache
in front of R2 (`<cache>/objects`) and compiled code in the module cache
(`<cache>/modules-*`); neither is ever evicted, so give the cache directory
a persistent disk. Warming does not keep anything in memory: a job loads
the modules it uses from the disk cache, and they stay in memory, pinned or
in the LRU (see [Limits](#limits)). Before #1035 every warmed
module stayed in memory for the life of the process, 4.6 GB with the 16
builtins and environments published then. Repository tools warm on first use.
`/v1/capacity` reports the last round under `warm`. `--no-warm` turns it
off.

## Scheduled runs

Runners keep no clock: in a pool, every runner keeping its own would fire
each schedule once per runner. Two things in front of them fire schedules,
each matching crons with client-core's `ci-cron.ts`, which follows
`iwci-spec/src/cron.rs` with shared test cases:

- **The app**, for repositories connected through its GitHub App
  (`server-core/src/ci/schedules.ts`). It reads a repository's scheduled
  pipelines through the proxy's `POST /v1/schedules/read` (which passes the
  installation token to a runner and stores nothing) on every push to the
  default branch, and its `ci` poller pass queues each due pipeline as a
  run with `event: schedule`, the pipeline's text and the commit it was read
  from, dispatched, billed and reported on GitHub like a push.
- **The proxy**, for repositories registered with it directly, described
  below.

`app/packages/ci-proxy` is a Cloudflare Worker that sits in front of the
runners, and a Cron Trigger fires once for a whole Worker. Its README has
the routes; the short version:

1. `PUT /v1/schedules` on the proxy registers a repository. The proxy asks a
   runner (`POST /v1/schedules/read`) which pipelines on the default branch
   have `on.schedule`, and stores their crons and text in D1. Tokens are
   refused: a scheduled run of a private repository uses the runners'
   `IWCI_GIT_TOKEN`.
2. Once a minute the proxy re-reads registrations older than ten minutes
   (twenty per minute at most), then matches every stored cron against the
   minute. A due pipeline is claimed in D1 for that minute first, so a
   repeated trigger fires nothing twice, and then sent as a normal run with
   `event: schedule` and the stored text as `pipeline`.
3. A minute that finds every runner full is recorded as `no-capacity` and
   not retried. Billing is the runners' own usage record, as for any run.
4. Of a group's pipelines due in the same minute only the last fires. A
   scheduled run of the group still going (started in the last 6 hours)
   is cancelled when the pipeline has `cancel-in-progress`; otherwise the
   fire is skipped and recorded as `concurrency: waiting for ...`, never
   queued, as a full pool is. Pushes and pull requests, which the app
   dispatches, are not counted, and do not wait for scheduled runs.

## Known limitations

- **Virtual machines are new.** `platform: linux` has run on one KVM host
  so far (ci-1, x86_64, from 2026-11-21), where machine jobs boot in about
  four seconds and hand files to each other through `/tmp/workflow` over
  virtio-fs; the aarch64 image has not been built yet. No machine job can use
  the task cache. `platform: windows` is turned off: the parser refuses it
  and no runner offers it (`VmOs::enabled`).
- **File locks need a C library that asks for them.** The runner keeps
  `flock` locks (an open file's, released with its last descriptor) and
  `fcntl` record locks (a process's, released when it closes the file or
  exits) between the processes a job's script starts, but not with its
  `services:`. WASIX has no call for either, so the runner adds two of its
  own (vendor/README.md), and a program only locks if its C library calls
  them: `env:python`'s CPython does (`fcntl.flock`, `fcntl.lockf`); the C
  library Wasmer's other packages are built on answers `ENOSYS` for
  `fcntl`'s locks and takes every `flock` without asking. A blocking lock
  looks again every 10 ms, and a deadlock between two of them is not
  detected (no `EDEADLK`).
- **Pipelines in `env:` scripts.** WASIX bash reports only the last
  command's exit status: `false | cat` succeeds even under `pipefail`, and
  `PIPESTATUS` holds one entry. A plain failing command, or one inside
  `$(...)`, does stop the script. This is in Wasmer's bash/WASIX process
  handling, not in the runner.
- **Coreutils `dd` cannot create a new output file** under WASIX ("No
  such file or directory"); it writes into one that exists, and
  `head -c N /dev/zero > file` creates one. Writing to stdout fails too,
  because it tries to truncate it.
- **Plain WASI tools resolve relative paths from `/`.** A `wasm32-wasip1`
  tool built on wasi-libc (Rust, C, TinyGo) starts in `/` whatever the
  job's `cwd`, so `.` is the root of the job's file system. The `cwd`
  reaches it only as `$PWD`: a `repo:` tool joins relative paths onto
  `$PWD`, or the job passes absolute paths. WASIX tools (oxfmt) ask the
  runtime for their working directory and Go's `wasip1` port reads `$PWD`,
  so neither is affected. Preopening the `cwd` as `.` cannot fix this, so
  do not retry it
  ([#906](https://github.com/Infrawrench/Infrawrench/issues/906)):
  wasi-libc strips `/` and `.` from preopen names, so both become the
  empty prefix; it makes a relative path
  absolute against its own cwd, which is always `/`, before looking it up,
  so `foo` and `/foo` arrive as the same path; and of equal matches it
  takes the preopen registered last. With `.` before `/` nothing changes;
  with `.` after `/` relative paths work but every absolute path
  (`/tmp/workflow`, a tool's data files) resolves inside the `cwd`. The
  runtime test `a_command_sees_only_the_root_preopen_and_its_cwd_as_pwd`
  pins the layout.
- **A refused write reads as an I/O error** to the program (`EIO`), not
  "no space left", because Wasmer does not carry the error kind through.
  The job's report names the limit.
- **Not run end to end yet:** the real TypeScript module (the runtime's
  `tsc-host` tests use a module written to the same ABI), oxfmt for WASIX,
  the `node` feature (implemented, never compiled here), real R2 (including
  its `DELETE` and listed sizes, which quota eviction uses) and a real
  HTTPS git remote with a token.
- **Quotas are enforced per save**, by listing the owner's caches; two
  runners saving for one owner at the same moment can overshoot by one
  entry until the next save.
- **The server keeps live state in memory**: active runs and log hubs. A
  restarted runner forgets them; finished reports and records are in the
  store.
- **Runner-local caches** (git, downloads, installs, compiled modules)
  are not evicted yet and count against no owner; give the cache directory
  its own disk.
- **File modes reach scripts and Node, not other programs.** The runner
  keeps a mode per file (see [File modes](#file-modes)), but WASIX has no
  way to pass one to a program, so only the `chmod`, `stat` and `mktemp`
  commands and Node (whose C library is built here to ask) see them:
  coreutils' `ls -l` shows every file as `rwxrwxrwx`, other WASIX programs
  read no permission bits, and nothing enforces a mode. A `changes: commit` keeps each file's original
  mode (a new file is `100644`).
- **Hard links stay within the job's own file system** (see
  [Hard links](#hard-links)): one to or from another mount fails with
  `EXDEV`, and caches, artifacts, downloads and `changes:` keep each name
  as a file of its own.
- **pnpm 12 needs the native sandbox.** It is a native program
  (`@pnpm/exe`), and `env:bash-node`'s `pnpm` is 10.34.5, which switches
  to the 12 a project asks for (`engines.pnpm`, `packageManager`) and
  links its platform binary into place, so a job needs a native tool
  (`tools: [builtin:glibc@2.39]`) and `native: true` on its pnpm dep.
  tRPC's `pnpm typecheck-packages` passed that way on ci-1 in 48 s with
  nothing cached (November 2026).
- **rolldown 1.2 leaves its WASI build out of its optional dependencies**
  (1.2.2 to 1.2.18; 1.3 lists it again), so tsdown on it (vercel/ai's
  builds) fails with "Failed to load native binding for wasi-wasm32" unless
  the repository lists `@rolldown/binding-wasm32-wasi` at rolldown's
  version (see [Tools and environments](#tools-and-environments)). Unlike the [WebAssembly builds](#tools-and-environments) installed
  in place of a native package, that build has dependencies of its own
  (`@napi-rs/wasm-runtime`, `@emnapi/*`), which only a lockfile can pin.
- **bash stops its PATH search at a directory named like the command.**
  With a directory `node` earlier on PATH (a checkout's `node/` and
  `PATH="$PWD:$PATH"`), `node` in a script is "command not found", and a
  non-executable file by that name is run as a script, since Wasmer's
  bash sees every file as executable ([File modes](#file-modes)). This is
  in Wasmer's bash. `env node`, a `#!/usr/bin/env node` script and Node's
  `child_process` go through the runtime's search, which passes over a
  directory as Linux's `execvp` does.
- **tsdown's declarations (`dts`) do not build.** rolldown-plugin-dts
  parses them with yuku, a Node-API addon with no `wasm32-wasi` build
  (`yuku-codegen` 0.10 in rolldown-plugin-dts 0.28.6, `yuku-core` in 0.28.8;
  `@yuku-core/wasm` is not a drop-in), so a tsdown build with `dts` on
  fails with "Failed to load native binding", natively installed or not.
  The JavaScript output builds (`tsdown --no-dts`). It once hung instead,
  after "Build start", when `native: true` made yuku's `isMusl` read
  `process.report.getReport()` while rolldown's WebAssembly threads waited;
  a report now reaches a worker blocked in `Atomics.wait`
  (`vendor/README.md`, wasmer-napi).
- **A package manager run in a job is three to four and a half times slower than
  natively** (`pnpm install` of create-t3-turbo: 54 to 84 s against 17 to
  19 s, as busy as the host was), and holds its store and a copy of every package in memory, since
  it cannot link one to the other. The time is the runner's file system
  answering each call, spread over path resolution, the overlay's layers
  and the in-memory directories' linear lookups, with no single cost left
  to remove. `deps:` installs natively instead (see
  [Installing in a script](#installing-in-a-script)).
- **Submodules** are skipped with a warning, and Cargo `git` dependencies
  are reported rather than vendored.
- **Pushing** the commit a `changes: commit` job makes is left to the
  integration: the commit is written to the git cache, and
  `RemoteCache::export_objects` lists its objects for the forge's API.

### Deploying, draining and updating

`infra/ci-runners` (Terraform) provisions runner hosts over SSH and tells
the proxy about them; its README has the steps. Two things in `iwci serve`
make that safe to do while jobs run:

- **Draining.** SIGTERM, SIGINT and `POST /v1/drain` stop new runs from
  being admitted (`429`, and `draining` in `/v1/capacity`, which the proxy
  reads to place work elsewhere) and let the running ones finish; on a
  signal the server then exits 0. A systemd unit's stop timeout therefore
  has to cover the longest job (6 hours, `MAX_TIMEOUT_SECS`), and so does
  an update's drain: a runner with a long job running takes that long to
  update. What the server is doing for
  other runners' [split runs](#split-runs) ends first: those jobs are
  stopped and handed back to the runner that has the run, and the drain
  waits until they have been before it goes on to wait for the server's
  own runs.
- **Updating itself.** With `--update-channel stable`, the server reads
  `releases/iwci/channels/stable.json` every `--update-every` (default 5m).
  It only believes a manifest signed by the release key
  (`IWCI_RELEASE_PUBLIC_KEY`): every host's store credentials can write to
  the bucket, and an unsigned channel would let one host push a native
  binary to all of them. With `IWCI_RELEASE_ML_DSA_PUBLIC_KEY` as well, it
  also requires the channel's ML-DSA-65 signature
  ([Post-quantum cryptography](#post-quantum-cryptography)). When the channel names another version, the server
  downloads that version's binary for its platform, checks the signed size
  and sha256 and that it reports the right version, drains, and `exec`s it
  with the same arguments. The process id stays the same, nothing is
  killed, and pointing the channel back at an older version rolls back.
- **Restarting after V8 runs out of memory.** Each out-of-memory the bridge
  keeps to its job costs the process a parked thread and an abandoned
  isolate for good. Once that has cost one of V8's worker threads, whose
  pool is sized to `--cpus` and shared by every Node job,
  `--restart-after-lost-isolates` isolates (default 8; `0` for never), or
  lost isolates whose heaps hold a quarter of `--memory-reserve` (see
  [Limits](#limits); those heaps are never freed, their jobs' `memory:` no
  longer covers them, and the reserve is all the host has outside the job
  budget), the server drains and
  `exec`s its own binary with the same arguments, the way an update does,
  and starts again with none lost. That drain does not wait for its runs to
  finish (#1135): they start no more jobs, and report each job they had not
  started as cancelled because the runner is restarting, to be run again;
  the jobs already running get 10 minutes, and what is still running then
  is cancelled. A run of a hundred jobs used to keep starting them on a
  process that failed each Node job it started, and the restart waited.

Releases are published with `iwci release <binary> --version <v>
[--target x86_64-linux] [--channel stable]` (signing key from
`IWCI_RELEASE_SIGNING_KEY`, and `IWCI_RELEASE_ML_DSA_SIGNING_KEY` when it
is set), normally by `.github/workflows/ci-runner-release.yml`
when `ci-runner/VERSION` changes. `iwci release-keygen` makes a key pair
(`--ml-dsa-65` the ML-DSA-65 one),
and `iwci version` prints the build's version (`IWCI_VERSION` at build
time). A version's binary is uploaded once and never replaced, and
publishing a target of the channel's current version keeps only the other
targets the release key signed. `iwci release-status --version <v>
[--target ...] [--channel stable]` writes nothing and prints one word:
`published` (the signed channel lists that target for that version),
`uploaded` (the binary is in the store but not on the channel), `absent`,
or `superseded` (the channel is signed for a later version). The workflow
runs it per target and publishes only what is missing, so running it
again finishes a version one of whose targets failed, and tags
`ci-runner-v<version>` once both are out.

The released binary is built by `release-build.sh` on Ubuntu 22.04, so that
it runs on any host with glibc 2.35 and GCC 12's libstdc++
(`GLIBCXX_3.4.30`) or later; the script compiles the Node bridge with GCC 12
and fails if the binary asks for more.
`.github/workflows/ci-runner-release-build.yml` runs the same build, without
publishing, on pull requests that touch the bridge, its V8, the script or
the release workflow.

### Post-quantum cryptography

Wherever the runner's own public-key cryptography protects something that
outlives the moment (a recording of its traffic, the secrets it leaves in
the store, the releases every host installs), it is NIST's post-quantum
cryptography together with what it used before, so it stays safe as long
as either holds. All of it is aws-lc-rs (AWS-LC's ML-KEM and ML-DSA, FIPS
203 and 204); ring is no longer linked. AWS-LC's C builds with only a C
compiler on every target the runner is built for (Linux and macOS, x86_64
and aarch64, glibc or musl), from bindings it ships: no cmake, nasm or
clang.

- **TLS.** Every client the runner has (notices, the object store, the
  dependency fetcher, git fetches) is rustls on aws-lc-rs with
  `prefer-post-quantum`, which offers X25519MLKEM768 first and X25519 to a
  server without ML-KEM (`crates/iwci/src/tls.rs`). The ureq agents are
  each given that provider, and it is the process default for reqwest
  under gix.
- **A split run's secrets** are sealed to a helper with X25519 and
  ML-KEM-768 together (`crates/iwci/src/sealed.rs`): both shared secrets
  go into HKDF-SHA256, salted with both public keys and the ML-KEM
  ciphertext, so a copy of the store opens only for someone who breaks
  both. The format is version 2; version 1 is refused, which is safe
  because only runners of one version share a run.
- **Release channels** can be signed with ML-DSA-65 beside Ed25519. The
  manifest a deployed server reads is unchanged (its `SignedRelease`
  refuses unknown fields, so a new field would stop every deployed server
  from updating); the ML-DSA-65 signature, over the same bytes, is its own
  object at `releases/iwci/channels-ml-dsa-65/<channel>.json`. A server
  given `IWCI_RELEASE_ML_DSA_PUBLIC_KEY` refuses a channel whose ML-DSA-65
  signature is missing or wrong, so removing it is no downgrade; a server
  without it checks Ed25519 alone, as before. An unsigned channel is
  refused either way.

Turning the release signature on, in this order:

1. `iwci release-keygen --ml-dsa-65` prints `IWCI_RELEASE_ML_DSA_SIGNING_KEY`
   (a base64 32-byte seed) and `IWCI_RELEASE_ML_DSA_PUBLIC_KEY` (base64,
   1952 bytes).
2. Add the signing key as the repository secret
   `IWCI_RELEASE_ML_DSA_SIGNING_KEY`. The release workflow passes it when it
   exists (an empty one counts as unset), and from the next release on the
   channel carries both signatures. `iwci release-status` counts a target
   as published only when both verify, so the release after the secret is
   added signs the channel again even for a version already out.
3. Once a release has gone out that way, set `release_ml_dsa_public_key`
   in `infra/ci-runners` to the public key and apply. A host given it
   before the channel is signed refuses the channel and stops updating
   until it is.

After that, `iwci release` refuses to move a channel that has an ML-DSA-65
signature without the ML-DSA-65 key, rather than leave a manifest the
hosts would refuse. To stop signing with it, unset
`release_ml_dsa_public_key` on the hosts first, then delete the channel's
`channels-ml-dsa-65` object and the secret.

## Storage layout (R2)

The `iwci-store` crate documents the exact key layout and manifest formats;
the short version is that everything executable is content-addressed under
`blobs/sha256/`, manifests name blobs by hash, builtins and environments
live under their own prefixes, and a repository's uploaded tools live under
`repos/<repo-id>/tools/`, which is the only place a `repo:` reference looks.
Uploading is not implemented: the layout is the contract the upload API
will write to. Job caches, and environment caches (keyed
`env-cache/<environment>@<version>/<arch>/<cache>/<job>`), are under
`caches/<owner>/<repo-id>/<scope>/`,
downloads under `artifacts/<owner>/<repo-id>/<run-id>/` (see
[Downloads](#downloads)), billing records under `usage/<owner>/`, run reports under
`runs/<owner>/`, what the runners of a [split run](#split-runs) share under
`splits/<owner>/<repo-id>/<run-id>/` (below), which task cache keys
runs are computing now under `inflight/<owner>/<repo-id>/<scope>/` (below),
and releases of `iwci` itself under
`releases/iwci/<version>/<target>` (immutable) with signed channel
manifests at `releases/iwci/channels/<channel>.json` and their ML-DSA-65
signatures, when there are any, at
`releases/iwci/channels-ml-dsa-65/<channel>.json`. CI's builds of
builtins and packages are under `build-cache/main/` and
`build-cache/pr/<number>/` (see [The build cache](#the-build-cache)).

What a split run keeps under `splits/<owner>/<repo-id>/<run-id>/`, `<run-id>`
being the run's id on the runner that has it, `<pipeline>` a hash of the
pipeline's file name and `<job>` the job id in hex:

| Key                                         | What                                                                                                                                               |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state/primary.<n>`                         | The primary is alive; `<n>` moves every ten seconds.                                                                                               |
| `state/helper/<runner>.<n>`                 | The same for a helper.                                                                                                                             |
| `state/help.<version>`                      | The primary, a runner of that version, has more ready jobs than it can start.                                                                      |
| `state/end`                                 | The run is over.                                                                                                                                   |
| `state/ended/<pipeline>`                    | That pipeline is over, or cancelled.                                                                                                               |
| `state/done/<pipeline>/<job>`               | How a job went on the runner that ran it: its report. The primary's is masked; a helper's is masked by the primary when it reads it. Written once. |
| `state/commit.<sha>`                        | The commit the primary resolved the request to; a helper runs that one.                                                                            |
| `state/back/<pipeline>/<job>.<runner>.<n>`  | That helper gave the job up. Written before it lets go of the claim.                                                                               |
| `claims/<pipeline>/<job>`                   | The name of the runner that runs the job. Written only if absent.                                                                                  |
| `artifacts/<pipeline>/<job>.<runner>`       | What a job without a task cache entry kept on that runner, when small enough: a zstd archive.                                                      |
| `scratch/<pipeline>/<runner>/<layer>.list`  | One of that runner's `/tmp/workflow` layers: what changed, with each file's size and object, or that it stays on that runner. JSON.                |
| `scratch/<pipeline>/<runner>/<layer>.<n>`   | Files of that layer: one of 1 MiB or more, or smaller ones together up to 4 MiB. A zstd archive.                                                   |
| `state/scratch/<pipeline>/<runner>.<layer>` | That runner's layers up to this one are stored. Only the latest is kept.                                                                           |
| `state/seal-key/<runner>.<sha256>`          | A helper that joined wants the secrets sealed to the key this object holds (X25519 and ML-KEM-768), of SHA-256 `<sha256>`.                         |
| `secrets/<runner>`                          | The run's secrets sealed to that helper's key. Never in the clear. Written once.                                                                   |

A runner follows the others with one listing of `state/`. The primary
deletes everything but `state/end` when the run ends; every server sweeps
what is older than a day under `splits/` once an hour, which is what
removes the end markers and whatever a primary that died left. None of it
counts against an owner's storage quota.

What is guaranteed about secrets there: a helper is sent none and runs
only jobs that are given none and need no job that is; the primary builds
its records from reports masked as its stored report is; and artifacts
are not stored when a file among them holds a secret's value exactly as
it is written, or when the job was handed anything by a job that reads
secrets. That is not a guarantee that nothing derived from a secret is
ever there: a value a job encodes or transforms is not recognised, in an
artifact here or in a log anywhere, and a helper, which has no secrets to
mask with, writes its records as its jobs printed them (the primary
masks them when it reads them). A helper's jobs were given no secret, so
its records hold a secret's value only where the repository or the
pipeline itself spells it out.

What [the task cache](#the-task-cache) keeps of the keys runs are
computing, under `inflight/<owner>/<repo-id>/<scope>/`, `<scope>` being the
scope a run saves its entries in (a run writes only there, and looks in
every scope it reads entries from), `<run>` a run's id (a split run's
primary's, for all of its runners):

| Key                       | What                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keys/<hash>`             | A run computes the key that hashes to `<hash>`: JSON with the run, its runner and how long the job took last time. Written only if absent.                                                        |
| `ended/<hash>`            | How the last job that held `<hash>` ended when it saved no entry (failed, stopped, or its entry refused): JSON with the run.                                                                      |
| `runs/<run>/<runner>.<n>` | That runner of the run is alive; `<n>` moves every ten seconds from its first marker or wait to the end of the run. A reader times it on its own clock, and by the store's against its own run's. |

A marker is deleted in the background when its job ends, and only while
it still names the run; a run deletes what is left of its markers, and
its sign of life, in the background when it ends (`iwci run` gives that
up to ten seconds before it exits). Every server sweeps what is older
than a day, which is what a runner that died left. They hold no
job output, and none of it counts against an owner's storage quota.

## Crates

| Crate           | Does                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------- |
| `iwci-spec`     | The pipeline file: parse, validate, expand, interpolate.                                           |
| `iwci-vfs`      | Snapshots and per-job overlays over Wasmer's `virtual-fs`.                                         |
| `iwci-git`      | Shallow fetch with a persistent cache, checkout into a snapshot, commits.                          |
| `iwci-deps`     | pnpm, npm, Bun, Go, Cargo, pip, Composer and Bundler installers over a verifying, caching fetcher. |
| `iwci-store`    | R2 and local object stores, manifests, tool resolution.                                            |
| `iwci-runtime`  | Wasmer: compiled-module cache, WASI/WASIX commands, the tsc-host ABI, environments.                |
| `iwci`          | The scheduler and the `iwci` command.                                                              |
| `iwci-vm`       | `platform: linux` jobs: QEMU, workspace images, the agent's link.                                  |
| `iwci-vm-proto` | The wire between the runner and the agent in a machine, and the `.gitignore` rules both use.       |
| `iwci-guest`    | The agent inside each machine (Linux init; a dormant Windows scheduled task).                      |

## Development

```sh
cd ci-runner
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

Tests never reach the network. The ones that need real artifacts say which
environment variable points them at the files: gofmt (`IWCI_TEST_GOFMT_WASM`)
and the bash environment (`IWCI_TEST_WEBC_DIR`, an environment's `dist/`
directory) skip without one, and the TypeScript module and live registries
are `#[ignore]`d. `IWCI_REQUIRE_FIXTURES=1` turns those skips into failures,
which is how CI runs them.

### Testing the builtins

`builtins/test.sh` tests builtins the way a user meets them: it builds each
with its own `build.sh`, publishes it to a throwaway store with `iwci
publish`, and runs pipelines through `iwci run` against a fixture
repository that has something to pass and something to fail for each tool.

```sh
cargo build -p iwci
bash builtins/test.sh                        # gofmt and bash
bash builtins/test.sh typescript oxfmt       # needs their toolchains
bash builtins/test.sh python php             # need the internet (pip, Composer)
bash builtins/test.sh go                     # every minor; go@1.27 for one
bash builtins/test.sh bash kubectl           # needs Go's archive and modules
bash builtins/test.sh bash openssh           # needs ssh-keygen here, and the internet
bash builtins/v8/archive.sh fetch          # V8 for the bridge; needs the bucket
cargo build -p iwci --features node && bash builtins/test.sh bash-node
eval "$(bash crates/iwci-sandbox/tests/fixtures.sh /tmp/sandbox)"  # gVisor
sudo systemd-run --scope -p Delegate=yes env IWCI_NATIVE_SANDBOX="$IWCI_TEST_GVISOR" \
  bash builtins/test.sh rust                 # native, as root in a cgroup of its own
```

A job whose key ends in `-passes` must pass and one ending in `-fails` must
fail; a tool that will not resolve or start is an error and fails the test.
`SKIP_BUILD=1` reuses what is already in `dist/`.

Every environment carries Git, which `builtins/environments/git/build.sh`
builds from source (two or three minutes); a build already in
`dist/package/git/` is used as it is, and CI keeps one per architecture in
[the build cache](#the-build-cache).

In CI, `ci-runner.yml` builds and tests gofmt and bash on every change.
`ci-runner-builtins.yml` builds and tests typescript, oxfmt and bash-node,
which each need a large toolchain, python and php, whose tests install
from the internet, each Go minor, OpenSSH, and builtin:rust, whose jobs
run in the native sandbox as root, on x86_64 and on ARM64, on changes to
the builtins, the runtime or the store, and
nightly, because those builds resolve crates and a WASIX toolchain that
this repository does not pin byte for byte. The Node job
runs on x86_64; `ci-runner.yml`'s "Build and test with Node on ARM64" job
builds the `node` feature on ARM64 on every change, so the second
architecture cannot break unnoticed, and runs `iwci`'s and `iwci-runtime`'s
tests with it (`cargo test -p iwci -p iwci-runtime --features iwci/node`),
since the feature changes how the crates under them are built.

### The build cache

The slow builds CI makes (ClickHouse takes three to four hours, Edge.js
about ten minutes, Git, each Go minor, kubectl, OpenSSH, tsc-rs and oxfmt a
few each) go through `builtins/build-cache.sh`, which keeps each one in the
runner pool's bucket under `build-cache/`, keyed by what it is built from.
A job asks for the build of its key: one already there is downloaded and
checked, and anything else is built and stored.

```sh
bash builtins/build-cache.sh build edgejs git   # restore each, or build and store it
bash builtins/build-cache.sh fetch clickhouse   # restore only; sets `hit` for the step
bash builtins/build-cache.sh key clickhouse     # the key and what went into it
```

The key is the SHA-256 of a listing that is stored beside each entry as
`inputs.txt`:

- `BUILD_CACHE_VERSION` in the script, a salt;
- the build's spec (its inputs, outputs and command, and the variables its
  script reads as overrides);
- the platform: `uname -s -m` and `/etc/os-release`'s `ID` and
  `VERSION_ID`, so each architecture has its own builds;
- `BUILD_CACHE_TOOLCHAIN`, what the workflow job installs for the build;
- the path, mode and SHA-256 of every file under the spec's inputs. Every
  build script pins its upstream sources and toolchains by commit, tag or
  hash, so those pins are in the key with it.

| Build             | Inputs (with `builtins/lib.sh`, the platform and the salt)                                                | Checked after a restore against             |
| ----------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `clickhouse`      | `environments/clickhouse/` (build script, `cloudhouse-ci.patch`, `server.mjs`)                            | `CLICKHOUSE_PKG` in `environments/build.sh` |
| `edgejs`          | `environments/edgejs/` (build script and every patch), `EDGEJS_VERIFY`                                    | `EDGEJS_PKG`                                |
| `git`             | `environments/git/`, `environments/edgejs/wasix-libc-*.patch`                                             | `GIT_PKG`                                   |
| `go@<minor>`      | `environments/go/build.sh`, `environments/go/<minor>/`                                                    | that minor's `go_pkgs` line                 |
| `kubectl@<minor>` | `kubectl/`, `environments/go/`                                                                            | `release()` in `kubectl/build.sh`           |
| `openssh`         | `openssh/`, `environments/git/`, `environments/edgejs/wasix-libc-*.patch`, `environments/go/`             | `PROGRAMS` in `openssh/build.sh`            |
| `typescript`      | `typescript/`, `rust-toolchain.toml`, `TSC_RS_TAG`, `TS_VERSION`; the job's Binaryen and Node versions    | nothing pinned; rebuilt nightly             |
| `oxfmt`           | `oxfmt/`, `rust-toolchain.toml`, `OXC_TAG`, `OXFMT_VERSION`; the job's cargo-wasix version and Ubuntu lld | nothing pinned; rebuilt nightly             |

Too much in a key costs a rebuild; too little serves a stale build, so a
spec lists every file its build reads, its own directory whole. A new slow
build is a new case in the script's `spec`.

**Scopes.** A push, schedule or manual run on `main` reads and writes
`build-cache/main/`. A pull request from this repository reads `main/` and
then its own `build-cache/pr/<number>/`, and writes only that, so nothing a
pull request builds is ever read by `main` or another pull request; a
lifecycle rule on the bucket (`expire-build-cache-pr`) removes `pr/`
entries after 14 days. A pull request from a fork has no secrets and builds
everything, as it would with no cache. A run with credentials on any other
ref reads `main/` and writes nothing. The build itself runs without the
bucket's credentials in its environment, since it runs third-party code.

**An entry** is `build-cache/<scope>/<name>/<key>/`: the outputs (paths
under `dist/`) as `payload-<sha256>.tar.gz`, `inputs.txt`, and
`manifest.json`, written last, which names the payload and records the
commit and the run that built it. A restore checks the payload against the
hash in its name, refuses an archive with anything but plain files and
directories under the spec's outputs, and then checks each pinned output
against its pin; an entry that fails any of these is treated as a miss
and built again. `environments/build.sh` checks every package against its
pin once more when it assembles an environment.

**The nightly run** rebuilds `typescript` and `oxfmt` rather than reading
them, and stores the result over the old entry: their builds resolve crates
and a WASIX toolchain this repository does not pin byte for byte, which is
what that run is there to notice. Everything else it reads from the cache.

**To rebuild**, bump `BUILD_CACHE_VERSION` in `builtins/build-cache.sh` (every
build), or delete one entry (`build-cache/main/<name>/<key>/`, the key from
`build-cache.sh key <name>` on the runner's platform), or set
`BUILD_CACHE=off` on a step to build without reading or writing. Published
builtin and environment versions stay immutable either way: the cache only
decides whether CI builds, never what a version holds.
