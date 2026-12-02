import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { getWorkspaceTabId, useUIStore } from "@infrawrench/ui";
import { HostingPanel } from "@infrawrench/ui/hosting/HostingPanel";
import { ProjectPanel } from "@infrawrench/ui/hosting/ProjectPanel";
import { hasPermission, type OrgMembership } from "@infrawrench/client-core";
import { createDesktopHostingClient } from "@/lib/cloud-hosting";
import { createDesktopSettingsApi } from "@/lib/settings-client";
import {
  hostingTabTarget,
  navigateToWorkspaceTarget,
  projectTabTarget,
  resourceTabTarget,
} from "@/lib/workspace-tabs";
import { openExternalUrl } from "../lib/app-shell";

/** What the member may do in the active org, to show only the controls that would work. */
function usePermissions(orgId: string | null): readonly string[] {
  const api = useMemo(() => createDesktopSettingsApi(), []);
  const [permissions, setPermissions] = useState<readonly string[]>([]);
  useEffect(() => {
    setPermissions([]);
    if (!orgId) return;
    let cancelled = false;
    api
      .get<OrgMembership>(`/api/org/${orgId}/team/me`)
      .then((me) => !cancelled && setPermissions(me.permissions))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, orgId]);
  return permissions;
}

function CloudOnly() {
  const gt = useGT();
  return (
    <div className="p-6 text-sm text-on-surface-faint">
      {gt("Hosting requires cloud mode: sign in to sync.")}
    </div>
  );
}

/**
 * Hosting on desktop: the same screens web renders, as the "hosting" and
 * "project" workspace tabs. Cloud-only, so without an org the tab explains
 * rather than fetching.
 */
export function DesktopHostingPanel() {
  const activeCloudOrgId = useUIStore((s) => s.activeCloudOrgId);
  const navigate = useNavigate();
  const client = useMemo(() => createDesktopHostingClient(), []);
  const permissions = usePermissions(activeCloudOrgId);
  if (!activeCloudOrgId) return <CloudOnly />;
  return (
    // Keyed by org so switching org remounts and refetches.
    <HostingPanel
      key={activeCloudOrgId}
      client={client}
      canWrite={hasPermission(permissions, "hosting:write")}
      onOpenProject={(projectId, name) =>
        void navigateToWorkspaceTarget(navigate, projectTabTarget(projectId), { label: name })
      }
      onOpenUrl={(url) => void openExternalUrl(url)}
    />
  );
}

export function DesktopProjectPanel({
  projectId,
  environmentId,
}: {
  projectId: string;
  environmentId: string | undefined;
}) {
  const gt = useGT();
  const activeCloudOrgId = useUIStore((s) => s.activeCloudOrgId);
  const navigate = useNavigate();
  const client = useMemo(() => createDesktopHostingClient(), []);
  const permissions = usePermissions(activeCloudOrgId);
  if (!activeCloudOrgId) return <CloudOnly />;
  return (
    <ProjectPanel
      key={`${activeCloudOrgId}:${projectId}`}
      client={client}
      projectId={projectId}
      environmentId={environmentId}
      canWrite={hasPermission(permissions, "hosting:write")}
      canDeploy={hasPermission(permissions, "hosting:deploy")}
      // The URL owns which environment shows, the SLOs rule.
      onEnvironmentChange={(next) =>
        void navigateToWorkspaceTarget(navigate, projectTabTarget(projectId, next), {
          replace: true,
        })
      }
      onOpenUrl={(url) => void openExternalUrl(url)}
      onOpenResource={(ref) =>
        void navigateToWorkspaceTarget(
          navigate,
          resourceTabTarget(ref.accountId, ref.resourceId, ref.pluginId, ref.resourceTypeId),
        )
      }
      onProjectDeleted={() => {
        const { workspaceTabs, closeWorkspaceTab } = useUIStore.getState();
        const id = getWorkspaceTabId(projectTabTarget(projectId));
        if (workspaceTabs.some((tab) => tab.id === id)) closeWorkspaceTab(id);
        void navigateToWorkspaceTarget(navigate, hostingTabTarget(), { label: gt("Hosting") });
      }}
    />
  );
}
