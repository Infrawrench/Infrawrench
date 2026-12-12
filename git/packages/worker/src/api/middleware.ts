/**
 * The contract's two gates, enforced before a payload is decoded.
 *
 * - `Authentication`: who is calling. Refuses a credential we do not accept
 *   (401), enforces `RequiresUser`, `RequiresPlatformAdmin` and
 *   `RequiredOrgPermission`, holds writes until a signed-in person has a
 *   username, and provides `Caller`.
 * - `RepositoryAccess`: resolves `:owner/:repo`, answers 404 to anyone who
 *   cannot read it, enforces `RequiredAccess` (against the un-archived level
 *   where the endpoint is `AllowedWhenArchived`), and provides
 *   `CurrentRepository`.
 *
 * Both also leave what the handlers read on the fiber (`AuthRef`, `RepoRef`).
 */
import { Context, Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import {
  AllowedWhenArchived,
  Authentication,
  Caller,
  CurrentRepository,
  type GitPermission,
  RepositoryAccess,
  RequiredAccess,
  RequiredOrgPermission,
  RequiresPlatformAdmin,
  RequiresUser,
  accessAtLeast,
  forbidden,
  notFound,
  unauthorized,
} from "@infrawrench/git-contract";
import { hasPermission } from "@infrawrench/server-core/permissions/catalog";
import { platformAdminInBrowser } from "../auth/platform-admin";
import { type Principal, toCaller } from "../auth/principal";
import { repoAccess } from "../auth/repo-access";
import { getNamespaceForUser } from "../db/namespaces";
import { isTemporaryUserId } from "../db/temporary";
import { agentMayCall, isAgentEndpoint } from "./agent-token";
import { orgPermissions } from "../db/organizations";
import { getRepository, toRepoForAccess } from "../db/repositories";
import { AuthRef, type AuthState, PendingRepoRef, RepoRef, inScope } from "./context";
import { RequestErrorsLive } from "./errors";

const routeParam = Effect.fnUntraced(function* (name: string) {
  const route = yield* HttpRouter.RouteContext;
  return route.params[name];
});

/** Whether the principal holds `permission` in the organisation. */
const holdsOrgPermission = async (
  principal: Principal,
  organizationId: string,
  permission: GitPermission,
): Promise<boolean> => {
  if (principal.kind === "api-key") {
    return (
      principal.organizationId === organizationId &&
      hasPermission(principal.permissions, permission)
    );
  }
  // A token never reaches settings (`repoAccess` rule 2), and this gate is settings.
  if (principal.kind !== "user" || principal.via !== "session") return false;
  const granted = await orgPermissions(organizationId, principal.userId, { withElevation: true });
  return hasPermission(granted, permission);
};

/** `:owner/:repo`, and what `principal` may do there. Null when there is no such repository. */
const resolveRepository = async (principal: Principal, owner: string, name: string) => {
  const found = await getRepository(owner, name);
  if (!found) return null;
  return { found, decision: await repoAccess.detail(principal, toRepoForAccess(found)) };
};

/**
 * Groups a signed-in person may call before they have a username. `usernames`:
 * a platform admin's first username may be one they give themselves. `temporary`:
 * a newly signed-in person may claim a temporary org or temporary user right away.
 */
const BEFORE_USERNAME = new Set(["session", "usernames", "temporary"]);
/** Groups only a session reaches: a token cannot mint or revoke credentials, or read a person's GitHub. */
const SESSION_ONLY = new Set(["account", "t3", "githubAccount", "githubLink"]);
/**
 * The only groups a CI job token reaches: it reports statuses on its
 * repository's commits, an agent running in a job records its trace
 * (`handlers/traces.ts`) and reads and answers its instructions
 * (`handlers/instructions.ts`, which keeps sending and withdrawing one to
 * people), and a reviewer running in a job reports what it found
 * (`handlers/findings.ts`, which lets a job list and report and nothing
 * else). Everything else a job reads it reads over Git; it never merges,
 * comments or changes settings through the API.
 */
const JOB_GROUPS = new Set(["statuses", "traces", "instructions", "findings"]);
/**
 * And, for an app agent session's branch-bound token (`ref`) alone, what
 * its checkout's secret file filter calls. Whether it may read is the
 * person who started the session's `secretAccess`, asked on every call
 * (`auth/secret-access.ts`); nothing else is widened.
 */
const AGENT_SESSION_SECRETS = new Set(["access", "resolve", "smudge", "clean"]);

export const AuthenticationLive = Layer.succeed(Authentication)((httpEffect, { endpoint, group }) =>
  Effect.gen(function* () {
    const result = yield* inScope(async (inv) => {
      const result = await inv.authenticate(inv.request, inv.env);
      // On every answer from here on, refusals included: WorkOS has already
      // rotated the refresh token behind a refreshed session.
      inv.cookies.push(...result.setCookies);
      return result;
    });
    if (result.refused) return yield* unauthorized("That credential was not accepted");

    const principal = result.principal;
    // Now that it is known who is asking: their budget for this kind of request.
    const limited = yield* inScope((inv) => inv.admit(inv.request, principal));
    if (limited !== null) return HttpServerResponse.raw(limited);

    // The repository in the path and the caller's username are independent
    // reads, each a round trip or more to Postgres: the repository's is
    // started here, beside the username's, and `RepositoryAccess` takes it
    // up rather than starting it after this has finished. Nothing is
    // answered from it here; it is only begun once the caller is let in.
    const owner = yield* routeParam("owner");
    const repo = yield* routeParam("repo");
    const { authenticated, pending } = yield* inScope(async () => {
      const lookup =
        owner !== undefined && repo !== undefined
          ? resolveRepository(principal, owner, repo)
          : null;
      // Read by `RepositoryAccess`, or by nobody when this answer is a refusal.
      lookup?.catch(() => undefined);
      const username =
        principal.kind === "user"
          ? ((await getNamespaceForUser(principal.userId))?.slug ?? null)
          : null;
      return {
        authenticated: { ...result, username } satisfies AuthState,
        pending: lookup === null ? null : { owner: owner!, repo: repo!, lookup },
      };
    });
    if (
      principal.kind === "job" &&
      !JOB_GROUPS.has(group.identifier) &&
      !isAgentEndpoint(principal, group.identifier, endpoint.identifier) &&
      !(
        principal.ref &&
        group.identifier === "secrets" &&
        AGENT_SESSION_SECRETS.has(endpoint.identifier)
      )
    ) {
      return yield* forbidden("A CI job token reads over Git and reports commit statuses");
    }
    // An agent's token for one branch's markers: those endpoints and no others.
    if (!agentMayCall(principal, group.identifier, endpoint.identifier)) {
      return yield* forbidden(
        "An agent's token records a trace, answers instructions, reports findings and writes deployment steps on its branch",
      );
    }
    const isPerson = principal.kind === "user";
    if (Context.get(endpoint.annotations, RequiresUser) && !isPerson) {
      return yield* principal.kind === "anonymous"
        ? unauthorized()
        : forbidden("This needs a signed-in person");
    }
    // The site's operators, in person: asked of the `users` row, and never of a token.
    if (
      Context.get(endpoint.annotations, RequiresPlatformAdmin) &&
      !(yield* inScope((inv) => platformAdminInBrowser(inv.env, principal)))
    ) {
      return yield* forbidden("This is for the site's operators, from a signed-in browser");
    }
    if (SESSION_ONLY.has(group.identifier) && !(isPerson && principal.via === "session")) {
      return yield* principal.kind === "anonymous"
        ? unauthorized()
        : forbidden("Credentials are managed from a signed-in browser, not with a token");
    }
    // Signed in without a username: reads like a visitor, writes nothing.
    // Synthetic temporary-org migration users (`temp_git_*`) have no personal
    // username of their own and write only to their temporary organisation.
    if (
      isPerson &&
      authenticated.username === null &&
      !isTemporaryUserId(principal.userId) &&
      endpoint.method !== "GET" &&
      !BEFORE_USERNAME.has(group.identifier)
    ) {
      return yield* forbidden("Choose a username first", "username_required");
    }

    const orgPermission = Context.get(endpoint.annotations, RequiredOrgPermission);
    if (orgPermission !== undefined) {
      if (principal.kind === "anonymous") return yield* unauthorized();
      const organizationId = (yield* routeParam("orgId")) ?? "";
      const allowed = yield* inScope(() =>
        holdsOrgPermission(principal, organizationId, orgPermission),
      );
      if (!allowed) return yield* forbidden(`This needs ${orgPermission} in the organisation`);
    }

    return yield* httpEffect.pipe(
      Effect.provideService(Caller, toCaller(principal, authenticated.username)),
      Effect.provideService(AuthRef, authenticated),
      Effect.provideService(PendingRepoRef, pending),
    );
  }),
);

/**
 * Writes an archived repository still takes from anyone who can read it:
 * they change the caller's own things, not the repository.
 */
const ARCHIVE_SAFE = new Set(["repositories.star", "repositories.unstar", "repositories.fork"]);

export const RepositoryAccessLive = Layer.succeed(RepositoryAccess)(
  (httpEffect, { endpoint, group }) =>
    Effect.gen(function* () {
      const auth = yield* AuthRef;
      const owner = (yield* routeParam("owner")) ?? "";
      const name = (yield* routeParam("repo")) ?? "";
      const pending = yield* PendingRepoRef;
      const resolved = yield* inScope(() =>
        pending !== null && pending.owner === owner && pending.repo === name
          ? pending.lookup
          : resolveRepository(auth.principal, owner, name),
      );
      // Missing and unreadable are one answer, so a private repository does not leak.
      if (!resolved || resolved.decision.access === "none") {
        return yield* notFound("Repository not found");
      }
      const { found, decision } = resolved;
      const access = decision.access;

      const need = Context.get(endpoint.annotations, RequiredAccess) ?? "read";
      const whenArchived = Context.get(endpoint.annotations, AllowedWhenArchived);
      const judged = whenArchived ? decision.unarchived : access;
      // Archived is read-only for everybody. The cap on `access` already holds
      // back what needs more than `read`; this holds back the writes that need
      // only `read` (a comment, a new issue, a review).
      if (
        found.repository.archived &&
        endpoint.method !== "GET" &&
        !whenArchived &&
        !ARCHIVE_SAFE.has(`${group.identifier}.${endpoint.identifier}`)
      ) {
        if (auth.principal.kind === "anonymous") return yield* unauthorized();
        return yield* forbidden("This repository is archived and read-only", "repository_archived");
      }
      if (!accessAtLeast(judged, need)) {
        if (auth.principal.kind === "anonymous") return yield* unauthorized();
        return yield* found.repository.archived && accessAtLeast(decision.unarchived, need)
          ? forbidden("This repository is archived and read-only", "repository_archived")
          : forbidden(`This needs ${need} access to the repository`);
      }

      return yield* httpEffect.pipe(
        Effect.provideService(CurrentRepository, {
          id: found.repository.id,
          namespaceId: found.repository.namespaceId,
          owner: found.owner.slug,
          name: found.repository.name,
          visibility: found.repository.visibility,
          archived: found.repository.archived,
          defaultBranch: found.repository.defaultBranch,
          access,
        }),
        Effect.provideService(RepoRef, { found, access, unarchived: decision.unarchived }),
      );
    }),
);

/** Every middleware implementation, for the server to provide once. */
export const MiddlewareLive = Layer.mergeAll(
  AuthenticationLive,
  RepositoryAccessLive,
  RequestErrorsLive,
);
