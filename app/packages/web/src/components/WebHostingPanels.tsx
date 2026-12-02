import { useMemo } from "react";
import { HostingPanel } from "@infrawrench/ui/hosting/HostingPanel";
import { ProjectPanel } from "@infrawrench/ui/hosting/ProjectPanel";
import type { HostingResourceRef } from "@infrawrench/ui/hosting/context";
import { usePermissions } from "@/auth/permissions-context";
import { createWebHostingClient } from "@/lib/hosting-client";

function openUrl(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Web host for the Hosting projects list, rendered as the "hosting" workspace tab. */
export function WebHostingPanel({
  orgId,
  onOpenProject,
}: {
  orgId: string;
  onOpenProject: (projectId: string) => void;
}) {
  const { has } = usePermissions();
  const client = useMemo(() => createWebHostingClient(orgId), [orgId]);
  return (
    <HostingPanel
      key={orgId}
      client={client}
      canWrite={has("hosting:write")}
      onOpenProject={(projectId) => onOpenProject(projectId)}
      onOpenUrl={openUrl}
    />
  );
}

/** Web host for one Hosting project, rendered as a "project" workspace tab. */
export function WebProjectPanel({
  orgId,
  projectId,
  environmentId,
  onEnvironmentChange,
  onOpenResource,
  onProjectDeleted,
}: {
  orgId: string;
  projectId: string;
  environmentId: string | undefined;
  onEnvironmentChange: (environmentId: string | undefined) => void;
  onOpenResource: (ref: HostingResourceRef) => void;
  onProjectDeleted: () => void;
}) {
  const { has } = usePermissions();
  const client = useMemo(() => createWebHostingClient(orgId), [orgId]);
  return (
    <ProjectPanel
      key={`${orgId}:${projectId}`}
      client={client}
      projectId={projectId}
      environmentId={environmentId}
      canWrite={has("hosting:write")}
      canDeploy={has("hosting:deploy")}
      onEnvironmentChange={onEnvironmentChange}
      onOpenUrl={openUrl}
      onOpenResource={onOpenResource}
      onProjectDeleted={onProjectDeleted}
    />
  );
}
