/**
 * `secretAccess(principal, repo) -> "none" | "write" | "read"`: who may read
 * a repository's secret files, and who may only add and replace them. The
 * one place that is decided, next to `repoAccess`, which it starts from.
 *
 * - **`read`**: the repository's administrators and its listed secret
 *   readers (`git_secret_readers`), and only while `repoAccess` gives the
 *   credential at least `read`. So a private repository stays a 404 to
 *   anyone outside it, and a token with no repository scope reads nothing.
 *   Administration is the person's own level, not the credential's: a
 *   personal access token never reaches `admin` in `repoAccess`, and the
 *   CLI's filter authenticates with one.
 * - **`write`**: anyone else whose credential has `write` on the
 *   repository. They can add or replace a secret file's contents, cleaned
 *   on the server, and never read them back.
 * - **An API key** (`iwk_`) is `write` at most: it is an organisation's, not
 *   a person's, and v1 lists people.
 * - **A job token** gets nothing here, with one deliberate exception: the
 *   branch-bound token of an app agent session (`ref` claim, `runId`
 *   `agent:<session id>`, both under the token's signature) gets what the
 *   person who started that session gets, capped by the token's own
 *   `read`/`write`, decided again on every call, so removing a reader also
 *   cuts off their agents. CI is lent files by the dispatcher, never
 *   through this.
 */
import type { RepoAccess, RepoForAccess } from "./access";
import { hasAccess } from "./access";
import type { Principal } from "./principal";

export type SecretAccess = "none" | "write" | "read";

export interface SecretAccessFacts {
  /** `repoAccess` for the credential as presented. */
  readonly credential: RepoAccess;
  /** `repoAccess` for the person behind it, in their own right; `none` when there is no person. */
  readonly person: RepoAccess;
  /** Whether the person is on the repository's list of secret readers. */
  readonly listed: boolean;
}

/** The rules, as a pure function over what Postgres knows. */
export const decideSecretAccess = (
  principal: Principal,
  facts: SecretAccessFacts,
): SecretAccess => {
  if (!hasAccess(facts.credential, "read")) return "none";
  if (principal.kind === "user" && (facts.person === "admin" || facts.listed)) return "read";
  if (principal.kind !== "user" && principal.kind !== "api-key") return "none";
  return hasAccess(facts.credential, "write") ? "write" : "none";
};

export interface SecretAccessLoaders {
  readonly repoAccess: (principal: Principal, repo: RepoForAccess) => Promise<RepoAccess>;
  readonly isSecretReader: (repositoryId: string, userId: string) => Promise<boolean>;
  /** Who started the app agent session a branch-bound token was minted for. */
  readonly agentSessionStarter: (
    repositoryId: string,
    sessionId: string,
    ref: string,
  ) => Promise<string | null>;
}

const AGENT_RUN = /^agent:([A-Za-z0-9_-]{1,64})$/;

export const makeSecretAccess = (loaders: SecretAccessLoaders) =>
  async function secretAccess(principal: Principal, repo: RepoForAccess): Promise<SecretAccess> {
    if (principal.kind === "job" && principal.ref && principal.repositoryId === repo.id) {
      const session = AGENT_RUN.exec(principal.runId ?? "")?.[1];
      const starter = session
        ? await loaders.agentSessionStarter(repo.id, session, principal.ref)
        : null;
      if (starter === null) return "none";
      const person = await secretAccess(
        { kind: "user", userId: starter, via: "ssh-key", scopes: null, credentialId: null },
        repo,
      );
      if (person === "read") return "read";
      return person === "write" && principal.write ? "write" : "none";
    }
    const credential = await loaders.repoAccess(principal, repo);
    if (!hasAccess(credential, "read")) return "none";
    if (principal.kind !== "user")
      return decideSecretAccess(principal, { credential, person: "none", listed: false });
    // The person in their own right: what an SSH key of theirs would get, without break-glass.
    const person =
      principal.via === "token"
        ? await loaders.repoAccess(
            {
              kind: "user",
              userId: principal.userId,
              via: "ssh-key",
              scopes: null,
              credentialId: null,
            },
            repo,
          )
        : credential;
    const listed =
      person === "admin" ? false : await loaders.isSecretReader(repo.id, principal.userId);
    return decideSecretAccess(principal, { credential, person, listed });
  };
