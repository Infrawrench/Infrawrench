/**
 * The internal route Infrawrench CI reads a run's secret files through
 * (`git/SECRET-FILES-CI.md`). Not the JSON API: no person is behind a run,
 * so nothing here is decided by `secretAccess`. Only the app calls it, at a
 * run's dispatch (`server-core/src/ci/secret-files.ts`), with a job token it
 * minted for that.
 *
 * | Route                            | Token                     | Answers                              |
 * | -------------------------------- | ------------------------- | ------------------------------------ |
 * | `POST /-/ci/secret-files`        | `sf` bound to the commit  | the plaintext of the named files     |
 * | `POST /-/ci/secret-files/list`   | a plain read job token    | which files of a directory are secret |
 *
 * - **The repository is the token's**, never the request's: the body names a
 *   commit, a branch and paths, and the token names the repository by id.
 * - **A secret files token reads its commit's files and nothing else**
 *   (client-core `git-job-token.ts`, the `sf` claim): every other verifier
 *   refuses it, and this route takes no other kind of token for plaintext.
 * - **The opt-in is checked again here**, against the branch the app says the
 *   run is on: "Lend secret files to CI" (`git_secret_ci_lends`). The app,
 *   which signs the token, decides first; this is the second line, so a
 *   repository whose administrators never turned it on is never read.
 * - **A file is all or nothing.** One whose contents are purged, or that the
 *   store does not hold in full, is refused with a reason rather than handed
 *   over half filled, and so is one larger than CI takes.
 * - **Every reveal is recorded** in `git_secret_events` (`ci`, the path and
 *   the commit, with the run's id as `via`), never with a value. The app
 *   writes the organisation's audit log (`ci.lend`), naming who allowed it.
 * - **The listing is no secret**: any reader of the repository can see which
 *   files are secret and where. It is what the Terraform pipeline generator
 *   asks, to name a workspace's secret `*.tfvars`.
 *
 * Nothing here logs a value, a path's contents or a token.
 */
import type { SecretMode } from "@infrawrench/client-core/git-secret-files";
import type { JobTokenClaims } from "../auth/job-token";
import type { SecretEvent } from "../db/secret-readers";
import type { RepositoryWithOwner } from "../db/repositories";
import type { RepoReader } from "../repo/reader";

/** The most paths one job may name (`secret-files:`), and so one request. */
export const MAX_CI_SECRET_FILES = 32;
/** The most one file may be: a lent value's limit in the runner (`lent.rs` `MAX_VALUE_BYTES`). */
export const MAX_CI_SECRET_FILE_BYTES = 64 * 1024;
/** A request body is a commit, a branch and a few paths. */
const MAX_BODY_BYTES = 64 * 1024;
/** The most a listing answers: a job takes 32. */
const MAX_LISTED = 200;

const SHA = /^[0-9a-f]{40}$/;

export interface CiSecretFilesDeps {
  /** The token's claims, or null. `secretFiles` set: only a token for that commit's secret files passes. */
  verify(token: string, expect: { readonly secretFiles?: string }): Promise<JobTokenClaims | null>;
  repository(id: string): Promise<RepositoryWithOwner | null>;
  /** The pattern that lends this repository's secret files to CI on `branch`, or null. */
  lendOn(repositoryId: string, branch: string): Promise<{ readonly pattern: string } | null>;
  reader(repository: RepositoryWithOwner): Pick<RepoReader, "revealSecrets" | "secretFiles">;
  /** Records reveals; never awaited by the answer. */
  record(events: readonly SecretEvent[]): void;
}

export type CiSecretFileAnswer =
  | { readonly path: string; readonly mode: SecretMode; readonly content: string }
  | { readonly path: string; readonly refused: string };

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });

const failure = (status: number, error: string): Response => json(status, { error });

const bearer = (request: Request): string | null => {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(iwj_[A-Za-z0-9_.-]+)$/.exec(header.trim());
  return match ? match[1]! : null;
};

/** The body as JSON, or null when it is not, is too large, or is not an object. */
async function bodyOf(request: Request): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether `path` is a path a job may name: relative to the repository's
 * root, no empty, `.` or `..` segments, no control characters, at most 512
 * bytes. The runner refuses the same in a pipeline (`secret-files:`).
 */
