/**
 * Starts a branch's page loading the moment its route matches, from the
 * route's loader (the code pages' `features/code/warm.ts` is the pattern).
 *
 * Without this the page asked in three steps: the page itself, which the
 * layout waits for before it renders anything under the title; then, once it
 * had mounted, the versions, the trace, the findings, the instructions and the
 * reviews; then, once the versions had landed, the picked version's diff.
 * Each step is at least one round trip, and the page itself (mergeability and
 * all) is the slowest answer, so the versions and the trace showed their
 * skeleton well after the title was up. Now everything that needs only the
 * address goes out together, and the diff follows the versions without
 * waiting for the page.
 *
 * Every request is the exact cache entry the page then reads (`requests.ts`).
 * An entry already in the cache is left alone (moving between versions
 * re-runs the loader), and a failure is left for the page to show.
 */
import { parseBranchKey } from "@infrawrench/git-contract";
import { queryClient } from "../../api/queries";
import type { BranchPageTab, RepoRef } from "../../lib/paths";
import { type DiffMode, pickVersion } from "./branch";
import {
  branchPageQuery,
  branchStateQuery,
  findingsQuery,
  instructionsQuery,
  previewsQuery,
  reviewsQuery,
  threadsQuery,
  tracesQuery,
  versionDiffQuery,
  versionListQuery,
} from "./requests";

/** Asks unless the cache has it: a failure is the page's to show when it asks again. */
const ensure = <A>(query: {
  readonly queryKey: readonly [string, string, unknown];
  readonly queryFn: () => Promise<A>;
  readonly retry?: (failures: number, error: Error) => boolean;
}): void => {
  queryClient.ensureQueryData<A, Error>(query).catch(() => undefined);
};

export function warmBranchPage(
  repo: RepoRef,
  key: string,
  search: { tab: BranchPageTab | undefined; v: number | undefined; diff: DiffMode | undefined },
): void {
  const parsed = parseBranchKey(key);
  if (parsed === null) return;
  // The frame every tab is in: the title and the line under it.
  ensure(branchPageQuery(repo, key));
  ensure(branchStateQuery(repo, key));
  if (search.tab !== undefined) return;

  // The review: what it reads under the title, none of which needs the page first.
  ensure(tracesQuery(repo, parsed.branch));
  ensure(previewsQuery(repo, parsed.branch));
  ensure(findingsQuery(repo, key));
  ensure(instructionsQuery(repo, key));
  ensure(reviewsQuery(repo, key));
  ensure(threadsQuery(repo, key));
  void (async () => {
    const list = await queryClient.ensureQueryData(versionListQuery(repo, key));
    const { selected, mode, nothingNew } = pickVersion(list, search.v, search.diff);
    if (selected === null || nothingNew) return;
    // Whitespace shown: what the diff opens with.
    await queryClient.prefetchInfiniteQuery(versionDiffQuery(repo, key, selected, mode, "show"));
  })().catch(() => undefined);
}
