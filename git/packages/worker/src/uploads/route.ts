/**
 * The two routes of uploaded images and videos (contract `uploads.ts`,
 * `urls.ts`), outside the JSON API because their bodies are a file's bytes:
 *
 * | Route                                   | For                                     |
 * | --------------------------------------- | --------------------------------------- |
 * | `POST /:owner/:repo/uploads?name=`      | attaching a file to text in the repository |
 * | `GET  /-/uploads/:repositoryId/:name`   | showing it, to the repository's readers |
 *
 * Who gets what:
 *
 * - **Uploading** takes `read` on the repository, as commenting does
 *   (`issues.createComment`), from a person (a session from this site, or a
 *   personal access token) or an agent: a CI job's token for this
 *   repository, an agent session's branch token or an agent's marker token
 *   for one of its branches. Not an API key or a deploy key, which never
 *   write text. Not an archived repository, where nothing is written. With
 *   no credential the answer is 401; to a repository the caller cannot read
 *   it is 404, as for a missing one.
 * - **Reading** takes `read` on the repository the file belongs to, so an
 *   upload to a private repository is as private as the repository: to
 *   anyone else, signed in or not, it is a 404 exactly like a file that does
 *   not exist. The page shows it with the reader's session cookie, which a
 *   `GET` from this site's own pages carries; an agent reads it with its
 *   token.
 *
 * Everything that touches Postgres is behind {@link UploadsDirectory}, so
 * the tests run these routes with no database.
 */
import { parseUploadFilePath, uploadMarkdown } from "@infrawrench/git-contract";
import type { UploadAnswer } from "@infrawrench/git-contract";
import { type RepoAccess, hasAccess } from "../auth/access";
import type { Principal } from "../auth/principal";
import { type UploadBucket, serveStoredUpload, storeUpload } from "./store";

export interface UploadsAuthentication {
  readonly principal: Principal;
  /** It presented a credential that was refused: 401. */
  readonly refused: boolean;
  /** `Set-Cookie` lines for the answer: a refreshed session, or a cleared one. */
  readonly setCookies: readonly string[];
}

/** A repository as these routes need it, with what the caller may do in it. */
export interface UploadsRepository {
  readonly id: string;
  readonly archived: boolean;
  readonly access: RepoAccess;
}

export interface UploadsDirectory {
  authenticate(request: Request): Promise<UploadsAuthentication>;
  /** The 429 when the caller is past its budget for this request, else null. */
  admit(request: Request, principal: Principal): Promise<Response | null>;
  /** `owner/repo` and the principal's access to it. Null when there is none. */
  byPath(owner: string, repo: string, principal: Principal): Promise<UploadsRepository | null>;
  /** The same by the repository's id. Null when there is none. */
  byId(repositoryId: string, principal: Principal): Promise<UploadsRepository | null>;
}

export interface UploadsDeps {
  readonly directory: UploadsDirectory;
  readonly bucket: UploadBucket;
  /** This site's origin, for the answer's `absoluteUrl`. */
  readonly origin: string;
}

const json = (status: number, body: unknown, setCookies: readonly string[] = []): Response => {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const cookie of setCookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
};

const failure = (status: number, error: string, setCookies: readonly string[] = []): Response =>
  json(status, { error }, setCookies);

const plain = (status: number, body: string, extra: Record<string, string> = {}): Response =>
  new Response(`${body}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...extra },
  });

const withCookies = (response: Response, setCookies: readonly string[]): Response => {
  if (setCookies.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const cookie of setCookies) headers.append("set-cookie", cookie);
  return new Response(response.body, { status: response.status, headers });
};

/** Who put a file there, kept beside it and never served. */
export const uploaderOf = (principal: Principal): string => {
  switch (principal.kind) {
    case "user":
      return `user:${principal.userId}`;
    case "job":
      return principal.agentRef
        ? `agent:${principal.agentRef}`
        : principal.ref
          ? `agent-session:${principal.ref}`
          : `job:${principal.runId ?? "unknown"}`;
    default:
      return principal.kind;
  }
};

/** Whether this kind of caller writes text at all. */
const writesText = (principal: Principal): boolean =>
  principal.kind === "user" || (principal.kind === "job" && principal.workspaceId == null);

/** `POST /<owner>/<repo>/uploads?name=<file name>`, the file as the body. */
export const handleUpload = async (
  request: Request,
  route: { readonly owner: string; readonly repo: string; readonly rest: readonly string[] },
  deps: UploadsDeps,
): Promise<Response> => {
  if (route.rest.length !== 0) return plain(404, "Not Found");
  if (request.method !== "POST") return plain(405, "Method Not Allowed", { allow: "POST" });
  const discard = () => request.body?.cancel().catch(() => undefined);

  const { principal, refused, setCookies } = await deps.directory.authenticate(request);
  if (refused) {
    await discard();
    return failure(401, "That credential was not accepted");
  }
  if (principal.kind === "anonymous") {
    await discard();
    return failure(401, "Sign in to attach files", setCookies);
  }
  const limited = await deps.directory.admit(request, principal);
  if (limited !== null) {
    await discard();
    return withCookies(limited, setCookies);
  }
  const repository = await deps.directory.byPath(route.owner, route.repo, principal);
  if (repository === null || !hasAccess(repository.access, "read")) {
    await discard();
    return failure(404, "Repository not found", setCookies);
  }
  if (!writesText(principal)) {
    await discard();
    return failure(403, "Files are attached by a person or an agent", setCookies);
  }
  if (repository.archived) {
    await discard();
    return failure(403, "This repository is archived", setCookies);
  }

  const stored = await storeUpload(deps.bucket, request, repository.id, uploaderOf(principal));
  if (!stored.ok) return failure(stored.status, stored.problem, setCookies);
  const answer: UploadAnswer = {
    url: stored.path,
    absoluteUrl: `${deps.origin}${stored.path}`,
    markdown: uploadMarkdown(
      stored.path,
      stored.kind,
      new URL(request.url).searchParams.get("name"),
    ),
    kind: stored.kind,
    type: stored.type,
    size: stored.size,
  };
  return json(201, answer, setCookies);
};

/** `GET` or `HEAD /-/uploads/<repository id>/<name>`. */
export const serveUpload = async (request: Request, deps: UploadsDeps): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return plain(405, "Method Not Allowed", { allow: "GET, HEAD" });
  }
  const parsed = parseUploadFilePath(new URL(request.url).pathname);
  if (parsed === null) return plain(404, "Not Found");

  const { principal, refused, setCookies } = await deps.directory.authenticate(request);
  if (refused) return plain(401, "Unauthorized");
  const limited = await deps.directory.admit(request, principal);
  if (limited !== null) return withCookies(limited, setCookies);
  const repository = await deps.directory.byId(parsed.repositoryId, principal);
  if (repository === null || !hasAccess(repository.access, "read")) {
    return withCookies(plain(404, "Not Found"), setCookies);
  }
  return withCookies(
    await serveStoredUpload(request, deps.bucket, repository.id, parsed.name),
    setCookies,
  );
};
