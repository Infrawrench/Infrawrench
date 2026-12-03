/**
 * SSH keys that reach the organization's repositories: repository deploy keys
 * and the public keys of its members. Read for the quantum readiness
 * inventory, which needs each key's type and nothing else of it.
 *
 * GitHub has no organization-wide list of deploy keys, and one REST call per
 * repository is too many for an organization of any size. GraphQL answers a
 * hundred repositories a call with how many deploy keys each has
 * (`Repository.deployKeys.totalCount`), so the REST list
 * (`GET /repos/{owner}/{repo}/keys`, which carries the numeric id a delete
 * needs, `added_by` and `last_used`) is only read for repositories that have
 * one. Member keys come from GraphQL alone, a hundred members a call
 * (`User.publicKeys`): the same public list `GET /users/{username}/keys`
 * returns, without a call per member.
 *
 * Shapes from GitHub's published REST description and public GraphQL schema
 * (`docs.github.com/public/fpt/schema.docs.graphql`), read 2026-12-03. Neither
 * API has an endpoint for an organization's SSH certificate authorities.
 */

import {
  ListTruncatedError,
  type ApiResponse,
  type ResourceInstance,
} from "@infrawrench/plugin-base";
import { instance } from "./mappers.js";
import type { operations as RepoOps } from "./api-types.repo.gen.js";
import type { GitHubContext, Sparse } from "./api.js";
import { GitHubApiError, ghGraphql, ghPaged, isRateLimited, repoApi, statusOf } from "./api.js";

export type GhDeployKey = Sparse<ApiResponse<RepoOps["repos/list-deploy-keys"]>[number]>;

/** A member's public key as GraphQL returns it for someone else's account. */
export interface GhMemberKey {
  login: string;
  key?: string | undefined;
  fingerprint?: string | undefined;
}

/** 100 pages of 100: the most repositories or members one sync walks. */
const MAX_GRAPH_PAGES = 100;
/** Repositories whose deploy keys are read at once. */
const REPO_CONCURRENCY = 4;
/** GitHub's own ceiling on public keys per `publicKeys` page. */
const KEYS_PER_MEMBER = 100;

interface PageInfo {
  hasNextPage?: boolean;
  endCursor?: string | null;
}

interface Connection<T> {
  pageInfo?: PageInfo;
  nodes?: Array<T | null> | null;
}

/**
 * The SSH key type: the first word of an OpenSSH public key line
 * (`ssh-ed25519 AAAA… comment`). Only that word is ever kept.
 */
export function sshKeyType(key: string | null | undefined): string | undefined {
  return key?.trim().split(/\s+/)[0] || undefined;
}

/**
 * One page of a connection under `organization`. A token that may not read the
 * organization this way gets a 403 for the caller to read as "none", like a
 * refused REST list; a rate limit throws as itself. Field errors that still
 * left the page (a repository whose deploy keys the token may not see comes
 * back null) are not failures: those nodes are skipped.
 */
async function organizationPage<T>(
  ctx: GitHubContext,
  connection: string,
  selection: string,
  after: string | undefined,
  first = 100,
): Promise<Connection<T>> {
  const args = `first: ${first}${after ? `, after: ${JSON.stringify(after)}` : ""}`;
  const query = `query { organization(login: ${JSON.stringify(ctx.owner.slug)}) { ${connection}(${args}) { pageInfo { hasNextPage endCursor } nodes { ${selection} } } } }`;
  const answer = await ghGraphql<{ organization?: Record<string, Connection<T> | null> | null }>(
    ctx,
    query,
  );
  const page = answer.data?.organization?.[connection];
  if (page) return page;
  const errors = answer.errors ?? [];
  const detail = errors.map((e) => e.message).join("; ") || "no data";
  if (errors.some((e) => e.type === "RATE_LIMITED" || /rate limit/i.test(e.message ?? ""))) {
    throw new GitHubApiError(429, `GitHub API error 429 for /graphql: ${detail}`);
  }
  throw new GitHubApiError(403, `GitHub API error 403 for /graphql: ${detail}`);
}

async function organizationNodes<T>(
  ctx: GitHubContext,
  connection: string,
  selection: string,
): Promise<T[]> {
  const out: T[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_GRAPH_PAGES; page++) {
    const res = await organizationPage<T>(ctx, connection, selection, after);
    for (const node of res.nodes ?? []) if (node) out.push(node);
    if (!res.pageInfo?.hasNextPage || !res.pageInfo.endCursor) return out;
    after = res.pageInfo.endCursor;
  }
  // A sync prunes what a list stops returning, so a cut-off walk must not pass as whole.
  throw new ListTruncatedError({
    vendor: "GitHub",
    path: `/graphql organization.${connection}`,
    items: out.length,
    maxPages: MAX_GRAPH_PAGES,
  });
}

