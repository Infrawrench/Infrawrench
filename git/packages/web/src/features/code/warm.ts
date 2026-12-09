/**
 * Starts a repository's pages loading the moment their route matches, from
 * the routes' loaders, which are in the first download. Without this each
 * request waited for the one before it to land and for a component to mount:
 * the reader, then the page's code, then the repository, then the listing,
 * then the README and the renderer it needs. Now the repository and the
 * listing go out together while the page's code is still loading, and the
 * README, the header's commit and the per-entry commits follow the listing.
 * A folder's or a file's own address waits for the refs that split it, which
 * now go out beside the repository rather than after it.
 *
 * Every request is the exact cache entry the page then reads (`requests.ts`),
 * so nothing is asked twice, and a failure is left for the page to show: the
 * page asks again when it mounts and shows its own error.
 */
import { queries, queryClient } from "../../api/queries";
import type { RepoRef } from "../../lib/paths";
import { splitRefPath } from "../../lib/refs";
import {
  blobQuery,
  isMarkdownPath,
  latestCommitQuery,
  refsQuery,
  treeLastCommitsQuery,
  treeQuery,
} from "./requests";

/**
 * The repository every page under `/:owner/:repo` reads (`RepoLayout`). Only
 * when it is not in the cache at all: the loader runs again on every move
 * between the repository's pages, where the layout stays mounted and shows
 * what it has.
 */
export function warmRepository(repo: RepoRef): void {
  queryClient.ensureQueryData(queries.repositories.get({ params: repo })).catch(() => undefined);
}

/** The front page: the default branch's root listing, then what hangs off it. */
export function warmRepositoryHome(repo: RepoRef): void {
  void (async () => {
    const listing = await queryClient.fetchQuery(treeQuery(repo, null, ""));
    const commitOid = listing.ref.commitOid;
    if (listing.lastCommit === null || (listing.path === "" && listing.commitCount === null)) {
      void queryClient.prefetchQuery(latestCommitQuery(repo, commitOid, listing.path));
    }
    if (!listing.lastCommitsComplete) {
      void queryClient.prefetchQuery(treeLastCommitsQuery(repo, commitOid, listing.path));
    }
    if (listing.readmePath !== null) {
      void queryClient.prefetchQuery(blobQuery(repo, commitOid, listing.readmePath));
      // The renderer is its own chunk (`components/Markdown.tsx`): fetch it beside the text.
      if (isMarkdownPath(listing.readmePath)) void import("../../components/MarkdownBody");
    }
  })().catch(() => undefined);
}

/**
 * A folder's or a file's page, `/tree/<ref>/<path>` or `/blob/<ref>/<path>`:
 * the refs that split the address, then the listing or the file. The refs
 * go out beside the repository, which the split never needed. An address
 * with no ref is the default branch's, which only the repository names.
 */
export function warmCodePage(repo: RepoRef, kind: "tree" | "blob", splat: string): void {
  if (splat === "") return;
  void (async () => {
    const refs = await queryClient.fetchQuery(refsQuery(repo));
    const names = [...refs.branches, ...refs.tags].map((ref) => ref.name);
    const { ref, path } = splitRefPath(splat, names);
    if (ref === "") return;
    if (kind === "tree") {
      const listing = await queryClient.fetchQuery(treeQuery(repo, ref, path));
      const commitOid = listing.ref.commitOid;
      if (listing.lastCommit === null || (listing.path === "" && listing.commitCount === null)) {
        void queryClient.prefetchQuery(latestCommitQuery(repo, commitOid, listing.path));
      }
      if (!listing.lastCommitsComplete) {
        void queryClient.prefetchQuery(treeLastCommitsQuery(repo, commitOid, listing.path));
      }
    } else {
      void queryClient.prefetchQuery(blobQuery(repo, ref, path));
    }
  })().catch(() => undefined);
}
