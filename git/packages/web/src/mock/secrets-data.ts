/**
 * The mock's secret store and its readers, per repository: what
 * `handlers/secrets.ts` answers and what every listing, blob and diff says
 * about a secret file (`git.ts` `secretInfoOf`, through `setSecretAccess`).
 * The committed files are `secrets-seed.ts`'s.
 *
 * A reader is an administrator of the repository (a member of its
 * organisation, or its owner, while it is not archived) or someone on its
 * list. `acme/billing-events` lists jonas, and lends its secret files to CI
 * on `main`.
 */
import type { UserRef } from "@infrawrench/git-contract";
import { conflict, mockError, notFound, unprocessable } from "./define";
import { accessTo, currentUser, repositories, users, type RepositoryRecord } from "./db";
import { entryAt, secretBlobOf, setSecretAccess, type GitFixture } from "./git";
import { SECRET_STORE } from "./secrets-seed";
import { daysAgo, newId, organizationAccess, person } from "./settings-data";

interface ReaderRecord {
  readonly user: UserRef;
  readonly addedBy: UserRef | null;
  readonly addedAt: string;
}

interface LendRecord {
  readonly id: string;
  readonly pattern: string;
  readonly addedBy: UserRef | null;
  readonly addedAt: string;
}

interface SecretState {
  readonly readers: ReaderRecord[];
  /** The branch patterns CI is lent the secret files on. None means off. */
  readonly lends: LendRecord[];
  /** Ids an administrator purged: never readable again. */
  readonly purged: Set<string>;
}

const states = new Map<string, SecretState>();

function stateOf(repo: RepositoryRecord): SecretState {
  let state = states.get(repo.id);
  if (!state) {
    const billing = repo.owner.slug === "acme" && repo.name === "billing-events";
    state = {
      readers: billing
        ? [{ user: person("jonas"), addedBy: person("mara"), addedAt: daysAgo(3) }]
        : [],
      lends: billing
        ? [{ id: "lend_main", pattern: "main", addedBy: person("mara"), addedAt: daysAgo(2) }]
        : [],
      purged: new Set(),
    };
    states.set(repo.id, state);
  }
  return state;
}

/** The repository's administrators, who always read its secret files. */
export function administratorsOf(repo: RepositoryRecord): UserRef[] {
  if (repo.owner.kind === "org") {
    return organizationAccess(repo)
      .filter((item) => item.access === "admin")
      .map((item) => item.user);
  }
  return users.filter((user) => user.username === repo.owner.slug);
}

export const isAdministrator = (repo: RepositoryRecord): boolean =>
  currentUser() !== null && accessTo(repo) === "admin" && !repo.archived;

export function canReadSecrets(repo: RepositoryRecord): boolean {
  const user = currentUser();
  if (user === null) return false;
  return isAdministrator(repo) || stateOf(repo).readers.some((item) => item.user.id === user.id);
}

/** The 403 a caller who is not a reader gets. */
export function requireSecretReader(repo: RepositoryRecord): void {
  if (!canReadSecrets(repo)) {
    throw mockError(403, "Only the repository's secret readers can read its secret files");
  }
}

export function requireAdministrator(repo: RepositoryRecord): void {
  if (!isAdministrator(repo)) throw mockError(403, "Only administrators can do that");
}

export const readersOf = (repo: RepositoryRecord): ReadonlyArray<ReaderRecord> =>
  stateOf(repo).readers;

export function addReader(repo: RepositoryRecord, username: string): void {
  const user = users.find((item) => item.username === username);
  if (!user) throw notFound(`There is nobody named ${username}`);
  const state = stateOf(repo);
  if (state.readers.some((item) => item.user.id === user.id)) return;
  state.readers.push({ user, addedBy: currentUser(), addedAt: new Date().toISOString() });
}

export function removeReader(repo: RepositoryRecord, username: string): void {
  const state = stateOf(repo);
  const at = state.readers.findIndex((item) => item.user.username === username);
  if (at < 0) throw notFound("No such secret reader");
  state.readers.splice(at, 1);
}

/** The most branch patterns a repository may lend its secret files to CI on. */
export const MAX_CI_LENDS = 50;

export const ciLendsOf = (repo: RepositoryRecord): ReadonlyArray<LendRecord> => stateOf(repo).lends;

