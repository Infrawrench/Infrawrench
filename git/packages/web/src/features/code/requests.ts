/**
 * What the code pages ask for, in one place, so a link that prefetches on
 * hover fills exactly the cache entry the page then reads, and a click shows
 * the folder or the file at once.
 *
 * Neither the listing nor the file walks history: their header's commit (and
 * the root's commit count) is `latestCommit`, asked once the page shows, and
 * the listing's per-entry commits are `treeLastCommits`.
 */
import { queries, queryClient } from "../../api/queries";
import type { RepoRef } from "../../lib/paths";

/** The branch and tag names a code page's address is split by (`WithRefAndPath`). */
export const refsQuery = (repo: RepoRef) =>
  queries.contents.listRefs({ params: repo, query: { limit: 100 } });

/**
 * A folder at `ref`; at `null`, the default branch, which needs no repository read first.
 * `lastCommits: "cached"` fills every entry's commit, the header commit and root count
 * immediately when indexed/cached without ever walking unindexed history.
 */
export const treeQuery = (repo: RepoRef, ref: string | null, path: string) =>
  queries.contents.tree({
    params: repo,
    query: ref === null ? { path, lastCommits: "cached" } : { ref, path, lastCommits: "cached" },
  });

export const blobQuery = (repo: RepoRef, ref: string, path: string) =>
  queries.contents.blob({ params: repo, query: { ref, path, lastCommit: "cached" } });

/** The per-entry commits the listing left out. Asked by commit id: the answer never changes. */
export const treeLastCommitsQuery = (repo: RepoRef, commitOid: string, path: string) => ({
  ...queries.contents.treeLastCommits({ params: repo, query: { ref: commitOid, path } }),
  staleTime: Infinity,
});

export const isMarkdownPath = (path: string): boolean => /\.(md|markdown|mdx)$/i.test(path);

/** A path's newest commit, and the commit count at the root. Ask it by commit id: the answer never changes. */
export const latestCommitQuery = (repo: RepoRef, commitOid: string, path: string) => ({
  ...queries.contents.latestCommit({ params: repo, query: { ref: commitOid, path } }),
  staleTime: Infinity,
});

/**
 * Starts loading a folder or a file the pointer rests on (or the keyboard
 * reaches), so it is usually there by the click. Already cached and fresh:
 * nothing is sent.
 */
export function prefetchEntry(
  repo: RepoRef,
  ref: string,
  entry: { readonly type: "tree" | "blob" | "symlink" | "submodule"; readonly path: string },
): void {
  if (entry.type === "tree") {
    void queryClient
      .fetchQuery(treeQuery(repo, ref, entry.path))
      .then((listing) => {
        const commitOid = listing.ref.commitOid;
        if (listing.lastCommit === null || (listing.path === "" && listing.commitCount === null)) {
          void queryClient.prefetchQuery(latestCommitQuery(repo, commitOid, listing.path));
        }
        if (!listing.lastCommitsComplete) {
          void queryClient.prefetchQuery(treeLastCommitsQuery(repo, commitOid, listing.path));
        }
      })
      .catch(() => undefined);
  } else if (entry.type === "blob" || entry.type === "symlink") {
    void queryClient.prefetchQuery(blobQuery(repo, ref, entry.path));
  }
}
