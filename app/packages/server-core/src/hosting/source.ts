/**
 * A project's repository on git.infrawrench.com: the forge's rows for
 * `owner/name`, a branch's head and a file at a commit. Hosting builds only
 * from the forge (the plan: the app's own forge is the source of truth);
 * a project whose `repository` names no forge repository cannot deploy.
 */
import { and, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { gitNamespaces, gitRepositories } from "../db/git-schema.js";
import { gitBranchHead, gitReadFile } from "../ci/git-forge.js";

export interface HostingSource {
  gitRepositoryId: string;
  /** `namespace/name` as the forge spells it. */
  repoFullName: string;
  namespaceSlug: string;
  name: string;
  defaultBranch: string;
}

/** The forge repository `owner/name` names, or null. */
export async function hostingSource(repository: string | null): Promise<HostingSource | null> {
  if (!repository) return null;
  const slash = repository.indexOf("/");
  if (slash <= 0 || slash === repository.length - 1) return null;
  const owner = repository.slice(0, slash).toLowerCase();
  const name = repository.slice(slash + 1).toLowerCase();
  const [row] = await db
    .select({
      id: gitRepositories.id,
      name: gitRepositories.name,
      defaultBranch: gitRepositories.defaultBranch,
      slug: gitNamespaces.slug,
    })
    .from(gitRepositories)
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
    .where(and(eq(gitNamespaces.slugLower, owner), eq(gitRepositories.nameLower, name)))
    .limit(1);
  if (!row) return null;
  return {
    gitRepositoryId: row.id,
    repoFullName: `${row.slug}/${row.name}`,
    namespaceSlug: row.slug,
    name: row.name,
    defaultBranch: row.defaultBranch,
  };
}

/** The commit a branch points at; null when there is no such branch. */
export function branchHead(source: HostingSource, branch: string): Promise<string | null> {
  return gitBranchHead(source, branch);
}

/** A file's text at a commit; null when the commit has no such file. */
export function readSourceFile(
  source: HostingSource,
  path: string,
  sha: string,
): Promise<string | null> {
  return gitReadFile(source, path, sha);
}