/** Why `pattern` is not a branch pattern, in the server's words (server-core `git/secret-ci-lends.ts`). */
function lendPatternProblem(pattern: string): string | null {
  if (pattern.length === 0) return "A branch pattern cannot be empty.";
  if (pattern.length > 200) return "A branch pattern is at most 200 characters.";
  if (/[\s\u0000-\u001f\u007f]/.test(pattern)) {
    return "A branch pattern has no spaces or control characters.";
  }
  if (pattern.startsWith("refs/")) {
    return "Write the branch's name (`main`), not its ref (`refs/heads/main`).";
  }
  if (pattern.startsWith("/") || pattern.endsWith("/") || pattern.includes("//")) {
    return "A branch pattern has no empty path segments.";
  }
  return null;
}

export function addCiLend(repo: RepositoryRecord, raw: string): LendRecord {
  const pattern = raw.trim();
  const problem = lendPatternProblem(pattern);
  if (problem !== null) throw unprocessable(problem);
  const { lends } = stateOf(repo);
  if (lends.some((item) => item.pattern === pattern)) {
    throw conflict(`Secret files are already lent to CI on ${pattern}`);
  }
  if (lends.length >= MAX_CI_LENDS) {
    throw conflict("This repository lends secret files to CI on as many branch patterns as it may");
  }
  const lend = {
    id: newId("lend"),
    pattern,
    addedBy: currentUser(),
    addedAt: new Date().toISOString(),
  };
  lends.push(lend);
  return lend;
}

export function removeCiLend(repo: RepositoryRecord, id: string): void {
  const { lends } = stateOf(repo);
  const at = lends.findIndex((item) => item.id === id);
  if (at < 0) throw notFound("No such branch pattern");
  lends.splice(at, 1);
}

/** The text of the file at `path` of a commit, or null when there is none or it is binary. */
export function committedText(fx: GitFixture, commitOid: string, path: string): string | null {
  const entry = entryAt(fx, commitOid, path);
  if (entry === null || entry[0] === "040000" || entry[0] === "160000") return null;
  const blob = fx.blobs[entry[1]];
  return blob === undefined || blob.binary ? null : blob.text;
}

export interface Revealed {
  readonly mode: "file" | "structured" | null;
  /** The file as a reader's checkout has it; null when nothing of it can be read. */
  readonly content: string | null;
  readonly purged: boolean;
  readonly missing: boolean;
}

/** A secret file's plaintext as the store has it: what it does not have stays a token. */
export function reveal(repo: RepositoryRecord, path: string, text: string | null): Revealed {
  const blob = secretBlobOf(path, text);
  if (blob === null || text === null) {
    return { mode: null, content: null, purged: false, missing: false };
  }
  const { purged } = stateOf(repo);
  if (blob.mode === "file") {
    const id = blob.ids[0]!;
    const stored = purged.has(id) ? undefined : SECRET_STORE[id];
    return {
      mode: "file",
      content: stored ?? null,
      purged: purged.has(id),
      missing: !purged.has(id) && stored === undefined,
    };
  }
  let anyPurged = false;
  let anyMissing = false;
  const content = text.replace(/"iwsecret:1:([0-9a-f]{64})"/g, (token, id: string) => {
    if (purged.has(id)) {
      anyPurged = true;
      return token;
    }
    const stored = SECRET_STORE[id];
    if (stored === undefined) {
      anyMissing = true;
      return token;
    }
    return stored;
  });
  return { mode: "structured", content, purged: anyPurged, missing: anyMissing };
}

/** Forgets every id the file at `path` holding `text` names. How many that was. */
export function purge(repo: RepositoryRecord, path: string, text: string | null): number {
  const blob = secretBlobOf(path, text);
  if (blob === null) throw notFound("There is no secret file at that path");
  const { purged } = stateOf(repo);
  for (const id of blob.ids) purged.add(id);
  return new Set(blob.ids).size;
}

// What a listing, a blob or a diff says about a secret file, for whoever is asking.
setSecretAccess((repositoryId, ids) => {
  const repo = repositories.find((item) => item.id === repositoryId);
  if (repo === undefined) return { readable: false, purged: false };
  const { purged } = stateOf(repo);
  return {
    readable: canReadSecrets(repo),
    // A version is purged when nothing it names is left; one sharing a purged value is not.
    purged: ids.length > 0 && ids.every((id) => purged.has(id)),
  };
});
