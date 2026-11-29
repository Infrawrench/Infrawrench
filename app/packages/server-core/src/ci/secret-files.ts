/**
 * Secret files lent to a run's jobs (`secret-files:` in a pipeline, the run
 * request's `lent.secret-files`; `git/SECRET-FILES-CI.md`,
 * `ci-runner/README.md` "Secret files").
 *
 * A secret file (`filter=iwsecret`, git.infrawrench.com) is committed as a
 * pointer or a skeleton; its contents are in the forge's store, and only the
 * repository's secret readers see them. Anyone who can push can edit a
 * pipeline, so the pipeline decides nothing. What a job gets is decided
 * here, at dispatch:
 *
 * 1. **Never for an untrusted run.** A fork's branch page or pull request is
 *    sent no `lent` at all, and the forge is never asked: the runner fails
 *    every job that names a file with its own reason.
 * 2. **Only where an administrator turned it on.** "Lend secret files to CI"
 *    (`git_secret_ci_lends`) lists the branch patterns a run may be lent the
 *    files on; none means off. Without a pattern covering the run's branch
 *    every file is refused, naming the setting, and nothing is read.
 * 3. **Read as no person.** The app mints a job token bound to the run's
 *    commit's secret files (the `sf` claim, client-core `git-job-token.ts`)
 *    and asks the forge's internal route for exactly the paths the jobs
 *    name. The forge checks the token, checks the opt-in again for the
 *    branch, and records the reveal in `git_secret_events` (`ci`, the run's
 *    id). A file is lent whole or refused with a reason (not a secret file,
 *    purged, not held, too large).
 * 4. **Audited here too**: one `ci.lend` record in the organisation's audit
 *    log, naming the paths, the commit and who added the pattern.
 *
 * The bytes travel base64 in the request's `lent`, which the runner writes
 * into the job's clone (mode 0600), masks everywhere a job's text leaves by,
 * and keeps out of the task cache and of a split run's helpers. Nothing here
 * logs a value or stores one.
 */
import { and, asc, eq } from "drizzle-orm";

import { db } from "../db/client.js";
import { gitSecretCiLends, type CiJobAccess } from "../db/schema.js";
import { secretCiLendFor } from "../git/secret-ci-lends.js";
import type { LendRecord, LendingRun } from "./lend.js";

/** One file as the run request carries it (`LentSecretFile` in the runner). */
export type LentSecretFile =
  | { refused: string }
  | {
      /** The file as a reader's checkout has it, base64. */
      content: string;
      /** `file` (a pointer) or `structured` (YAML or JSON whose values are tokens). */
      mode: "file" | "structured";
    };

/** What a run is, as lending its secret files checks it. */
export interface SecretFilesRun extends LendingRun {
  /** The commit the runner checks out, whose files are read. */
  sha: string;
}

/** The runner's limits: entries per lent map (`lent.rs` `MAX_ENTRIES`) and paths per job. */
const MAX_ENTRIES = 64;
const PATHS_PER_REQUEST = 32;
const MAX_REASON = 1024;
const SHA = /^[0-9a-f]{40}$/;
const FETCH_TIMEOUT_MS = 20_000;
/** 32 files of 64 KiB, base64, and their JSON. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
/** Tokens for a dispatch: the request is made now. */
const TOKEN_TTL_SECONDS = 5 * 60;

/** A pattern that lends the files, as this module reads it. */
export interface SecretCiLend {
  pattern: string;
  addedByUserId: string | null;
}

/** One file as the forge's internal route answers it. */
export type ForgeSecretFile =
  | { path: string; mode: "file" | "structured"; content: string }
  | { path: string; refused: string };

/** Seam for tests: the opt-in, and the forge. */
export interface SecretFilesDeps {
  lends(gitRepositoryId: string): Promise<SecretCiLend[]>;
  /** The forge's answer for these paths at `sha`, asked with a token bound to that commit's secret files. */
  read(input: {
    gitRepositoryId: string;
    runId: string;
    sha: string;
    branch: string;
    paths: string[];
  }): Promise<ForgeSecretFile[]>;
}

