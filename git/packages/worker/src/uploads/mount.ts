/**
 * What `src/index.ts` wires for uploaded images and videos (`route.ts`):
 * credentials and access from `src/auth`, repositories from Postgres, the
 * files in `OBJECTS`.
 *
 * Each lookup opens its own database client and closes it before the body
 * is read, so a long upload holds no connection. The MCP server's
 * `upload_media` tool calls {@link uploadFromScope} from inside the database
 * scope it already has.
 */
import { authenticateRequest } from "../auth/authenticate";
import type { Principal } from "../auth/principal";
import { repoAccess } from "../auth/repo-access";
import { withDb } from "../db/client";
import { getRepository, getRepositoryById, toRepoForAccess } from "../db/repositories";
import type { RepositoryWithOwner } from "../db/repositories";
import { type Env, siteOrigin } from "../env";
import { admissionFor } from "../http/admission";
import type { Ctx, Route } from "../http/router";
import { type UploadsDeps, type UploadsRepository, handleUpload, serveUpload } from "./route";
import type { UploadBucket } from "./store";

/** Repository ids are UUIDs; anything else is no repository, and never reaches Postgres. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Run = <T>(fn: () => Promise<T>) => Promise<T>;

const withAccess = async (
  found: RepositoryWithOwner | null,
  principal: Principal,
): Promise<UploadsRepository | null> =>
  found === null
    ? null
    : {
        id: found.repository.id,
        archived: found.repository.archived,
        access: await repoAccess(principal, toRepoForAccess(found)),
      };

const deps = (env: Env, run: Run): UploadsDeps => ({
  origin: siteOrigin(env),
  bucket: env.OBJECTS as unknown as UploadBucket,
  directory: {
    // Agents upload too: an agent session's branch token and an agent's
    // marker token are taken here, and reach only their own repository
    // (`repoAccess` for a job principal).
    authenticate: (request) =>
      run(() => authenticateRequest(request, env, { refTokens: true, agentTokens: true })),
    admit: (request, principal) => admissionFor(env).admit(request, principal),
    byPath: (owner, repo, principal) =>
      run(async () => withAccess(await getRepository(owner, repo), principal)),
    byId: (repositoryId, principal) =>
      UUID.test(repositoryId)
        ? run(async () => withAccess(await getRepositoryById(repositoryId), principal))
        : Promise.resolve(null),
  },
});

const fresh =
  (env: Env, ctx: Ctx): Run =>
  (fn) =>
    withDb(env, ctx, fn);

/** Who is asking and what they may read, each lookup in a database client of its own: HTML previews use it too (`previews/mount.ts`). */
export const uploadsDirectory = (env: Env, ctx: Ctx): UploadsDeps["directory"] =>
  deps(env, fresh(env, ctx)).directory;

export const uploadFetch = (
  request: Request,
  env: Env,
  ctx: Ctx,
  route: Extract<Route, { kind: "upload" }>,
): Promise<Response> => handleUpload(request, route, deps(env, fresh(env, ctx)));

export const uploadFileFetch = (request: Request, env: Env, ctx: Ctx): Promise<Response> =>
  serveUpload(request, deps(env, fresh(env, ctx)));

/** An upload from a caller already inside a database scope: the MCP server's tool. */
export const uploadFromScope = (
  request: Request,
  env: Env,
  route: { readonly owner: string; readonly repo: string },
): Promise<Response> =>
  handleUpload(
    request,
    { ...route, rest: [] },
    deps(env, (fn) => fn()),
  );
