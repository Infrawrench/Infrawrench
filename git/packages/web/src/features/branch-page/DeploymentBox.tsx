import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  BranchDeployment,
  DeployReleaseStatus,
  HostingDeployStep,
  HostingDeployStepStatus,
} from "@infrawrench/git-contract";
import { queries } from "../../api/queries";
import { Button } from "../../components/Button";
import { Icon } from "../../components/icons";
import { useRepoRef } from "../../layout/RepoLayout";
import { relativeTime } from "../../lib/format";

/** Releases still moving are asked for again; settled ones are not. */
const MOVING: ReadonlySet<DeployReleaseStatus> = new Set(["building", "planned", "deploying"]);

const RELEASE_DOT: Record<DeployReleaseStatus, string> = {
  building: "bg-warning",
  planned: "bg-warning",
  deploying: "bg-warning",
  live: "bg-success",
  retained: "bg-on-surface-faint",
  pruned: "bg-on-surface-faint",
  failed: "bg-danger",
  cancelled: "bg-on-surface-faint",
};

const STEP_BAR: Record<HostingDeployStepStatus, string> = {
  pending: "bg-surface-sunken",
  running: "bg-warning",
  done: "bg-success",
  failed: "bg-danger",
  skipped: "bg-border-strong",
};

const STEP_STATUS: Record<HostingDeployStepStatus, string> = {
  pending: "waiting",
  running: "running",
  done: "done",
  failed: "failed",
  skipped: "skipped",
};

function StepStrip({ steps }: { steps: ReadonlyArray<HostingDeployStep> }) {
  if (steps.length === 0) return null;
  return (
    <ol aria-label="Steps" className="flex items-center gap-0.5">
      {steps.map((step) => {
        const text = `${step.label}: ${STEP_STATUS[step.status]}${
          step.message === null ? "" : ` (${step.message})`
        }`;
        return (
          <li key={step.step} title={text}>
            <span
              aria-hidden="true"
              className={`block h-1.5 w-5 rounded-full ${STEP_BAR[step.status]} ${
                step.status === "running" ? "animate-pulse" : ""
              }`}
            />
            <span className="sr-only">{text}</span>
          </li>
        );
      })}
    </ol>
  );
}

function DeploymentRow({
  deployment,
  expanded,
  onToggle,
}: {
  deployment: BranchDeployment;
  expanded: boolean;
  onToggle: () => void;
}) {
  const release = deployment.release;
  const lines = release?.planLines ?? null;
  return (
    <li className="border-t border-border first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs">
        <span
          aria-hidden="true"
          className={`size-2 shrink-0 rounded-full ${
            release === null ? "bg-on-surface-faint" : RELEASE_DOT[release.status]
          }`}
        />
        <span className="font-medium text-on-surface">{deployment.projectName}</span>
        <span className="text-on-surface-muted">
          {deployment.environmentKind === "production" ? "Production" : "Preview"}
        </span>
        <a
          href={deployment.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-w-0 items-center gap-1 font-mono text-on-surface-secondary hover:underline"
        >
          <span className="truncate">{deployment.url.replace(/^https:\/\//, "")}</span>
          <Icon name="externalLink" size={11} />
        </a>
        <span className="flex flex-1 flex-wrap items-center justify-end gap-3">
          {release === null ? (
            <span className="text-on-surface-muted">No release yet</span>
          ) : (
            <>
              <span className="text-on-surface-secondary">
                Release {release.number}
                <span className="text-on-surface-muted"> {release.statusLabel}</span>
              </span>
              <StepStrip steps={release.steps} />
              <time dateTime={release.createdAt} className="text-on-surface-muted">
                {relativeTime(release.createdAt)}
              </time>
            </>
          )}
          {lines !== null && lines.length > 0 ? (
            <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={onToggle}>
              {expanded ? "Hide" : "Show"}
            </Button>
          ) : null}
          {deployment.appUrl !== null ? (
            <a
              href={deployment.appUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-on-surface-secondary hover:underline"
            >
              Open in Infrawrench
              <Icon name="externalLink" size={11} />
            </a>
          ) : null}
        </span>
      </div>
      {release?.planSummary ? (
        <p className="px-3 pb-2 text-xs text-on-surface-muted">{release.planSummary}</p>
      ) : null}
      {expanded && lines !== null ? (
        <ul className="space-y-0.5 border-t border-border px-3 py-2 font-mono text-[11px] text-on-surface-secondary">
          {lines.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * Where a branch is deployed by Infrawrench Hosting: each environment's
 * address, its newest release with its steps, and the plan that release made.
 * Rendered only when the repository's organisation has a project for it.
 */
export function DeploymentBox({ branchKey }: { branchKey: string }) {
  const repo = useRepoRef();
  const hosting = useQuery({
    ...queries.hosting.branchDeployments({ params: { ...repo, branch: branchKey } }),
    refetchInterval: (query) =>
      query.state.data?.deployments.some(
        (deployment) => deployment.release !== null && MOVING.has(deployment.release.status),
      )
        ? 5_000
        : false,
  });
  const [open, setOpen] = useState<string | null>(null);
  const deployments = hosting.data?.deployments ?? [];
  if (deployments.length === 0) return null;

  return (
    <section aria-label="Deployment" className="rounded-md border border-border bg-surface-raised">
      <h2 className="flex items-center gap-2 rounded-t-md border-b border-border bg-surface-inset px-3 py-1.5 text-xs font-semibold text-on-surface-secondary">
        <Icon name="globe" size={13} />
        Deployment
      </h2>
      <ul>
        {deployments.map((deployment) => {
          const key = `${deployment.projectSlug}:${deployment.environmentName}`;
          return (
            <DeploymentRow
              key={key}
              deployment={deployment}
              expanded={open === key}
              onToggle={() => setOpen(open === key ? null : key)}
            />
          );
        })}
      </ul>
    </section>
  );
}
