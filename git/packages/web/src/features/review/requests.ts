/**
 * What a branch's page asks for, in one place, so its route's loader
 * (`warm.ts`) fills exactly the cache entries the page then reads.
 *
 * Everything but the diff needs only the address: the repository, the
 * branch's key, and the branch name the key starts from (a trace is filed
 * under the branch, `parseBranchKey(key).branch`, which is the page's
 * `headRef`).
 */
import { api } from "../../api/client";
import { pagesQuery, queries } from "../../api/queries";
import { cursorQuery } from "../../lib/cursor";
import type { RepoRef } from "../../lib/paths";
import { type DiffMode, diffFrom } from "./branch";
import { optional } from "./optional";

const branchParams = (repo: RepoRef, key: string) => ({ ...repo, branch: key });

export const branchPageQuery = (repo: RepoRef, key: string) =>
  queries.branches.get({ params: branchParams(repo, key) });

export const branchStateQuery = (repo: RepoRef, key: string) =>
  queries.versions.branchState({ params: branchParams(repo, key) });

export const versionListQuery = (repo: RepoRef, key: string) =>
  queries.versions.list({ params: branchParams(repo, key) });

/** The trace recorded on a branch, `headRef` being the branch's own name. */
export const tracesQuery = (repo: RepoRef, headRef: string) =>
  optional(queries.traces.list({ params: repo, query: { branch: headRef, limit: 100 } }));

/** The branch's `preview` entries alone, every version's: what the page's carousel shows. */
export const previewsQuery = (repo: RepoRef, headRef: string) =>
  optional(
    queries.traces.list({ params: repo, query: { branch: headRef, kind: "preview", limit: 100 } }),
  );

export const findingsQuery = (repo: RepoRef, key: string) =>
  optional(queries.findings.list({ params: branchParams(repo, key) }));

export const instructionsQuery = (repo: RepoRef, key: string) =>
  optional(queries.instructions.list({ params: branchParams(repo, key) }));

export const deployStepsQuery = (repo: RepoRef, key: string) =>
  optional(queries.deploySteps.list({ params: branchParams(repo, key) }));

export const reviewsQuery = (repo: RepoRef, key: string) =>
  queries.branches.listReviews({ params: branchParams(repo, key) });

export const threadsQuery = (repo: RepoRef, key: string) =>
  queries.branches.listThreads({ params: branchParams(repo, key) });

/** How many files a page of a version's diff carries. */
const DIFF_PAGE = 30;

/**
 * A version's diff, a page of files at a time: the key and the page fetch
 * `VersionDiff` gives `usePages`, and the loader gives `pagesQuery`.
 */
export const versionDiffPages = (
  repo: RepoRef,
  key: string,
  version: { readonly number: number; readonly tipOid: string },
  mode: DiffMode,
  whitespace: "show" | "ignore",
) => {
  const params = { ...branchParams(repo, key), version: String(version.number) };
  const from = diffFrom(mode);
  return [
    ["versions", "diff", params, from, whitespace, version.tipOid],
    async (cursor: string | undefined) => {
      const answer = await api.versions.diff({
        params,
        query: { ...cursorQuery(cursor), limit: DIFF_PAGE, whitespace, from },
      });
      return { ...answer, items: answer.files };
    },
  ] as const;
};

/** {@link versionDiffPages} as the infinite query it fills. */
export const versionDiffQuery = (...args: Parameters<typeof versionDiffPages>) =>
  pagesQuery(...versionDiffPages(...args));
