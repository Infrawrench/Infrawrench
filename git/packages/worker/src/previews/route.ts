/**
 * The one route of HTML previews (contract `previews.ts`, `urls.ts`):
 *
 * | Route                                    | For                                             |
 * | ---------------------------------------- | ----------------------------------------------- |
 * | `GET /-/previews/:repositoryId/:name`    | drawing a document in a frame on a branch page |
 *
 * There is no route that takes one: a document arrives in a trace entry
 * (`api/handlers/traces.ts`), where it is masked like everything else an
 * entry carries before `store.ts` keeps it.
 *
 * **Reading** takes `read` on the repository the document belongs to, as an
 * uploaded file does (`uploads/route.ts`), from the same callers and decided
 * by the same lookup: to anyone else it is a 404, exactly like a document
 * that does not exist. What it is then served as is `store.ts`'s.
 */
import { parseHtmlPreviewPath } from "@infrawrench/git-contract";
import { hasAccess } from "../auth/access";
import type { UploadsDirectory } from "../uploads/route";
import { type PreviewBucket, serveHtmlPreview } from "./store";

export interface PreviewsDeps {
  readonly directory: Pick<UploadsDirectory, "authenticate" | "admit" | "byId">;
  readonly bucket: PreviewBucket;
}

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

/** `GET` or `HEAD /-/previews/<repository id>/<name>`. */
export const servePreview = async (request: Request, deps: PreviewsDeps): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return plain(405, "Method Not Allowed", { allow: "GET, HEAD" });
  }
  const parsed = parseHtmlPreviewPath(new URL(request.url).pathname);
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
    await serveHtmlPreview(request, deps.bucket, repository.id, parsed.name),
    setCookies,
  );
};