export function ciSecretPathOk(path: unknown): path is string {
  if (typeof path !== "string" || path.length === 0 || path.length > 512) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

const base64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

/** `POST /-/ci/secret-files`: the plaintext of the named secret files at a commit, for one run. */
export async function ciSecretFiles(request: Request, deps: CiSecretFilesDeps): Promise<Response> {
  if (request.method !== "POST") return failure(405, "POST only.");
  const token = bearer(request);
  if (token === null) return failure(401, "A job token is required.");
  const body = await bodyOf(request);
  if (body === null)
    return failure(400, "The body is a JSON object of `commit`, `branch` and `paths`.");
  const { commit, branch, paths } = body;
  if (typeof commit !== "string" || !SHA.test(commit)) {
    return failure(400, "`commit` is a full commit id.");
  }
  if (typeof branch !== "string" || branch.length === 0 || branch.length > 255) {
    return failure(400, "`branch` is the run's branch.");
  }
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    paths.length > MAX_CI_SECRET_FILES ||
    !paths.every(ciSecretPathOk) ||
    new Set(paths).size !== paths.length
  ) {
    return failure(400, `\`paths\` is 1 to ${MAX_CI_SECRET_FILES} distinct repository paths.`);
  }

  const claims = await deps.verify(token, { secretFiles: commit });
  if (!claims) return failure(401, "The job token is not one for this commit's secret files.");
  const repository = await deps.repository(claims.repositoryId);
  if (!repository) return failure(404, "No such repository.");
  const lend = await deps.lendOn(repository.repository.id, branch);
  if (!lend) {
    return failure(
      403,
      `Lending secret files to CI is off for ${branch} in this repository; an administrator turns it on in its Secret files settings.`,
    );
  }

  const files = await deps.reader(repository).revealSecrets({ commit, paths: paths as string[] });
  const at = commit.slice(0, 7);
  const answers: CiSecretFileAnswer[] = [];
  const revealed: SecretEvent[] = [];
  for (const file of files) {
    const path = file.path;
    if (file.mode === null) {
      answers.push({ path, refused: `\`${path}\` is not a secret file at ${at}` });
    } else if (file.purged.length > 0) {
      answers.push({
        path,
        refused: `the contents of \`${path}\` at ${at} were purged from this repository`,
      });
    } else if (file.missing.length > 0 || file.content === null) {
      answers.push({
        path,
        refused: `git.infrawrench.com does not hold the contents of \`${path}\` at ${at}; push them with the secret file filter (\`infrawrench git secret\`)`,
      });
    } else if (file.content.length > MAX_CI_SECRET_FILE_BYTES) {
      answers.push({
        path,
        refused: `\`${path}\` is larger than ${MAX_CI_SECRET_FILE_BYTES / 1024} KiB, the most a secret file lent to CI may be`,
      });
    } else {
      answers.push({ path, mode: file.mode, content: base64(file.content) });
      revealed.push({
        repositoryId: repository.repository.id,
        userId: null,
        action: "ci",
        path,
        commitOid: file.commitOid,
        via: claims.runId ?? "ci",
      });
    }
  }
  if (revealed.length > 0) deps.record(revealed);
  return json(200, { commit, files: answers });
}

/**
 * `POST /-/ci/secret-files/list`: the secret files directly in a directory at
 * a commit (`""` for the root), by path and mode. No plaintext; a plain read
 * job token for the repository.
 */
export async function listCiSecretFiles(
  request: Request,
  deps: Pick<CiSecretFilesDeps, "verify" | "repository" | "reader">,
): Promise<Response> {
  if (request.method !== "POST") return failure(405, "POST only.");
  const token = bearer(request);
  if (token === null) return failure(401, "A job token is required.");
  const body = await bodyOf(request);
  if (body === null) return failure(400, "The body is a JSON object of `commit` and `directory`.");
  const { commit, directory } = body;
  if (typeof commit !== "string" || !SHA.test(commit)) {
    return failure(400, "`commit` is a full commit id.");
  }
  if (typeof directory !== "string" || (directory !== "" && !ciSecretPathOk(directory))) {
    return failure(400, "`directory` is a repository path, or empty for its root.");
  }
  const claims = await deps.verify(token, {});
  if (!claims) return failure(401, "The job token is not accepted here.");
  const repository = await deps.repository(claims.repositoryId);
  if (!repository) return failure(404, "No such repository.");
  const { files, truncated } = await deps.reader(repository).secretFiles({ ref: commit });
  const prefix = directory === "" ? "" : `${directory}/`;
  const inDirectory = files.filter(
    (file) => file.path.startsWith(prefix) && !file.path.slice(prefix.length).includes("/"),
  );
  return json(200, {
    commit,
    files: inDirectory.slice(0, MAX_LISTED).map((file) => ({ path: file.path, mode: file.mode })),
    truncated: truncated || inDirectory.length > MAX_LISTED,
  });
}
