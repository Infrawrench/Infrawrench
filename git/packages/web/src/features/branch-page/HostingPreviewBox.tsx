/**
 * Branch Page hosting preview card: shows the live `*.ombudpreviews.com` URL,
 * protection status (public / repo members / password), Neon preview database
 * branch, AWS Lambda SnapStart alias, skew deployment ID, and the maintainer
 * opt-in "Approve branch preview" button for external contributors.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import type { HostingDeploymentView } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { Button } from "../../components/Button";
import { Icon } from "../../components/icons";
import { InlineError } from "../../components/states";
import { useRepoRef, useRepository } from "../../layout/RepoLayout";

function statusPill(status: HostingDeploymentView["status"]) {
  switch (status) {
    case "ready":
      return "bg-success/15 text-success border-success/30";
    case "awaiting_approval":
      return "bg-warning/15 text-warning border-warning/30";
    case "failed":
      return "bg-danger/15 text-danger border-danger/30";
    default:
      return "bg-surface-sunken text-on-surface-muted border-border";
  }
}

export function HostingPreviewBox({ headRef, headOid }: { headRef: string; headOid: string }) {
  const repo = useRepoRef();
  const repository = useRepository();

  const overview = useQuery({
    ...queries.hosting.overview({ params: repo }),
    enabled: Boolean(repository.hasHosting),
  });

  const approve = useMutation({
    mutationFn: (deploymentId: string) =>
      api.hosting.approveDeployment({ params: { ...repo, deploymentId } }),
    onSuccess: () => void invalidate("hosting"),
  });

  const redeploy = useMutation({
    mutationFn: () =>
      api.hosting.deploy({ params: repo, payload: { branch: headRef, commitSha: headOid } }),
    onSuccess: () => void invalidate("hosting"),
  });

  const project = overview.data?.project;
  if (!project || !project.enabled) return null;

  const branchPreview = overview.data?.branches.find((b) => b.branchName === headRef) ?? null;
  const latestDeploy = overview.data?.deployments.find((d) => d.branchName === headRef) ?? null;

  if (!branchPreview && !latestDeploy) return null;

  const protectionLabel =
    project.previewProtection === "auto"
      ? repository.visibility === "public"
        ? "Public preview"
        : "Private (repo members)"
      : project.previewProtection === "public"
        ? "Public preview"
        : project.previewProtection === "password"
          ? "Password protected"
          : "Repo members only";

  return (
    <section
      aria-label="Branch preview deployment"
      className="space-y-2.5 rounded border border-border bg-surface p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Icon name="globe" size={14} className="text-on-surface-muted" />
          <h3 className="text-xs font-medium text-on-surface">Branch preview</h3>
          {latestDeploy ? (
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusPill(
                latestDeploy.status,
              )}`}
            >
              {latestDeploy.status === "awaiting_approval"
                ? "Awaiting maintainer approval"
                : latestDeploy.status}
            </span>
          ) : null}
          <span className="rounded border border-border bg-surface-inset px-1.5 py-0.5 text-[11px] text-on-surface-muted">
            {protectionLabel}
          </span>
          {latestDeploy?.shortId ? (
            <span className="font-mono text-[11px] text-on-surface-muted">
              d-{latestDeploy.shortId}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {latestDeploy?.status === "awaiting_approval" && repository.viewer.canPush ? (
            <Button
              size="sm"
              variant="primary"
              busy={approve.isPending}
              onClick={() => approve.mutate(latestDeploy.id)}
            >
              Approve preview for {latestDeploy.commitSha.slice(0, 7)}
            </Button>
          ) : null}
          {latestDeploy?.status === "ready" ? (
            <a
              href={latestDeploy.previewUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-7 items-center gap-1 rounded border border-border px-2.5 text-xs font-medium text-on-surface hover:bg-surface-sunken"
            >
              Open preview
              <Icon name="link" size={12} />
            </a>
          ) : null}
          {repository.viewer.canPush && latestDeploy?.status !== "awaiting_approval" ? (
            <Button
              size="sm"
              variant="ghost"
              busy={redeploy.isPending}
              onClick={() => redeploy.mutate()}
            >
              <Icon name="refresh" size={12} />
              Redeploy
            </Button>
          ) : null}
        </div>
      </div>

      {latestDeploy?.status === "awaiting_approval" ? (
        <p className="text-xs text-on-surface-muted">
          This branch was pushed from outside the owning organization. A repository maintainer must
          explicitly opt in to deploy a preview for commit{" "}
          <code className="font-mono text-on-surface">{latestDeploy.commitSha.slice(0, 7)}</code>.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-on-surface-muted">
          <span className="font-mono text-on-surface">
            {latestDeploy?.previewUrl ?? branchPreview?.previewUrl}
          </span>
          {branchPreview?.neonBranchId ? <span>Neon DB branch active</span> : null}
          {branchPreview?.hyperdriveConfigId ? <span>Hyperdrive pooled</span> : null}
          {latestDeploy?.awsLambdaAlias ? (
            <span>Lambda SnapStart ({latestDeploy.awsLambdaAlias})</span>
          ) : null}
        </div>
      )}

      <InlineError error={approve.error ?? redeploy.error} />
    </section>
  );
}