const defaultDeps: SecretFilesDeps = {
  lends: (gitRepositoryId) =>
    db
      .select({ pattern: gitSecretCiLends.pattern, addedByUserId: gitSecretCiLends.addedByUserId })
      .from(gitSecretCiLends)
      .where(and(eq(gitSecretCiLends.repositoryId, gitRepositoryId)))
      .orderBy(asc(gitSecretCiLends.addedAt), asc(gitSecretCiLends.pattern)),
  read: readFromForge,
};

function refused(text: string): { refused: string } {
  return { refused: text.slice(0, MAX_REASON) };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Every distinct path the run's jobs name, in the order they first name it. */
export function secretFileRequests(access: readonly CiJobAccess[] | null): string[] {
  const out = new Set<string>();
  for (const job of access ?? []) for (const path of job.secretFiles ?? []) out.add(path);
  return [...out];
}

/** The sentence a job fails with when lending is off for its branch. */
export function lendingOffReason(path: string, run: Pick<LendingRun, "repoFullName" | "headRef">) {
  return `\`${path}\` is a secret file, and lending secret files to CI is off for ${run.headRef} in ${run.repoFullName}: an administrator turns on "Lend secret files to CI" for this branch in the repository's Secret files settings on git.infrawrench.com`;
}

/**
 * The `lent.secret-files` field for a run, and the audit record of what was
 * lent, or null when no job names a file or the run is a fork's (in which
 * case nothing is read and the forge is never asked).
 */
export async function lendSecretFiles(
  run: SecretFilesRun,
  access: readonly CiJobAccess[] | null,
  deps: SecretFilesDeps = defaultDeps,
): Promise<{ entries: Record<string, LentSecretFile>; records: LendRecord[] } | null> {
  if (run.fromFork) return null;
  const paths = secretFileRequests(access);
  if (paths.length === 0) return null;
  const entries: Record<string, LentSecretFile> = {};
  const wanted = paths.slice(0, MAX_ENTRIES);
  const all = (reason: (path: string) => string) => {
    for (const path of wanted) entries[path] = refused(reason(path));
    return { entries, records: [] };
  };

  if (!run.gitRepositoryId) {
    return all(
      (path) =>
        `\`${path}\` cannot be lent: secret files are a git.infrawrench.com feature, and ${run.repoFullName} is not there`,
    );
  }
  if (!SHA.test(run.sha)) return all((path) => `\`${path}\` cannot be lent: the run has no commit`);

  let lend: SecretCiLend | null;
  try {
    lend = secretCiLendFor(await deps.lends(run.gitRepositoryId), run.headRef);
  } catch (err) {
    return all((path) => `\`${path}\` could not be lent: ${message(err)}`);
  }
  if (!lend) return all((path) => lendingOffReason(path, run));

  const lent: string[] = [];
  for (let i = 0; i < wanted.length; i += PATHS_PER_REQUEST) {
    const chunk = wanted.slice(i, i + PATHS_PER_REQUEST);
    let answers: ForgeSecretFile[];
    try {
      answers = await deps.read({
        gitRepositoryId: run.gitRepositoryId,
        runId: run.id,
        sha: run.sha,
        branch: run.headRef,
        paths: chunk,
      });
    } catch (err) {
      for (const path of chunk) {
        entries[path] = refused(
          `\`${path}\` could not be read from git.infrawrench.com: ${message(err)}`,
        );
      }
      continue;
    }
    const byPath = new Map(answers.map((answer) => [answer.path, answer]));
    for (const path of chunk) {
      const answer = byPath.get(path);
      if (!answer) {
        entries[path] = refused(`git.infrawrench.com did not answer for \`${path}\``);
      } else if ("refused" in answer) {
        entries[path] = refused(answer.refused);
      } else {
        entries[path] = { content: answer.content, mode: answer.mode };
        lent.push(path);
      }
    }
  }

  const records: LendRecord[] =
    lent.length === 0
      ? []
      : [
          {
            kind: "secret-files",
            name: lend.pattern,
            entityId: run.gitRepositoryId,
            allowedBy: lend.addedByUserId,
            summary:
              `${lent.length} secret file${lent.length === 1 ? "" : "s"} at ${run.sha.slice(0, 7)} under the pattern ${lend.pattern}: ${lent.join(", ")}`.slice(
                0,
                4096,
              ),
          },
        ];
  return { entries, records };
}

/** The forge's answer, checked: never trusted to be the shape it says. */
function parseAnswer(body: unknown, paths: readonly string[]): ForgeSecretFile[] {
  const files = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) throw new Error("git.infrawrench.com answered something else");
  const asked = new Set(paths);
  const out: ForgeSecretFile[] = [];
  for (const raw of files as unknown[]) {
    if (typeof raw !== "object" || raw === null) continue;
    const { path, mode, content, refused: reason } = raw as Record<string, unknown>;
    if (typeof path !== "string" || !asked.has(path)) continue;
    if (typeof reason === "string" && reason.length > 0) {
      out.push({ path, refused: reason });
    } else if (
      (mode === "file" || mode === "structured") &&
      typeof content === "string" &&
      /^[A-Za-z0-9+/]*={0,2}$/.test(content)
    ) {
      out.push({ path, mode, content });
    }
  }
  return out;
}

