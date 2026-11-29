# Secret files in CI and Terraform runs: the plan

Phase 9 of secret files (`git/README.md` "Secret files"), split off as its own piece of work because it reaches four places that change together: the app's dispatcher (`server-core/src/ci/`), the runner (`ci-runner/`), the proxy (`app/packages/ci-proxy`) and the forge's store.

**Built.** Where it lives: the `sf` claim in client-core `git-job-token.ts`; the opt-in table `git_secret_ci_lends` and its rules in server-core `git/secret-ci-lends.ts`; the app's side in `server-core/src/ci/secret-files.ts` (and `terraform.ts` for the `*.tfvars`); the forge's internal route in `git/packages/worker/src/ci/secret-files.ts` (`POST /-/ci/secret-files`, and `/list`, which the Terraform generator asks); the settings section on Settings > Secret files; the runner's `secret-files:` key and `lent.secret-files` (`ci-runner/README.md`, "Secret files"). The proxy passes `lent` through as it is and needed no change. Where the build departs from the text below: a job with `secret-files:` and `cloud:` is refused when the pipeline is read (a cloud job's machine downloads an archive and is lent nothing into its clone), and a Terraform run lists the secret `*.tfvars` directly in its root, which is where Terraform reads them from. The rest of this file is the plan as it was written.

## What a job gets

A trusted run's checkout has its repository's secret files smudged before the job starts, the way `env-file:` lends a `.infraenv` (`server-core/src/ci/env-file.ts` `lendFile`). A branch proposed from a fork gets none, and a job of such a run that asks fails as with any other lent name, held by `ci/__tests__/dispatch-body.test.ts` with a new case.

The pipeline names what it wants, so nothing is lent by surprise and a job that does not need them is still task-cacheable:

```yaml
jobs:
  deploy:
    using: env:bash-node@24
    secret-files: [config/prod.yaml, deploy/id_ed25519]
    run: ./deploy.sh
```

`secret-files:` is a new pipeline key: `iwci-spec/src/raw.rs`, `schema/ci.schema.json` and the README's tables in one change (`iwci-spec/tests/schema.rs` fails until the schema matches), up to 32 literal paths, no globs, no `${{ }}`.

## Who decides

The file is anyone's who can push, so the pipeline decides nothing. At dispatch the app:

1. Refuses for an untrusted run (a fork's branch page), before anything is read.
2. Asks the forge's store for the files at the run's commit, as a reader would: a new internal path, not the public API, because no person is behind a run. The app and the forge already share the job token key; a token minted for this with a new claim, `sf` (secret files, the run's id and commit), is refused by every verifier that does not serve it, as the root `CLAUDE.md` requires of a new claim. Only the repository's Durable Object answers it, and only for that commit's paths.
3. Requires an opt-in, like connections and resources: a repository administrator turns "Lend secret files to CI" on per repository and branch pattern (default off), so a writer who can edit a pipeline cannot read a secret file by printing it from a job on any branch. Without it, the job fails before it starts, naming the file and the setting.
4. Records the reveal in `git_secret_events` (`action` `ci`, the run id as `via`) and the organisation's audit log.

## What the runner does

- **Writes the files into the snapshot** before the job's first step, at their paths, mode 0600, replacing the pointer. The bytes travel as a lent value (`SecretPart`, like a secret, never in a plan or a report) and are written by the runner, never by job code.
- **Masks every value**: each file's whole contents and every value of 8 or more characters (a structured file's raw spans with and without quotes, a whole file's lines and `KEY=value` right-hand sides; the forge's `review/secret-values.ts` `valuesOf` is the rule to restate in Rust, with shared test cases) go into `schedule::Masker`. Tests prove the canary is absent from the live log, captured output, errors, `$IWCI_OUTPUT` and text `downloads:`.
- **Never task-caches** a job with `secret-files:`, and never shares it with a helper in a split run (`split::tied`), as with `env-file:`.
- `iwci run` reads them from `IWCI_LENT_FILE` like the rest of `lent`.

## Terraform

A Terraform run on the forge (`server-core/src/ci/terraform.ts`) gets the `*.tfvars` under the workspace's root that are secret files the same way, under the same trust rule (never a fork, only a trusted plan or apply) and the same opt-in, listed by the generated pipeline rather than written by anyone. Terraform prints variable values in plans unless they are `sensitive`; the masker covers the log, and `terraformOutputWithheld` already keeps a run's output to `write`.

## Tests that must exist

- The canary absent from every path a job's text leaves by (runner), with the job having used the file.
- A fork's branch page that changes a secret file gets no plaintext: dispatch refuses, and the forge's store is never asked.
- The opt-in off: the job fails before it starts and nothing is read.
- The `sf` claim refused on smart HTTP, raw, archive, Terraform and the API.