/** One repository's key count: answers whether the token can read deploy keys at all. */
export async function probeDeployKeys(ctx: GitHubContext): Promise<object> {
  const page = await organizationPage<RepoKeyCount>(
    ctx,
    "repositories",
    "nameWithOwner deployKeys(first: 1) { totalCount }",
    undefined,
    1,
  );
  const nodes = page.nodes ?? [];
  // Every repository came back null: the token may not read deploy keys on any of them.
  if (nodes.length > 0 && nodes.every((n) => n === null)) {
    throw new GitHubApiError(
      403,
      "GitHub API error 403 for /graphql: the token cannot read deploy keys on the organization's repositories",
    );
  }
  return page;
}

/** One member's key list: answers whether the token can read members' public keys. */
export function probeMemberKeys(ctx: GitHubContext): Promise<object> {
  return organizationPage<MemberKeys>(
    ctx,
    "membersWithRole",
    "login publicKeys(first: 1) { nodes { fingerprint } }",
    undefined,
    1,
  );
}

interface RepoKeyCount {
  nameWithOwner?: string;
  deployKeys?: { totalCount?: number } | null;
}

/** Every deploy key of the organization's repositories, with the repository it is on. */
export async function fetchDeployKeys(
  ctx: GitHubContext,
): Promise<Array<{ repository: string; key: GhDeployKey }>> {
  const repos = (
    await organizationNodes<RepoKeyCount>(
      ctx,
      "repositories",
      "nameWithOwner deployKeys(first: 1) { totalCount }",
    )
  )
    .filter((r) => r.nameWithOwner && (r.deployKeys?.totalCount ?? 0) > 0)
    .map((r) => r.nameWithOwner!);

  const out: Array<{ repository: string; key: GhDeployKey }> = [];
  for (let i = 0; i < repos.length; i += REPO_CONCURRENCY) {
    const batch = repos.slice(i, i + REPO_CONCURRENCY);
    const lists = await Promise.all(
      batch.map(async (repository) => {
        try {
          return await ghPaged(
            (query) => repoApi(ctx, repository).get("/keys", { query }),
            (rows) => rows,
            { path: `/repos/${repository}/keys`, key: null },
          );
        } catch (err) {
          // The repository went away or the token lost it between the two reads.
          const status = statusOf(err);
          if (!isRateLimited(err) && (status === 403 || status === 404)) return [];
          throw err;
        }
      }),
    );
    lists.forEach((keys, n) => {
      for (const key of keys) out.push({ repository: batch[n]!, key });
    });
  }
  return out;
}

interface MemberKeys {
  login?: string;
  publicKeys?: Connection<{ key?: string; fingerprint?: string }> | null;
}

/**
 * The public SSH keys of every member of the organization. A member's keys
 * past the first hundred are not read; GitHub's page size is the cap.
 */
export async function fetchMemberKeys(ctx: GitHubContext): Promise<GhMemberKey[]> {
  const members = await organizationNodes<MemberKeys>(
    ctx,
    "membersWithRole",
    `login publicKeys(first: ${KEYS_PER_MEMBER}) { nodes { key fingerprint } }`,
  );
  const out: GhMemberKey[] = [];
  for (const m of members) {
    if (!m.login) continue;
    for (const k of m.publicKeys?.nodes ?? []) {
      if (k) out.push({ login: m.login, key: k.key, fingerprint: k.fingerprint });
    }
  }
  return out;
}

/** Deploy keys are addressed `<owner>/<repo>/<key id>`: the delete needs both. */
export function deployKeyExternalId(repository: string, keyId: number | string): string {
  return `${repository}/${keyId}`;
}

export function splitDeployKeyId(id: string): { repository: string; keyId: string } {
  const at = id.lastIndexOf("/");
  if (at <= 0 || at === id.length - 1 || !id.slice(0, at).includes("/")) {
    throw new Error(`GitHub plugin: "${id}" is not a deploy key id (owner/repo/key id).`);
  }
  return { repository: id.slice(0, at), keyId: id.slice(at + 1) };
}

export function mapDeployKey(
  accountId: string,
  repository: string,
  k: GhDeployKey,
): ResourceInstance {
  const title = k.title || `Key ${k.id ?? ""}`.trim();
  return instance(
    accountId,
    "deploy-key",
    deployKeyExternalId(repository, k.id ?? ""),
    `${title} (${repository})`,
    {
      title,
      repository,
      // GitHub returns no key type: it is the first word of the public key.
      // Only that word is kept, never the key.
      keyType: sshKeyType(k.key),
      writeAccess: k.read_only === undefined ? undefined : !k.read_only,
      verified: k.verified,
      enabled: k.enabled,
      addedBy: k.added_by,
      lastUsed: k.last_used,
      createdAt: k.created_at,
    },
    { keyId: k.id === undefined ? "" : String(k.id) },
  );
}

export function mapMemberKey(accountId: string, k: GhMemberKey): ResourceInstance {
  const fingerprint = k.fingerprint ?? "";
  const keyType = sshKeyType(k.key);
  return instance(
    accountId,
    "member-ssh-key",
    `${k.login}/${fingerprint}`,
    `${k.login} (${keyType ?? "SSH key"} ${fingerprint.slice(0, 16)})`.replace(/\s+\)/, ")"),
    { login: k.login, keyType, fingerprint },
    { fingerprint },
  );
}
