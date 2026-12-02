/**
 * How a chat's tools reach the forge: its own JSON API, in this process, as
 * the person chatting.
 *
 * The MCP server does the same with the caller's `Authorization` header
 * (`mcp/api.ts`). A chat has no header to pass: the person is signed in by
 * a session cookie, and replaying the cookie on every inner request would
 * refresh a session from many places at once (a refresh token is used
 * once). So the chat has an API handler of its own whose `authenticate`
 * answers with the principal the turn already authenticated, looked up by
 * the inner request object itself. The handler is never reachable from the
 * network: only a `Request` this module made and registered is anyone, and
 * every other request is a refused credential.
 *
 * Everything else is the API's, exactly as for any caller: `repoAccess`,
 * the gates, a token's scope, an archived repository, the limits and the
 * rate budgets (counted against the person).
 */
import type { Authenticated } from "../auth/authenticate";
import { ANONYMOUS, type Principal } from "../auth/principal";
import type { Env } from "../env";
import type { Ctx } from "../http/router";
import { type ApiCall, inProcessApi } from "../mcp/api";
import type { GitApiHandler } from "../api/server";
import type { RepoReaderFactory } from "../repo/select";

const acting = new WeakMap<Request, Principal>();

const refused: Authenticated = { principal: ANONYMOUS, refused: true, setCookies: [], email: null };

let handler: Promise<GitApiHandler> | undefined;

const build = (readers: RepoReaderFactory | undefined): Promise<GitApiHandler> =>
  import("../api/server").then(({ makeGitApi }) =>
    makeGitApi({
      authenticate: async (request) => {
        const principal = acting.get(request);
        return principal ? { principal, refused: false, setCookies: [], email: null } : refused;
      },
      ...(readers ? { readers } : {}),
    }),
  );

/** One handler per isolate; a test that brings its own repository readers gets its own. */
const actingHandler = (readers: RepoReaderFactory | undefined): Promise<GitApiHandler> =>
  readers ? build(readers) : (handler ??= build(undefined));

/** The API as `principal`, for the length of one turn. */
export const actingApi = (
  env: Env,
  ctx: Ctx,
  principal: Principal,
  origin: string,
  readers?: RepoReaderFactory,
): ApiCall => {
  const loaded = actingHandler(readers);
  return inProcessApi(
    async (request) => {
      acting.set(request, principal);
      return (await loaded).handle(request, env, ctx);
    },
    origin,
    // The handler above reads no header; this one only says the request is not anonymous.
    "Chat",
  );
};