/**
 * Asks the forge's internal route (`POST /-/ci/secret-files`) for these
 * paths, with a token good for this commit's secret files alone. Throws when
 * the forge cannot be asked or refuses the request as a whole (lending off,
 * a token it did not take), with the forge's own sentence.
 */
export async function readFromForge(
  input: { gitRepositoryId: string; runId: string; sha: string; branch: string; paths: string[] },
  fetcher: typeof fetch = fetch,
): Promise<ForgeSecretFile[]> {
  const { gitBaseUrl, mintGitJobToken } = await import("./source.js");
  const token = await mintGitJobToken(input.gitRepositoryId, input.runId, {
    secretFiles: input.sha,
    ttlSeconds: TOKEN_TTL_SECONDS,
  });
  const res = await fetcher(`${gitBaseUrl()}/-/ci/secret-files`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "infrawrench-ci",
    },
    body: JSON.stringify({ commit: input.sha, branch: input.branch, paths: input.paths }),
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const text = await res.text();
  if (text.length > MAX_ANSWER_BYTES) throw new Error("git.infrawrench.com answered too much");
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Said below, by status.
  }
  if (!res.ok) {
    const error = (body as { error?: unknown } | null)?.error;
    throw new Error(
      typeof error === "string" && error.length > 0
        ? error.slice(0, 300)
        : `git.infrawrench.com answered ${res.status}`,
    );
  }
  return parseAnswer(body, input.paths);
}

/** Of `paths`, those directly in `directory` (`""` for the repository's root). */
export function secretFilesIn(paths: readonly string[], directory: string): string[] {
  const prefix = directory === "" ? "" : `${directory}/`;
  return paths.filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"));
}

/**
 * Lists the secret files directly in a directory at a commit: the forge's
 * Worker answers from its own repository reader, the app over HTTP
 * ({@link listSecretFiles}).
 */
export type SecretFileLister = (sha: string, directory: string) => Promise<string[]>;

/**
 * The secret files directly in `directory` (`""` for the root) at `sha`,
 * by path: what the forge's listing route answers to a plain read token. No
 * plaintext. For the Terraform pipeline generator, which names a
 * workspace's secret `*.tfvars` (`terraform.ts`).
 */
export async function listSecretFiles(
  repo: { gitRepositoryId: string },
  sha: string,
  directory: string,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  if (!SHA.test(sha)) return [];
  const { gitBaseUrl, mintGitJobToken } = await import("./source.js");
  const token = await mintGitJobToken(repo.gitRepositoryId, "terraform-secret-files", {
    ttlSeconds: TOKEN_TTL_SECONDS,
  });
  const res = await fetcher(`${gitBaseUrl()}/-/ci/secret-files/list`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "infrawrench-ci",
    },
    body: JSON.stringify({ commit: sha, directory }),
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(
      `git.infrawrench.com answered ${res.status} for the secret files of ${directory || "the root"}`,
    );
  }
  const body = (await res.json().catch(() => null)) as { files?: unknown } | null;
  if (!Array.isArray(body?.files)) return [];
  return secretFilesIn(
    (body.files as unknown[])
      .map((f) => (typeof f === "object" && f !== null ? (f as { path?: unknown }).path : null))
      .filter((p): p is string => typeof p === "string"),
    directory,
  );
}
