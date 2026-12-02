/**
 * What GitHub says about an organisation applying to Infrawrench for Open
 * Source: who the installation belongs to, and its most-starred public
 * repositories with the facts client-core's check reads.
 *
 * Every call is made as the GitHub App installation, which gives the search
 * and REST APIs their installation rate limits; nothing here needs a person's
 * token. The repositories are public, so what is read is what anyone could
 * see on github.com.
 */
import { OPEN_SOURCE_PROGRAM, type OpenSourceRepositoryFacts } from "@infrawrench/client-core";

import { githubAppFetch, githubInstallationFetch } from "../github/app.js";

/** GitHub could not be asked or did not answer usefully; nothing should change on it. */
export class GithubUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubUnavailableError";
  }
}

export interface InstallationAccount {
  /** GitHub's numeric account id: stable across renames. */
  id: number;
  login: string;
  /** `Organization` or `User`. */
  type: string;
  suspended: boolean;
}

/**
 * The account an installation is on, read as the app. Null when GitHub says
 * the installation does not exist (uninstalled); throws
 * {@link GithubUnavailableError} for anything else that is not an answer.
 */
export async function installationAccount(
  installationId: number,
): Promise<InstallationAccount | null> {
  let res: Response;
  try {
    res = await githubAppFetch(`/app/installations/${installationId}`);
  } catch (err) {
    throw new GithubUnavailableError(`GitHub could not be reached: ${describe(err)}`);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new GithubUnavailableError(`GitHub answered ${res.status}`);
  const body = (await res.json().catch(() => null)) as {
    account?: { id?: unknown; login?: unknown; type?: unknown } | null;
    suspended_at?: unknown;
  } | null;
  const account = body?.account;
  if (
    !account ||
    typeof account.id !== "number" ||
    typeof account.login !== "string" ||
    typeof account.type !== "string"
  ) {
    throw new GithubUnavailableError("GitHub's answer named no account");
  }
  return {
    id: account.id,
    login: account.login,
    type: account.type,
    suspended: typeof body?.suspended_at === "string",
  };
}

interface SearchItem {
  full_name?: unknown;
  private?: unknown;
  fork?: unknown;
  archived?: unknown;
  stargazers_count?: unknown;
  pushed_at?: unknown;
  license?: { spdx_id?: unknown } | null;
}

/** One search result as the check's facts, or null when it is not shaped like one. Pure. */
export function repositoryFactsOf(
  item: SearchItem,
): Omit<OpenSourceRepositoryFacts, "contributors"> | null {
  if (typeof item.full_name !== "string" || typeof item.stargazers_count !== "number") return null;
  const spdx = item.license?.spdx_id;
  return {
    fullName: item.full_name,
    private: item.private === true,
    fork: item.fork === true,
    archived: item.archived === true,
    stars: item.stargazers_count,
    license: typeof spdx === "string" ? spdx : null,
    pushedAt: typeof item.pushed_at === "string" ? item.pushed_at : null,
  };
}

/**
 * How many contributors a `per_page=1` listing implies, from its `Link`
 * header's last page, or the length of a body with no `Link` (one page).
 * Pure.
 */
export function contributorCountOf(link: string | null, firstPageLength: number): number {
  if (link) {
    const last = /<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link);
    if (last) return Number(last[1]);
  }
  return firstPageLength;
}

/**
 * The organisation's most-starred public repositories that are not forks or
 * archived (GitHub's search, `org:<login>`), with contributors counted for the
 * ones that already clear the star bar. At most
 * `OPEN_SOURCE_PROGRAM.candidateRepositories`.
 */
export async function organizationRepositories(
  installationId: number,
  login: string,
): Promise<OpenSourceRepositoryFacts[]> {
  const q = `org:${login} is:public fork:false archived:false`;
  const path =
    `/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc` +
    `&per_page=${OPEN_SOURCE_PROGRAM.candidateRepositories}`;
  let res: Response;
  try {
    res = await githubInstallationFetch(installationId, path);
  } catch (err) {
    throw new GithubUnavailableError(`GitHub could not be reached: ${describe(err)}`);
  }
  if (!res.ok)
    throw new GithubUnavailableError(`GitHub's repository search answered ${res.status}`);
  const body = (await res.json().catch(() => null)) as { items?: unknown } | null;
  if (!body || !Array.isArray(body.items)) {
    throw new GithubUnavailableError("GitHub's repository search answered without results");
  }
  const out: OpenSourceRepositoryFacts[] = [];
  for (const item of body.items as SearchItem[]) {
    const facts = repositoryFactsOf(item);
    if (!facts) continue;
    // Counting costs a call per repository: only for the ones it can matter to.
    const counted: ContributorCount =
      facts.stars >= OPEN_SOURCE_PROGRAM.minStars
        ? await countContributors(installationId, facts.fullName)
        : { contributors: null, contributorListTooLarge: false };
    out.push({ ...facts, ...counted });
  }
  return out;
}

/** What the contributor listing said about one repository. */
export type ContributorCount = Pick<
  OpenSourceRepositoryFacts,
  "contributors" | "contributorListTooLarge"
>;

/**
 * GitHub's refusal to list the contributors of a repository whose history is
 * too large (`torvalds/linux`, for one), as the body of its 403.
 */
const TOO_LARGE = /too large to list contributors/i;

/**
 * One `/contributors?per_page=1&anon=1` answer as a count. Throws
 * {@link GithubUnavailableError} for anything that says nothing about the
 * repository (a rate limit, any other 403, a 429, a 5xx), so a check is
 * retried rather than decided on it; a repository that has gone since the
 * search (404, 451, any other 4xx) is not counted.
 */
export async function contributorCountFrom(res: Response): Promise<ContributorCount> {
  // 204: an empty repository.
  if (res.status === 204) return { contributors: 0, contributorListTooLarge: false };
  if (res.ok) {
    const page = (await res.json().catch(() => null)) as unknown;
    return {
      contributors: contributorCountOf(
        res.headers.get("link"),
        Array.isArray(page) ? page.length : 0,
      ),
      contributorListTooLarge: false,
    };
  }
  if (res.status === 403) {
    const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
    const message = typeof body?.message === "string" ? body.message : "";
    if (TOO_LARGE.test(message) && res.headers.get("x-ratelimit-remaining") !== "0") {
      return { contributors: null, contributorListTooLarge: true };
    }
    throw new GithubUnavailableError("GitHub's contributor listing answered 403");
  }
  if (res.status === 429 || res.status >= 500) {
    throw new GithubUnavailableError(`GitHub's contributor listing answered ${res.status}`);
  }
  return { contributors: null, contributorListTooLarge: false };
}

async function countContributors(
  installationId: number,
  fullName: string,
): Promise<ContributorCount> {
  let res: Response;
  try {
    res = await githubInstallationFetch(
      installationId,
      `/repos/${fullName}/contributors?per_page=1&anon=1`,
    );
  } catch (err) {
    throw new GithubUnavailableError(`GitHub could not be reached: ${describe(err)}`);
  }
  return contributorCountFrom(res);
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
