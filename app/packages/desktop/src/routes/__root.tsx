import { useCallback, useEffect, useMemo, useState } from "react";
import { useGT } from "gt-react";
import {
  createRootRoute,
  Outlet,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import type { DragEndEvent } from "@dnd-kit/core";
import {
  DndShell,
  getWorkspaceTabFallbackTitle,
  normalizeResourceId,
  resourceTabTitle,
  toast,
  TunnelSshAttachModal,
  useUIStore,
  SidebarApps,
  SidebarRecentTools,
  ManageAccountsModal,
  type ManagedAccountGroup,
  useShowsInfrastructureSidebar,
  useWorkspaceTabDocumentTitle,
  useWorkspaceTabHandlers,
  workspaceTabTargetsEqual,
  OrgSwitcher,
  type DraggableResource,
  type DraggableWorkflow,
  type TunnelSshAttachZone,
  type TunnelSshAttachKey,
  type WorkspaceTab,
  type WorkspaceTabTarget,
  ChevronIcon,
  CloudIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SettingsIcon,
  usePaletteIntent,
  useRecordRecentTabs,
  type PaletteHostValue,
} from "@infrawrench/ui";
import { AddAccountModal } from "../components/AddAccountModal";
import { GlobalTabBar } from "../components/GlobalTabBar";
import { DesktopWorkspaceTabsViewport } from "../components/WorkspaceTabsViewport";
import { DesktopOrgProviders } from "../lib/live-updates";
import { SshHostKeyPromptHost } from "../components/SshHostKeyPromptHost";
import { PromptHost } from "@infrawrench/ui/workflows";
import { DesktopCommandPalette } from "../components/CommandPalette";
import { createDesktopPaletteClient } from "../lib/cloud-palette";
import { UpdatePromptHost } from "../components/UpdatePromptHost";
import { DeepLinkHost } from "../components/DeepLinkHost";
import { SwipeIndicator } from "../components/SwipeIndicator";
import { SidebarAccounts } from "../components/SidebarAccounts";
import { ProviderIncidentShellBanner } from "../components/ProviderIncidentShellBanner";
import { SidebarDashboards } from "../components/SidebarDashboards";
import { Onboarding, isOnboardingComplete, markOnboardingComplete } from "../components/Onboarding";
import { CallToActionHost } from "../components/CallToActionHost";
import { getDb } from "../db/client";
import type { AccountRow } from "../db/rows";
import { pinResource, pinWorkflow } from "../lib/pins";
import { DesktopRpcClient, runRpc } from "../lib/rpc/client";
import { buildPluginHostServices } from "../lib/sql-drivers";
import { getPlugin } from "../plugins/loader";
import { useSwipeNavigation } from "../lib/useSwipeNavigation";
import { startMetricPinger } from "../lib/metric-pinger";
import { startCronRunner } from "../lib/cron-runner";
import {
  getCloudOrgs,
  getCloudAuthStatus,
  startCloudAuth,
  pinCloudResource,
  pinCloudWorkflow,
  listCloudDashboards,
  getCloudDefaultDashboard,
  validateCloudWorkspaceTabs as validateCloudTabs,
  type CloudOrg,
} from "../lib/cloud-api";
import {
  accountTabTarget,
  homeTabTarget,
  dashboardTabTarget,
  settingsTabTarget,
  getWorkspaceNavigateArgs,
  navigateToWorkspaceTarget,
  plainRouteDocumentTitle,
  syncWorkspaceRouteFromPath,
} from "../lib/workspace-tabs";
import { BANNERS, SHOW_SIGN_IN_BUTTON } from "../../env";
import { resolveDefaultDashboard } from "../lib/default-dashboard";
import { useAppSettingsShortcut } from "../lib/app-settings";
import { useOrgTools } from "../lib/org-tools";
import { getLocalConnectionCredentials } from "../lib/local-credentials";

export const Route = createRootRoute({
  component: RootLayout,
});

/**
 * Cloud tabs point at rows that live in the org, not in the local database, so
 * they have to be validated server-side. A failed call keeps every tab: losing
 * the whole workspace because the network blipped is worse than briefly holding
 * a tab whose row is gone.
 */
async function validateCloudWorkspaceTabs(
  orgId: string,
  tabs: WorkspaceTab[],
): Promise<Array<WorkspaceTab | null>> {
  if (tabs.length === 0) return [];
  try {
    const validIds = new Set(
      await validateCloudTabs(
        orgId,
        tabs.map((tab) => ({ id: tab.id, target: tab.target })),
      ),
    );
    return tabs.map((tab) => (validIds.has(tab.id) ? tab : null));
  } catch (e) {
    console.error("[workspace-tabs] cloud validation failed:", e);
    return tabs.map((tab) => tab);
  }
}

async function validateWorkspaceTab(tab: WorkspaceTab): Promise<WorkspaceTab | null> {
  const db = await getDb();
  const target = tab.target;

  if (target.kind === "dashboard") {
    const rows = await db.select<{ name: string }[]>(
      "SELECT name FROM dashboards WHERE id = $1 LIMIT 1",
      [target.dashboardId],
    );
    return rows[0] ? { ...tab, title: rows[0].name } : null;
  }

  if (target.kind === "account") {
    const rows = await db.select<{ display_name: string }[]>(
      "SELECT display_name FROM accounts WHERE id = $1 LIMIT 1",
      [target.accountId],
    );
    return rows[0] ? { ...tab, title: rows[0].display_name } : null;
  }

  // Agents, Costs, Cost reports, Invoices, Graph, Logs, Changes, Expiring,
  // Posture, Vulnerabilities, Compliance, Access review, Domains, Env diff, Fan-out, Alerts, Workflows, and
  // Chat tabs
  // aren't backed by a single
  // resource row; keep them as-is.
  if (
    target.kind === "agents" ||
    target.kind === "costs" ||
    target.kind === "cost-reports" ||
    target.kind === "resource-reports" ||
    target.kind === "cost-canvases" ||
    target.kind === "k8s-efficiency" ||
    target.kind === "invoices" ||
    target.kind === "graph" ||
    target.kind === "environments" ||
    target.kind === "logs" ||
    target.kind === "changes" ||
    target.kind === "expiring" ||
    target.kind === "posture" ||
    target.kind === "crypto" ||
    target.kind === "vulnerabilities" ||
    target.kind === "home" ||
    target.kind === "compliance" ||
    target.kind === "access-review" ||
    target.kind === "jit-access" ||
    target.kind === "offboarding" ||
    target.kind === "backups" ||
    target.kind === "wallboard" ||
    target.kind === "calendar" ||
    target.kind === "runbooks" ||
    target.kind === "query-monitors" ||
    target.kind === "dns" ||
    target.kind === "iac" ||
    target.kind === "environment-diff" ||
    target.kind === "ssh-fanout" ||
    target.kind === "metric-alerts" ||
    target.kind === "probes" ||
    target.kind === "heartbeats" ||
    target.kind === "env-files" ||
    target.kind === "status-pages" ||
    target.kind === "quotas" ||
    target.kind === "price-catalog" ||
    target.kind === "migration-estimates" ||
    target.kind === "incidents" ||
    target.kind === "slos" ||
    target.kind === "services" ||
    target.kind === "delivery" ||
    target.kind === "ci" ||
    target.kind === "hosting" ||
    // A project lives in the cloud; a deleted one shows its own error.
    target.kind === "project" ||
    target.kind === "workflows" ||
    target.kind === "chat" ||
    target.kind === "settings"
  ) {
    return tab;
  }

  // A window of a remote application belongs to a session that did not survive
  // the restart, so there is nothing to reattach to. Dropping the tab is the
  // honest outcome: the application on the host is still running and the
  // launcher will list it.
  if (target.kind === "linux-app") return null;

  const accountRows = await db.select<AccountRow[]>(
    "SELECT id, plugin_id, display_name, encrypted_credentials, credentials_iv FROM accounts WHERE id = $1 LIMIT 1",
    [target.accountId],
  );
  const account = accountRows[0];
  if (!account) return null;

  try {
    const loaded = await getPlugin(account.plugin_id);
    if (!loaded) return tab;
    const credentials = await getLocalConnectionCredentials(
      account.id,
      loaded.plugin.manifest.credentialFields,
    );
    const services = buildPluginHostServices(loaded.plugin.manifest, credentials);
    const client = loaded.plugin.createClient(credentials, services);
    const typeId = normalizeResourceId(target.resourceId).split(":")[1];
    if (!typeId) return tab;
    const resources = await client.listResources(typeId, account.id);
    const found = resources.find(
      (resource) => resource.id === normalizeResourceId(target.resourceId),
    );
    // Agent SSH tabs carry a custom "tool · project" title assigned when the
    // tab was created (AgentsPanel.openSession); keep it across restarts.
    // Other resource tabs re-synthesize from the live displayName so renames
    // propagate. Fall back to synthesizing when the stored title is missing
    // or just the generic per-view placeholder.
    const keepStoredTitle =
      !!target.agentSessionId &&
      !!tab.title.trim() &&
      tab.title !== getWorkspaceTabFallbackTitle(target);
    return found
      ? {
          ...tab,
          title: keepStoredTitle ? tab.title : resourceTabTitle(found.displayName, target.view),
          target: {
            ...target,
            resourceId: normalizeResourceId(found.id),
            view: target.view ?? "details",
            pluginId: target.pluginId ?? account.plugin_id,
            resourceTypeId: target.resourceTypeId ?? typeId,
          },
        }
      : null;
  } catch {
    return tab;
  }
}

function handleSecretDrop(
  source: DraggableResource,
  targetId: string,
  kind: "account" | "resource",
) {
  window.dispatchEvent(
    new CustomEvent("iw:sidebar-secret-drop", {
      detail: { source, targetId, kind },
    }),
  );
}

function handleResourceAttach(source: DraggableResource, target: DraggableResource) {
  window.dispatchEvent(
    new CustomEvent("iw:resource-attach", {
      detail: { source, target },
    }),
  );
}

function RootLayout() {
  const gt = useGT();
  const {
    sidebarCollapsed,
    toggleSidebar,
    bumpDashboardPins,
    accountsVersion,
    bumpAccounts,
    workspaceTabs,
    activeWorkspaceTabId,
    tabsHydrated,
    createWorkspaceTabInstance,
    syncWorkspaceRoute,
    reorderWorkspaceTabs,
    replaceWorkspaceTabs,
    setActiveDashboard,
    setActiveCloudOrgId,
  } = useUIStore();
  const navigate = useNavigate();

  const { handleActivateTab, handleCloseTab } = useWorkspaceTabHandlers(
    navigate,
    getWorkspaceNavigateArgs,
  );

  const router = useRouter();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  // On plain routes (Changes, Expiring, Fan-out, Alerts, …) the workspace
  // tabs are all background: the page's own title wins over the active tab.
  useWorkspaceTabDocumentTitle({ suffix: false, routeTitle: plainRouteDocumentTitle(pathname) });
  const hash = useRouterState({ select: (state) => state.location.hash });
  // Under hash history the query string lives inside the hash fragment, so
  // window.location.search is always empty: read it from router state.
  const searchStr = useRouterState({ select: (state) => state.location.searchStr });
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [showManageAccounts, setShowManageAccounts] = useState(false);
  const [accountGroups, setAccountGroups] = useState<ManagedAccountGroup[]>([]);
  const [spotlightOpen, setSpotlightOpen] = useState(false);
  const [tabsValidated, setTabsValidated] = useState(false);
  const [tunnelAttach, setTunnelAttach] = useState<{
    tunnel: DraggableResource;
    host: DraggableResource;
    zones: TunnelSshAttachZone[];
    sshKeys: TunnelSshAttachKey[];
    defaultUsername: string;
  } | null>(null);

  const [cloudOrgs, setCloudOrgs] = useState<CloudOrg[]>([]);
  const [shellCommandInstalled, setShellCommandInstalled] = useState<boolean | null>(null);
  const [activeOrgId, setActiveOrgId] = useState<string | null>(
    () => useUIStore.getState().activeCloudOrgId,
  );
  const [cloudAuthenticated, setCloudAuthenticated] = useState(false);
  // Until the first auth check answers, `cloudAuthenticated` is only a default.
  const [cloudAuthChecked, setCloudAuthChecked] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  // Onboarding opened by a sign-in call to action starts at the browser step.
  const [onboardingSignIn, setOnboardingSignIn] = useState(false);

  useEffect(() => {
    setActiveCloudOrgId(activeOrgId);
  }, [activeOrgId, setActiveCloudOrgId]);

  // The command palette's cloud half (saved objects, stars) exists only with
  // an org selected; local mode keeps the local index and its own recents.
  const paletteHost = useMemo<PaletteHostValue>(
    () =>
      activeOrgId
        ? { scope: activeOrgId, client: createDesktopPaletteClient(activeOrgId) }
        : { scope: "local", client: null },
    [activeOrgId],
  );
  useRecordRecentTabs(tabsValidated ? (activeOrgId ?? "local") : null);
  // "Connect account" from the palette opens the same modal as the sidebar.
  usePaletteIntent(
    (intent) => intent.type === "create" && intent.kind === "account",
    () => setShowAddAccount(true),
  );

  useEffect(() => {
    startMetricPinger();
    startCronRunner();
    runRpc(DesktopRpcClient.use((rpc) => rpc.ShellCommandStatus()))
      .then((status) => setShellCommandInstalled(status.installed && !status.stale))
      .catch(() => setShellCommandInstalled(null));
  }, []);

  async function handleInstallShellCommand() {
    try {
      const result = await runRpc(DesktopRpcClient.use((rpc) => rpc.ShellCommandInstall()));
      setShellCommandInstalled(true);
      toast.success(gt("Installed `infrawrench` at {path}", { path: result.path }), {
        ...(result.note ? { description: result.note } : {}),
      });
    } catch (e) {
      toast.error(gt("Couldn't install the shell command"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // Global Cmd/Ctrl+K opens the spotlight (navigate) from any tab: dashboards,
  // the Workflows tab, resource detail, etc.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setSpotlightOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    getCloudAuthStatus()
      .then((status) => {
        setCloudAuthenticated(status.authenticated);
        if (status.authenticated) {
          // Existing sign-ins predate the welcome flow, never show it to them.
          markOnboardingComplete();
          getCloudOrgs()
            .then((orgs) => {
              setCloudOrgs(orgs);
              // Fall back to Local if the persisted org isn't reachable, or
              // the UI gets stuck on "Select organization".
              const current = useUIStore.getState().activeCloudOrgId;
              if (current && !orgs.some((o) => o.id === current)) {
                setActiveOrgId(null);
              }
            })
            .catch(console.error);
        } else {
          if (useUIStore.getState().activeCloudOrgId) setActiveOrgId(null);
          if (SHOW_SIGN_IN_BUTTON && !isOnboardingComplete()) setShowOnboarding(true);
        }
      })
      .catch((err) => {
        console.error(err);
        if (useUIStore.getState().activeCloudOrgId) setActiveOrgId(null);
      })
      .finally(() => setCloudAuthChecked(true));
  }, []);

  const swipeBack = useCallback(() => router.history.back(), [router]);
  const swipeForward = useCallback(() => router.history.forward(), [router]);
  const swipeGesture = useSwipeNavigation(swipeBack, swipeForward);

  useEffect(() => {
    if (!tabsHydrated) return;
    const currentTarget = syncWorkspaceRouteFromPath(pathname, hash, searchStr);
    if (!currentTarget) {
      setActiveDashboard(null);
      return;
    }
    setActiveDashboard(currentTarget.kind === "dashboard" ? currentTarget.dashboardId : null);
    // Read tab state via getState and depend only on the location: this effect
    // must react to navigation, never to store-only changes. Depending on
    // workspaceTabs made it fire between navigateToWorkspaceTarget's eager
    // store write and the router committing the new location, re-deriving a
    // target from the STALE pathname and clobbering the tab that was just
    // opened (e.g. the Chat tab reverting to Workflows).
    const { workspaceTabs: tabs, activeWorkspaceTabId: activeId } = useUIStore.getState();
    const activeTab = tabs.find((tab) => tab.id === activeId);
    // Preserves duplicate tab instances that share a target (e.g. multiple Home tabs).
    if (activeTab && workspaceTabTargetsEqual(activeTab.target, currentTarget)) return;
    syncWorkspaceRoute(currentTarget);
  }, [hash, pathname, searchStr, setActiveDashboard, syncWorkspaceRoute, tabsHydrated]);

  useEffect(() => {
    if (!tabsHydrated || tabsValidated) return;
    let cancelled = false;

    // Snapshot at hydration time: workspaceTabs and activeWorkspaceTabId are
    // intentionally excluded from deps so this runs only once.
    const tabsSnapshot = useUIStore.getState().workspaceTabs;
    const activeIdSnapshot = useUIStore.getState().activeWorkspaceTabId;
    // The persisted org rehydrates with the tabs, so it's readable here even
    // though the auth/org effect hasn't resolved yet.
    const orgIdSnapshot = useUIStore.getState().activeCloudOrgId;

    async function validateTabs() {
      const validated = orgIdSnapshot
        ? await validateCloudWorkspaceTabs(orgIdSnapshot, tabsSnapshot)
        : await Promise.all(tabsSnapshot.map((tab) => validateWorkspaceTab(tab)));
      if (cancelled) return;
      // Validation is slow (it can hit plugin APIs), so merge against the LIVE
      // tab list instead of replacing it with the hydration snapshot: the
      // user may have opened, closed, or retitled tabs in the meantime, and a
      // blind replace wipes those out.
      const snapshotById = new Map(tabsSnapshot.map((tab) => [tab.id, tab]));
      const validatedById = new Map(
        tabsSnapshot.map((tab, i) => [tab.id, validated[i] ?? null] as const),
      );
      const current = useUIStore.getState();
      const nextTabs = current.workspaceTabs.flatMap((tab): WorkspaceTab[] => {
        const snap = snapshotById.get(tab.id);
        if (!snap) return [tab]; // opened after the snapshot: keep untouched
        const result = validatedById.get(tab.id);
        if (!result) return []; // backing row is gone: drop
        // Take the validator's refreshed title unless the tab was retitled
        // while validation ran (e.g. a chat auto-rename).
        return [tab.title === snap.title ? { ...tab, title: result.title } : tab];
      });
      const currentActiveId = current.activeWorkspaceTabId;
      const nextActiveId = nextTabs.some((tab) => tab.id === currentActiveId)
        ? currentActiveId
        : ((nextTabs.some((tab) => tab.id === activeIdSnapshot) ? activeIdSnapshot : null) ??
          nextTabs[0]?.id ??
          null);
      replaceWorkspaceTabs(nextTabs, nextActiveId);
      setTabsValidated(true);
      if (cancelled) return;
      // Validation dropped everything (stale ids, a deleted dashboard), or the
      // tab the window was showing, which would leave it on a route no open
      // tab renders, i.e. blank. Go Home, or follow the tab that is active
      // now. Mirrors the web's __root.
      if (nextTabs.length === 0) {
        void navigateToWorkspaceTarget(navigate, homeTabTarget(), { replace: true });
        return;
      }
      const next = nextTabs.find((tab) => tab.id === nextActiveId);
      if (next && nextActiveId !== currentActiveId) {
        void navigate(getWorkspaceNavigateArgs(next.target, true));
      }
    }

    void validateTabs();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate, replaceWorkspaceTabs, tabsHydrated, tabsValidated]);

  useEffect(() => {
    if (!tabsHydrated || pathname !== "/") return;
    const activeTab =
      workspaceTabs.find((tab) => tab.id === activeWorkspaceTabId) ?? workspaceTabs[0];
    if (!activeTab) return;
    void navigate(getWorkspaceNavigateArgs(activeTab.target, true));
  }, [activeWorkspaceTabId, navigate, pathname, tabsHydrated, workspaceTabs]);

  async function handlePinToDashboard(resource: DraggableResource, dashboardId: string) {
    const orgId = useUIStore.getState().activeCloudOrgId;
    let dashLabel: string | undefined;
    if (orgId) {
      await pinCloudResource(orgId, dashboardId, resource.id);
      const list = await listCloudDashboards(orgId).catch(() => []);
      dashLabel = list.find((d) => d.id === dashboardId)?.name;
    } else {
      const db = await getDb();
      await pinResource(resource, db, dashboardId);
      const dashRows = await db.select<{ name: string }[]>(
        "SELECT name FROM dashboards WHERE id = $1 LIMIT 1",
        [dashboardId],
      );
      dashLabel = dashRows[0]?.name;
    }
    bumpDashboardPins();
    void navigateToWorkspaceTarget(
      navigate,
      dashboardTabTarget(dashboardId),
      dashLabel ? { label: dashLabel } : undefined,
    );
  }

  async function handlePinWorkflowToDashboard(workflow: DraggableWorkflow, dashboardId: string) {
    // Both the dashboard and the workflow come from whichever side is active,
    // so a pin never crosses the local/cloud boundary.
    const orgId = useUIStore.getState().activeCloudOrgId;
    if (orgId) {
      await pinCloudWorkflow(orgId, dashboardId, workflow.id);
    } else {
      const db = await getDb();
      await pinWorkflow(workflow.id, dashboardId, db);
    }
    bumpDashboardPins();
  }

  async function handleTunnelSshAttach(tunnel: DraggableResource, host: DraggableResource) {
    const orgId = useUIStore.getState().activeCloudOrgId;
    if (!orgId) {
      toast.error(gt("Set up SSH over tunnel runs through the cloud"), {
        description: gt("Sign in to an organization to use this."),
      });
      return;
    }
    try {
      const { getCloudCreateConfig, cloudListSshKeys } = await import("../lib/cloud-resources");
      const [config, keys] = await Promise.all([
        getCloudCreateConfig(orgId, tunnel.accountId, "dns-record", "cloudflare") as Promise<{
          fields?: Array<{ key: string; options?: { id: string; label: string }[] }>;
        }>,
        cloudListSshKeys(orgId),
      ]);
      const zones: TunnelSshAttachZone[] = (
        config.fields?.find((f) => f.key === "zoneId")?.options ?? []
      ).map((o) => ({ id: o.id, label: o.label }));
      const sshKeys: TunnelSshAttachKey[] = (keys ?? []).map((k) => ({ id: k.id, label: k.name }));
      setTunnelAttach({
        tunnel,
        host,
        zones,
        sshKeys,
        defaultUsername: String(host.fields["sshUsername"] ?? "root"),
      });
    } catch (e) {
      toast.error(gt("Couldn't start SSH tunnel setup"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  function handleTabDrop(event: DragEndEvent) {
    const { active, over } = event;
    if (!over) return;
    const overId = String(over.id);
    const activeData = active.data.current;
    const workspaceTabId = activeData?.workspaceTabId as string | undefined;
    const workspaceTabTarget = activeData?.workspaceTabTarget as WorkspaceTabTarget | undefined;
    const dragLabel = activeData?.dragLabel as string | undefined;

    if (workspaceTabId) {
      const overTabId = overId.startsWith("global-tab:") ? overId.replace("global-tab:", "") : null;
      if (overTabId) reorderWorkspaceTabs(workspaceTabId, overTabId);
      return;
    }
    if (workspaceTabTarget) {
      void navigateToWorkspaceTarget(
        navigate,
        workspaceTabTarget,
        dragLabel ? { label: dragLabel, mode: "pin" } : { mode: "pin" },
      );
    }
  }

  const showAccounts = useShowsInfrastructureSidebar();
  const orgTools = useOrgTools();
  const settingsFor = useAppSettingsShortcut();

  function handleNewTab() {
    // A new tab opens on Home, the grid of products.
    const target = homeTabTarget();
    createWorkspaceTabInstance(target);
    void navigate(getWorkspaceNavigateArgs(target));
  }

  function handleSwitchOrg(orgId: string | null) {
    setActiveOrgId(orgId);
    // Home exists on both sides, so the switch never depends on the new
    // organization having a dashboard to land on.
    void navigateToWorkspaceTarget(navigate, homeTabTarget());
  }

  return (
    <DesktopOrgProviders orgId={activeOrgId} paletteHost={paletteHost}>
      <DndShell
        onPinToDashboard={(r, d) => {
          void handlePinToDashboard(r, d);
        }}
        onPinWorkflowToDashboard={(w, d) => {
          void handlePinWorkflowToDashboard(w, d);
        }}
        onSecretDrop={handleSecretDrop}
        onResourceAttach={handleResourceAttach}
        onTunnelSshAttach={(t, h) => void handleTunnelSshAttach(t, h)}
        onTabDrop={handleTabDrop}
      >
        <div className="flex flex-col h-screen bg-surface text-on-surface select-none">
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[100] focus:px-3 focus:py-1.5 focus:rounded focus:bg-surface-overlay focus:text-on-surface focus:border focus:border-border-strong focus:shadow-lg"
          >
            {gt("Skip to content")}
          </a>
          {/* macOS drag region: children must opt out individually. */}
          <div
            className="h-8 flex-shrink-0 border-b border-border/50 flex items-center"
            style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
          >
            <div
              className="flex items-center gap-0.5 pl-20"
              style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
            >
              <button
                type="button"
                onClick={() => router.history.back()}
                className="size-6 flex items-center justify-center rounded text-on-surface-tertiary hover:text-on-surface hover:bg-surface-sunken transition-colors text-base leading-none font-medium"
                aria-label={gt("Go back")}
              >
                <ChevronIcon direction="left" size={16} />
              </button>
              <button
                type="button"
                onClick={() => router.history.forward()}
                className="size-6 flex items-center justify-center rounded text-on-surface-tertiary hover:text-on-surface hover:bg-surface-sunken transition-colors text-base leading-none font-medium"
                aria-label={gt("Go forward")}
              >
                <ChevronIcon direction="right" size={16} />
              </button>
            </div>
          </div>

          {BANNERS.length > 0 && (
            <div className="flex-shrink-0 flex flex-col">
              {BANNERS.map((banner) => (
                <div
                  key={banner.message}
                  className={`px-3 py-1.5 text-xs text-center border-b ${
                    banner.variant === "warning"
                      ? "bg-amber-500/10 text-warning border-amber-500/30"
                      : "bg-accent/10 text-info border-accent/30"
                  }`}
                >
                  {banner.message}
                </div>
              ))}
            </div>
          )}

          <ProviderIncidentShellBanner />

          <GlobalTabBar
            tabs={workspaceTabs}
            activeTabId={activeWorkspaceTabId}
            onActivate={handleActivateTab}
            onClose={handleCloseTab}
            onNew={() => {
              void handleNewTab();
            }}
          />

          <div className="flex flex-1 overflow-hidden">
            {!sidebarCollapsed && (
              <aside className="surface-sidebar w-60 border-r border-border flex flex-col overflow-hidden flex-shrink-0">
                <div className="flex items-center justify-between p-1 border-b border-border">
                  <div
                    className="flex-1 min-w-0"
                    style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
                  >
                    <OrgSwitcher
                      orgs={cloudOrgs}
                      activeOrgId={activeOrgId}
                      onSwitch={(orgId) => {
                        void handleSwitchOrg(orgId);
                      }}
                      showLocalOption
                    />
                  </div>
                  <button
                    type="button"
                    onClick={toggleSidebar}
                    className="text-on-surface-faint hover:text-on-surface-tertiary transition-colors text-xs px-2"
                    style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
                    aria-label={gt("Collapse sidebar")}
                  >
                    <PanelLeftCloseIcon />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto py-2">
                  <SidebarDashboards />
                  {/* Infrastructure's part of the sidebar, shown only in its
                      context. Hidden rather than unmounted so expanded
                      accounts and their refresh timers survive. */}
                  <div hidden={!showAccounts}>
                    <SidebarAccounts
                      refreshKey={accountsVersion}
                      onGroupsChange={setAccountGroups}
                    />
                  </div>
                  {/* Below the accounts tree: when the tree shows it is what
                      the person came for, and the apps list is long enough
                      to push it out of view. */}
                  <SidebarRecentTools tools={orgTools} scope={activeOrgId ?? "local"} />
                  <SidebarApps tools={orgTools} settingsFor={settingsFor} />
                </div>

                <div className="border-t border-border p-2">
                  <button
                    type="button"
                    onClick={() => setShowManageAccounts(true)}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-overlay transition-colors"
                  >
                    {/* lucide: plug */}
                    <svg
                      aria-hidden="true"
                      width={14}
                      height={14}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="opacity-60"
                    >
                      <path d="M12 22v-5" />
                      <path d="M9 8V2" />
                      <path d="M15 8V2" />
                      <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
                    </svg>
                    {gt("Manage accounts")}
                  </button>
                  {/* Org settings are cloud-backed; local-only mode has no org
                    to configure, so no tile without one. Same shared sections
                    the web renders: see DesktopSettingsPanel. */}
                  {activeOrgId && (
                    <button
                      type="button"
                      onClick={() =>
                        void navigateToWorkspaceTarget(navigate, settingsTabTarget(), {
                          label: gt("Settings"),
                        })
                      }
                      className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-overlay transition-colors"
                    >
                      <SettingsIcon />
                      {gt("Settings")}
                    </button>
                  )}
                  {shellCommandInstalled === false && (
                    <button
                      type="button"
                      onClick={() => {
                        void handleInstallShellCommand();
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-overlay transition-colors"
                      title={gt(
                        "Adds an `infrawrench` command to your PATH so you can use the CLI and TUI from any terminal.",
                      )}
                    >
                      <span className="text-base leading-none font-mono">&gt;_</span>
                      {gt("Install shell command")}
                    </button>
                  )}
                  {SHOW_SIGN_IN_BUTTON && !cloudAuthenticated && (
                    <button
                      type="button"
                      onClick={() => {
                        void startCloudAuth().then(() => {
                          const poll = setInterval(() => {
                            getCloudAuthStatus()
                              .then((status) => {
                                if (status.authenticated) {
                                  setCloudAuthenticated(true);
                                  getCloudOrgs().then(setCloudOrgs).catch(console.error);
                                  clearInterval(poll);
                                }
                              })
                              .catch(console.error);
                          }, 2000);
                          setTimeout(() => clearInterval(poll), 120_000);
                        });
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-overlay transition-colors"
                    >
                      <CloudIcon />
                      {gt("Sign in to cloud")}
                    </button>
                  )}
                </div>
              </aside>
            )}

            {sidebarCollapsed && (
              <button
                type="button"
                onClick={toggleSidebar}
                className="surface-sidebar w-8 border-r border-border flex items-center justify-center text-on-surface-faint hover:text-on-surface-tertiary transition-colors flex-shrink-0"
                aria-label={gt("Expand sidebar")}
              >
                <PanelLeftOpenIcon />
              </button>
            )}

            <main id="main-content" className="flex-1 flex flex-col min-w-0 overflow-hidden">
              {/* Tabs render via WorkspaceTabsViewport: every open tab stays
                mounted so SSH PTYs / xterm scrollback / port-forwards
                survive tab switches. <Outlet/> still renders non-tab routes
                (index); tab routes' components are no-ops. */}
              <DesktopWorkspaceTabsViewport />
              <Outlet />
            </main>

            {showManageAccounts && (
              <ManageAccountsModal
                groups={accountGroups}
                onClose={() => setShowManageAccounts(false)}
                onAddAccount={() => setShowAddAccount(true)}
                onOpenAccount={(accountId, displayName) =>
                  void navigateToWorkspaceTarget(navigate, accountTabTarget(accountId), {
                    label: displayName,
                  })
                }
              />
            )}
            {showAddAccount && (
              <AddAccountModal
                onClose={() => setShowAddAccount(false)}
                onAdded={() => bumpAccounts()}
                orgId={activeOrgId}
              />
            )}
          </div>
        </div>

        {spotlightOpen && (
          <DesktopCommandPalette
            cloudOrgId={activeOrgId}
            cloudOrgs={cloudOrgs}
            onSwitchOrg={(orgId) => {
              void handleSwitchOrg(orgId);
            }}
            onClose={() => setSpotlightOpen(false)}
          />
        )}

        {showOnboarding && (
          <Onboarding
            onSignedIn={(orgs) => {
              setCloudAuthenticated(true);
              setCloudOrgs(orgs);
            }}
            onSelectOrg={(orgId) => {
              void handleSwitchOrg(orgId);
            }}
            onDone={() => {
              markOnboardingComplete();
              setShowOnboarding(false);
              setOnboardingSignIn(false);
            }}
            startWithSignIn={onboardingSignIn}
          />
        )}

        <CallToActionHost
          enabled={tabsValidated && cloudAuthChecked && !showOnboarding}
          signedIn={cloudAuthenticated}
          onSignIn={() => {
            setOnboardingSignIn(true);
            setShowOnboarding(true);
          }}
        />

        <SwipeIndicator gesture={swipeGesture} />
        <SshHostKeyPromptHost />
        <PromptHost />
        <UpdatePromptHost />
        {/* After tab restore, so a link opened at launch is not overwritten by it. */}
        {tabsValidated && <DeepLinkHost />}
        {tunnelAttach && (
          <TunnelSshAttachModal
            tunnelName={tunnelAttach.tunnel.displayName}
            hostName={tunnelAttach.host.displayName}
            zones={tunnelAttach.zones}
            sshKeys={tunnelAttach.sshKeys}
            showSshKeyPicker
            defaultUsername={tunnelAttach.defaultUsername}
            onClose={() => setTunnelAttach(null)}
            onRun={async (params) => {
              const orgId = useUIStore.getState().activeCloudOrgId;
              if (!orgId) throw new Error(gt("Not signed in to an organization"));
              const { cloudTunnelSshAttach } = await import("../lib/cloud-resources");
              return cloudTunnelSshAttach(orgId, {
                tunnel: {
                  accountId: tunnelAttach.tunnel.accountId,
                  pluginId: tunnelAttach.tunnel.pluginId,
                  resourceId: tunnelAttach.tunnel.id,
                },
                host: {
                  accountId: tunnelAttach.host.accountId,
                  pluginId: tunnelAttach.host.pluginId,
                  resourceTypeId: tunnelAttach.host.resourceTypeId,
                  resourceId: tunnelAttach.host.id,
                },
                ...params,
              });
            }}
          />
        )}
      </DndShell>
    </DesktopOrgProviders>
  );
}
