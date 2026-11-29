/**
 * `repoAccess`, bound to Postgres: the function every transport calls. The
 * rules are `./access.ts`; this file only says where the two facts they read
 * come from.
 *
 * Call it inside `withDb` (`db/client.ts`).
 */
import { collaboratorRole } from "../db/collaborators";
import { orgPermissions } from "../db/organizations";
import { agentSessionStarter, isSecretReader } from "../db/secret-readers";
import { makeRepoAccess } from "./access";
import { makeSecretAccess } from "./secret-access";

/**
 * `repoAccess(principal, repo) -> "none" | "read" | "triage" | "write" | "admin"`.
 *
 * `repoAccess.detail(principal, repo)` also answers `unarchived`, the level
 * before an archived repository's read-only cap, for the endpoints annotated
 * `AllowedWhenArchived`.
 */
export const repoAccess = makeRepoAccess({ orgPermissions, collaboratorRole });

/**
 * `secretAccess(principal, repo) -> "none" | "write" | "read"`: whether the
 * principal may read a repository's secret files, only add and replace
 * them, or neither. The rules are `./secret-access.ts`.
 */
export const secretAccess = makeSecretAccess({ repoAccess, isSecretReader, agentSessionStarter });

export { type SecretAccess } from "./secret-access";
export { type RepoAccess, type RepoAccessDecision, type RepoForAccess, hasAccess } from "./access";
