/**
 * The branch pages that close an issue (`Closes #12` in their description),
 * above its description: each with its state, its branch and where it goes,
 * and its checks while it is open.
 */
import type { BranchPageSummary } from "@infrawrench/git-contract";
import { AppLink } from "../../components/AppLink";
import { CommitChecks } from "../../components/CommitChecks";
import { Icon } from "../../components/icons";
import { Panel, PanelHeader } from "../../components/Panel";
import { RelativeTime } from "../../components/people";
import { ThreadStateIcon, pageKind } from "../../components/StatusIcons";
import { useRepoRef } from "../../layout/RepoLayout";
import { paths } from "../../lib/paths";

/** The head as a key writes it: `owner/name:branch` for a fork's, the branch alone otherwise. */
const headOf = (page: BranchPageSummary): string =>
  page.crossRepository && page.headRepository !== null
    ? `${page.headRepository.owner}/${page.headRepository.name}:${page.headRef}`
    : page.headRef;

/** The one open page, when exactly one is: what "View branch" goes to. */
export const openLinkedBranch = (
  branches: ReadonlyArray<BranchPageSummary>,
): BranchPageSummary | null => {
  const open = branches.filter((page) => page.state === "open");
  return open.length === 1 ? open[0]! : null;
};

function When({ page }: { page: BranchPageSummary }) {
  if (page.state === "merged" && page.mergedAt !== null) {
    return (
      <>
        merged <RelativeTime iso={page.mergedAt} />
      </>
    );
  }
  if (page.state === "closed" && page.closedAt !== null) {
    return (
      <>
        closed <RelativeTime iso={page.closedAt} />
      </>
    );
  }
  return (
    <>
      {page.draft ? "draft, " : ""}updated <RelativeTime iso={page.updatedAt} />
    </>
  );
}

export function LinkedBranches({ branches }: { branches: ReadonlyArray<BranchPageSummary> }) {
  const repo = useRepoRef();
  if (branches.length === 0) return null;
  return (
    <Panel role="region" aria-label="Branches that close this issue">
      <PanelHeader>
        <Icon name="gitBranch" size={13} />
        <span className="font-medium text-on-surface-secondary">
          {branches.length === 1 ? "Branch" : `${branches.length} branches`}
        </span>
      </PanelHeader>
      <ul className="divide-y divide-border">
        {branches.map((page) => (
          <li key={page.key} className="flex items-center gap-3 px-3 py-2.5">
            <ThreadStateIcon kind={pageKind(page.state, page.draft)} size={16} />
            <div className="min-w-0 flex-1">
              <AppLink
                href={paths.branchPage(repo, page.key)}
                className="block truncate text-sm font-medium text-on-surface hover:underline"
              >
                {page.title}
              </AppLink>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-on-surface-muted">
                <span className="min-w-0 truncate font-mono text-[11px] text-on-surface-secondary">
                  {headOf(page)}
                </span>
                <Icon name="arrowRight" size={11} className="shrink-0 text-on-surface-faint" />
                <span className="sr-only">into</span>
                <span className="shrink-0 font-mono text-[11px]">{page.baseRef}</span>
                <span aria-hidden="true" className="text-on-surface-faint">
                  ·
                </span>
                <span className="shrink-0 whitespace-nowrap">
                  <When page={page} />
                </span>
              </div>
            </div>
            {page.state === "open" ? (
              <CommitChecks repo={repo} oid={page.headOid} state={page.status} />
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
