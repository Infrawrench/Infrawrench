import { useEffect, useMemo, useState } from "react";
import {
  CryptoPanel,
  GitHubRepositoriesSection,
  useUIStore,
  type CryptoResourceRef,
} from "@infrawrench/ui";
import { hasPermission, type OrgMembership } from "@infrawrench/client-core";
import { cloudCryptoClient } from "@/lib/cloud-crypto";
import { cloudCryptoCodeClient } from "@/lib/cloud-crypto-code";
import { localCryptoClient } from "@/lib/local-crypto";
import { createDesktopSettingsApi } from "@/lib/settings-client";
import { openExternalUrl } from "../lib/app-shell";

interface DesktopCryptoPanelProps {
  openResource: (resource: CryptoResourceRef) => void;
}

/**
 * Desktop host for the shared quantum readiness panel. Cloud mode is the
 * `crypto` API over the cloud transport; local mode runs the same shared
 * computation over the local SQLite workspace and the locally loaded plugins'
 * `crypto` flags, with its own dismissal store.
 *
 * Local mode has the inventory of resources and held keys and nothing else:
 * endpoints, probes, the settings and the forge link live in the cloud, so
 * the local client has none of them and the panel leaves those sections out.
 *
 * In cloud mode the caller's permissions decide which controls are offered
 * (the same read the Settings tab makes). Until that read lands the panel is
 * read-only, and a failed read leaves it so: the server is what refuses a
 * write, the read only keeps a control that would 403 off the screen.
 */
export function DesktopCryptoPanel({ openResource }: DesktopCryptoPanelProps) {
  const activeCloudOrgId = useUIStore((s) => s.activeCloudOrgId);
  const api = useMemo(() => createDesktopSettingsApi(), []);
  const [permissions, setPermissions] = useState<readonly string[]>([]);

  useEffect(() => {
    if (!activeCloudOrgId) return;
    let cancelled = false;
    api
      .get<OrgMembership>(`/api/org/${activeCloudOrgId}/team/me`)
      .then((me) => {
        if (!cancelled) setPermissions(me.permissions);
      })
      .catch(() => {
        if (!cancelled) setPermissions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [api, activeCloudOrgId]);

  const canWrite = hasPermission(permissions, "resources:write");
  const canConfigure = hasPermission(permissions, "org:settings:write");
  const client = useMemo(
    () =>
      activeCloudOrgId
        ? cloudCryptoClient(activeCloudOrgId, { canWrite, canConfigure })
        : localCryptoClient(),
    [activeCloudOrgId, canWrite, canConfigure],
  );

  // GitHub repositories are scanned by the cloud's watcher, so the section is cloud mode's only.
  const codeClient = useMemo(
    () =>
      activeCloudOrgId ? cloudCryptoCodeClient(activeCloudOrgId, { canWrite, canConfigure }) : null,
    [activeCloudOrgId, canWrite, canConfigure],
  );
  const openExternal = (url: string) => void openExternalUrl(url);

  return (
    <CryptoPanel
      client={client}
      openExternal={openExternal}
      onOpenResource={openResource}
      githubRepositories={
        codeClient ? (
          <GitHubRepositoriesSection client={codeClient} openExternal={openExternal} />
        ) : undefined
      }
    />
  );
}
