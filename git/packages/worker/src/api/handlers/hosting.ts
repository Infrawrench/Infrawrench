/**
 * Infrawrench Hosting on a branch page: where the branch is deployed, read
 * from the app's tables (`db/hosting.ts`), never by calling the app.
 *
 * Which projects count is the repository's owner's business alone: only the
 * organisation that owns the repository's namespace (`owner.organizationId`,
 * not the organisation a person's own namespace is connected to, since a
 * connection brings nothing of the organisation's with it) is asked for
 * projects naming it. Another organisation's project that names the same
 * repository is never read, so it reveals nothing. A private repository has
 * already answered 404 to a caller who cannot read it (`RepositoryAccess`).
 */
import { HttpApiBuilder } from "effect/http-api";
import {
  type BranchDeployment,
  type BranchDeployments,
  GitApi,
  accessAtLeast,
  parseBranchKey,
} from "@infrawrench/git-contract";
import {
  hostingDeployStepLabel,
  hostingPlanLines,
  hostingReleaseStatusLabel,
  summarizeHostingPlan,
} from "@infrawrench/client-core";
import { type BranchHostingRows, branchHosting } from "../../db/hosting";
import { appOrigin } from "../../env";
import { type RepoCx, repoOp } from "../context";

const iso = (at: Date): string => at.toISOString();

/**
 * The answer, from rows already limited to the owning organisation. Pure, so
 * what a caller is shown is tested without a database.
 *
 * `planLines` take `write`: a plan names services, routes, variables and
 * resources, and `read` on a public repository is everyone (the same line
 * Terraform output draws). `appUrl` is the project in the app, given only to
 * a member of the organisation.
 */
export function branchDeploymentsView(
  rows: BranchHostingRows,
  options: {
    readonly showPlan: boolean;
    readonly appUrl: ((projectId: string) => string) | null;
  },
): BranchDeployments {
  const projectsById = new Map(rows.projects.map((p) => [p.id, p]));
  const releaseOf = new Map(rows.releases.map((r) => [r.environmentId, r]));
  const deployments: BranchDeployment[] = [];
  for (const environment of rows.environments) {
    const project = projectsById.get(environment.projectId);
    if (!project) continue;
    const release = releaseOf.get(environment.id) ?? null;
    deployments.push({
      projectName: project.name,
      projectSlug: project.slug,
      environmentName: environment.name,
      environmentKind: environment.kind,
      url: `https://${environment.hostname}`,
      productionBranch: project.productionBranch,
      appUrl: options.appUrl ? options.appUrl(project.id) : null,
      release:
        release === null
          ? null
          : {
              number: release.number,
              status: release.status,
              statusLabel: hostingReleaseStatusLabel(release.status),
              commitSha: release.commitSha,
              commitMessage: release.commitMessage,
              createdAt: iso(release.createdAt),
              liveAt: release.liveAt ? iso(release.liveAt) : null,
              steps: release.steps.map((s) => ({
                step: s.step,
                label: hostingDeployStepLabel(s.step),
                status: s.status,
                message: s.message,
              })),
              planSummary: release.plan ? summarizeHostingPlan(release.plan) : null,
              planLines: release.plan && options.showPlan ? hostingPlanLines(release.plan) : null,
            },
    });
  }
  // Production first, then by project.
  deployments.sort(
    (a, b) =>
      Number(a.environmentKind !== "production") - Number(b.environmentKind !== "production") ||
      a.projectName.localeCompare(b.projectName),
  );
  return { deployments };
}

/** The organisation that owns the repository, or null for a person's own namespace. */
const owningOrganization = (cx: RepoCx): string | null => cx.repo.owner.organizationId;

/** A member of the owning organisation gets the project's link into the app. */
const appUrlFor = async (
  cx: RepoCx,
  organizationId: string,
): Promise<((projectId: string) => string) | null> => {
  if (cx.principal.kind !== "user") return null;
  const member = (await cx.viewer()).organizations.some(({ id }) => id === organizationId);
  if (!member) return null;
  const origin = appOrigin(cx.env);
  return (projectId) =>
    `${origin}/org/${encodeURIComponent(organizationId)}/hosting/${encodeURIComponent(projectId)}`;
};

export const HostingHandlers = HttpApiBuilder.group(GitApi, "hosting", (handlers) =>
  handlers.handle(
    "branchDeployments",
    repoOp(async (cx, { params }) => {
      const organizationId = owningOrganization(cx);
      const key = parseBranchKey(params.branch);
      // A fork's branch and an earlier page of a reused name deploy nothing here.
      if (organizationId === null || key === null || key.fork !== null || key.ordinal !== null) {
        return { deployments: [] };
      }
      const rows = await branchHosting({
        organizationId,
        repository: `${cx.repo.owner.slug}/${cx.repo.repository.name}`,
        branch: key.branch,
      });
      if (rows.environments.length === 0) return { deployments: [] };
      return branchDeploymentsView(rows, {
        showPlan: accessAtLeast(cx.access, "write"),
        appUrl: await appUrlFor(cx, organizationId),
      });
    }),
  ),
);
