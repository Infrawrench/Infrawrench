import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import { useRouterState } from "@tanstack/react-router";
import { hasPermission } from "@infrawrench/client-core";
import {
  WorkspaceTabsViewport as BaseViewport,
  accountTabTarget,
  dashboardTabTarget,
  environmentDiffTabTarget,
  postureTabTarget,
  costReportsTabTarget,
  costCanvasesTabTarget,
  k8sEfficiencyTabTarget,
  invoicesTabTarget,
  resourceTabTarget,
  workflowsTabTarget,
  vulnerabilitiesTabTarget,
  complianceTabTarget,
  servicesTabTarget,
  IssueFilingProvider,
  lazyPanel,
  useUIStore,
  workspaceTabTargetsEqual,
  type WorkspaceTab,
} from "@infrawrench/ui";
import { createDesktopSettingsApi } from "@/lib/settings-client";
import { DashboardPanel } from "@/routes/dashboard.$dashboardId";
import { AccountPanel } from "@/routes/accounts.$accountId";
import { ResourcePanel } from "@/routes/resource.$accountId.$resourceId";
import {
  getWorkspaceNavigateArgs,
  navigateToWorkspaceTarget,
  settingsTabTarget,
  syncWorkspaceRouteFromPath,
} from "@/lib/workspace-tabs";
import { type CostsClient } from "@infrawrench/ui/cost";
import { type CostReportsClient } from "@infrawrench/ui/cost-reports";
import { type InvoicesClient } from "@infrawrench/ui/invoices";
import {
  type ExtendedSupportClient,
  type OrphansClient,
  type RightsizingClient,
  type SeatsClient,
  type SavingsFindingsClient,
  type SchedulesClient,
} from "@infrawrench/ui";
import { createDesktopCostsClient } from "@/lib/costs-client";
import { createDesktopNetworkFlowReportsClient } from "@/lib/network-flow-reports-client";
import type { NetworkFlowReportsClient } from "@infrawrench/ui";
import { createDesktopCommitmentReportsClient } from "@/lib/commitment-reports-client";
import type { CommitmentReportsClient } from "@infrawrench/ui";
import { createDesktopCostReportsClient } from "@/lib/cost-reports-client";
import { type CostCanvasesClient } from "@infrawrench/ui/cost-canvases";
import { createDesktopCostCanvasesClient } from "@/lib/cost-canvases-client";
import { type KubernetesEfficiencyClient } from "@infrawrench/ui/k8s-efficiency";
import { createDesktopKubernetesEfficiencyClient } from "@/lib/k8s-efficiency-client";
import { createDesktopInvoicesClient } from "@/lib/invoices-client";
import { createDesktopSchedulesClient } from "@/lib/schedules-client";
import { createDesktopOrphansClient } from "@/lib/orphans-client";
import { createDesktopRightsizingClient } from "@/lib/rightsizing-client";
import { createDesktopSeatsClient } from "@/lib/seats-client";
import { createDesktopSavingsFindingsClient } from "@/lib/savings-findings-client";
import { createDesktopExtendedSupportClient } from "@/lib/extended-support-client";
import { createDesktopLogWorkspaceClient } from "@/lib/log-workspace-client";
import { type LogWorkspaceClient } from "@infrawrench/ui";
// Static: the sidebar imports this module for its chat client anyway.
import { CloudChatPanel } from "@/components/CloudChatPanel";
import { DesktopAccountLeakBanner } from "@/components/DesktopAccountLeakBanner";
// Static: the resource detail's Apps view renders the launcher from it.
import { AppWindowPanel } from "./AppsPanels";
import { openExternalUrl } from "../lib/app-shell";

// Each tab kind's panel loads the first time a tab of that kind mounts, not
// with the app: the web rule (#912), kept here so the two viewports stay one
// shape. Shared panels load by their `@infrawrench/ui` module subpath, never
// the barrel, or nothing splits; see `lazyPanel`. The dashboard, account and
// resource panels stay static: they live in route modules the route tree
// imports anyway.
const CostsPanel = lazyPanel(() =>
  import("@infrawrench/ui/cost/CostsPanel").then((m) => m.CostsPanel),
);
const CostReportsPanel = lazyPanel(() =>
  import("@infrawrench/ui/cost-reports/CostReportsPanel").then((m) => m.CostReportsPanel),
);
const CostCanvasesPanel = lazyPanel(() =>
  import("@infrawrench/ui/cost-canvases/CostCanvasesPanel").then((m) => m.CostCanvasesPanel),
);
const KubernetesEfficiencyPanel = lazyPanel(() =>
  import("@infrawrench/ui/k8s-efficiency/KubernetesEfficiencyPanel").then(
    (m) => m.KubernetesEfficiencyPanel,
  ),
);
const InvoicesPanel = lazyPanel(() =>
  import("@infrawrench/ui/invoices/InvoicesPanel").then((m) => m.InvoicesPanel),
);
const LogWorkspacePanel = lazyPanel(() =>
  import("@infrawrench/ui/logs/LogWorkspacePanel").then((m) => m.LogWorkspacePanel),
);
const DesktopWorkflowsPanel = lazyPanel(() =>
  import("@/components/DesktopWorkflowsPanel").then((m) => m.DesktopWorkflowsPanel),
);
const DesktopGraphPanel = lazyPanel(() =>
  import("@/components/DesktopGraphPanel").then((m) => m.DesktopGraphPanel),
);
const DesktopChangesPanel = lazyPanel(() =>
  import("@/components/DesktopChangesPanel").then((m) => m.DesktopChangesPanel),
);
const DesktopExpiryPanel = lazyPanel(() =>
  import("@/components/DesktopExpiryPanel").then((m) => m.DesktopExpiryPanel),
);
const DesktopPosturePanel = lazyPanel(() =>
  import("@/components/DesktopPosturePanel").then((m) => m.DesktopPosturePanel),
);
const DesktopCryptoPanel = lazyPanel(() =>
  import("@/components/DesktopCryptoPanel").then((m) => m.DesktopCryptoPanel),
);
const DesktopVulnerabilitiesPanel = lazyPanel(() =>
  import("@/components/DesktopVulnerabilitiesPanel").then((m) => m.DesktopVulnerabilitiesPanel),
);
const DesktopCompliancePanel = lazyPanel(() =>
  import("@/components/DesktopCompliancePanel").then((m) => m.DesktopCompliancePanel),
);
const DesktopAccessReviewPanel = lazyPanel(() =>
  import("@/components/DesktopAccessReviewPanel").then((m) => m.DesktopAccessReviewPanel),
);
const DesktopOffboardingPanel = lazyPanel(() =>
  import("@/components/DesktopOffboardingPanel").then((m) => m.DesktopOffboardingPanel),
);
const DesktopJitAccessPanel = lazyPanel(() =>
  import("@/components/DesktopJitAccessPanel").then((m) => m.DesktopJitAccessPanel),
);
const DesktopBackupsPanel = lazyPanel(() =>
  import("@/components/DesktopBackupsPanel").then((m) => m.DesktopBackupsPanel),
);
const DesktopHomePanel = lazyPanel(() =>
  import("@/components/DesktopHomePanel").then((m) => m.DesktopHomePanel),
);
const DesktopWallboardPanel = lazyPanel(() =>
  import("@/components/DesktopWallboardPanel").then((m) => m.DesktopWallboardPanel),
);
const DesktopCalendarPanel = lazyPanel(() =>
  import("@/components/DesktopCalendarPanel").then((m) => m.DesktopCalendarPanel),
);
const DesktopRunbooksPanel = lazyPanel(() =>
  import("@/components/DesktopRunbooksPanel").then((m) => m.DesktopRunbooksPanel),
);
const DesktopQueryMonitorsPanel = lazyPanel(() =>
  import("@/components/DesktopQueryMonitorsPanel").then((m) => m.DesktopQueryMonitorsPanel),
);
const DesktopDnsPanel = lazyPanel(() =>
  import("@/components/DesktopDnsPanel").then((m) => m.DesktopDnsPanel),
);
const DesktopIacPanel = lazyPanel(() =>
  import("@/components/DesktopIacPanel").then((m) => m.DesktopIacPanel),
);
const DesktopEnvironmentDiffPanel = lazyPanel(() =>
  import("@/components/DesktopEnvironmentDiffPanel").then((m) => m.DesktopEnvironmentDiffPanel),
);
const DesktopMetricAlertsPanel = lazyPanel(() =>
  import("@/components/DesktopMetricAlertsPanel").then((m) => m.DesktopMetricAlertsPanel),
);
const DesktopProbesPanel = lazyPanel(() =>
  import("@/components/DesktopProbesPanel").then((m) => m.DesktopProbesPanel),
);
const DesktopHeartbeatsPanel = lazyPanel(() =>
  import("@/components/DesktopHeartbeatsPanel").then((m) => m.DesktopHeartbeatsPanel),
);
const DesktopEnvFilesPanel = lazyPanel(() =>
  import("@/components/DesktopEnvFilesPanel").then((m) => m.DesktopEnvFilesPanel),
);
const DesktopStatusPagesPanel = lazyPanel(() =>
  import("@/components/DesktopStatusPagesPanel").then((m) => m.DesktopStatusPagesPanel),
);
const DesktopQuotasPanel = lazyPanel(() =>
  import("@/components/DesktopQuotasPanel").then((m) => m.DesktopQuotasPanel),
);
const DesktopPriceCatalogPanel = lazyPanel(() =>
  import("@/components/DesktopPriceCatalogPanel").then((m) => m.DesktopPriceCatalogPanel),
);
const DesktopMigrationEstimatesPanel = lazyPanel(() =>
  import("@/components/DesktopMigrationEstimatesPanel").then(
    (m) => m.DesktopMigrationEstimatesPanel,
  ),
);
const DesktopIncidentsPanel = lazyPanel(() =>
  import("@/components/DesktopIncidentsPanel").then((m) => m.DesktopIncidentsPanel),
);
const DesktopSlosPanel = lazyPanel(() =>
  import("@/components/DesktopSlosPanel").then((m) => m.DesktopSlosPanel),
);
const DesktopResourceReportsPanel = lazyPanel(() =>
  import("@/components/DesktopResourceReportsPanel").then((m) => m.DesktopResourceReportsPanel),
);
const DesktopServicesPanel = lazyPanel(() =>
  import("@/components/DesktopServicesPanel").then((m) => m.DesktopServicesPanel),
);
const DesktopDeliveryPanel = lazyPanel(() =>
  import("@/components/DesktopDeliveryPanel").then((m) => m.DesktopDeliveryPanel),
);
const DesktopCiPanel = lazyPanel(() =>
  import("@/components/DesktopCiPanel").then((m) => m.DesktopCiPanel),
);
const DesktopHostingPanel = lazyPanel(() =>
  import("@/components/DesktopHostingPanels").then((m) => m.DesktopHostingPanel),
);
const DesktopProjectPanel = lazyPanel(() =>
  import("@/components/DesktopHostingPanels").then((m) => m.DesktopProjectPanel),
);
const DesktopEnvironmentsPanel = lazyPanel(() =>
  import("@/components/DesktopEnvironmentsPanel").then((m) => m.DesktopEnvironmentsPanel),
);
const DesktopSshFanoutPanel = lazyPanel(() =>
  import("@/components/DesktopSshFanoutPanel").then((m) => m.DesktopSshFanoutPanel),
);
const DesktopSettingsPanel = lazyPanel(() =>
  import("@/components/DesktopSettingsPanel").then((m) => m.DesktopSettingsPanel),
);
const DesktopAgentsPanel = lazyPanel(() =>
  import("@/components/DesktopAgentsPanel").then((m) => m.DesktopAgentsPanel),
);

let costsClient: CostsClient | null = null;
function getCostsClient(): CostsClient {
  if (!costsClient) costsClient = createDesktopCostsClient();
  return costsClient;
}

let commitmentReportsClient: CommitmentReportsClient | null = null;
function getCommitmentReportsClient(): CommitmentReportsClient {
  if (!commitmentReportsClient) commitmentReportsClient = createDesktopCommitmentReportsClient();
  return commitmentReportsClient;
}

let networkFlowReportsClient: NetworkFlowReportsClient | null = null;
function getNetworkFlowReportsClient(): NetworkFlowReportsClient {
  if (!networkFlowReportsClient) {
    networkFlowReportsClient = createDesktopNetworkFlowReportsClient();
  }
  return networkFlowReportsClient;
}

let costReportsClient: CostReportsClient | null = null;
function getCostReportsClient(): CostReportsClient {
  if (!costReportsClient) costReportsClient = createDesktopCostReportsClient();
  return costReportsClient;
}

const k8sEfficiencyClients = new Map<string, KubernetesEfficiencyClient>();
function getKubernetesEfficiencyClient(orgId: string): KubernetesEfficiencyClient {
  let client = k8sEfficiencyClients.get(orgId);
  if (!client) {
    client = createDesktopKubernetesEfficiencyClient(orgId);
    k8sEfficiencyClients.set(orgId, client);
  }
  return client;
}

const costCanvasesClients = new Map<string, CostCanvasesClient>();
function getCostCanvasesClient(orgId: string): CostCanvasesClient {
  let client = costCanvasesClients.get(orgId);
  if (!client) {
    client = createDesktopCostCanvasesClient(orgId);
    costCanvasesClients.set(orgId, client);
  }
  return client;
}

let invoicesClient: InvoicesClient | null = null;
function getInvoicesClient(): InvoicesClient {
  if (!invoicesClient) invoicesClient = createDesktopInvoicesClient();
  return invoicesClient;
}

let orphansClient: OrphansClient | null = null;
let cloudOrphansClient: OrphansClient | null = null;
/** Cloud mode adds the idle-rule tuning; local mode has no poller to tune. */
function getOrphansClient(cloud: boolean): OrphansClient {
  if (cloud) {
    if (!cloudOrphansClient)
      cloudOrphansClient = createDesktopOrphansClient({ withIdleRules: true });
    return cloudOrphansClient;
  }
  if (!orphansClient) orphansClient = createDesktopOrphansClient();
  return orphansClient;
}

let schedulesClient: SchedulesClient | null = null;
function getSchedulesClient(): SchedulesClient {
  if (!schedulesClient) schedulesClient = createDesktopSchedulesClient();
  return schedulesClient;
}

let extendedSupportClient: ExtendedSupportClient | null = null;
function getExtendedSupportClient(): ExtendedSupportClient {
  if (!extendedSupportClient) extendedSupportClient = createDesktopExtendedSupportClient();
  return extendedSupportClient;
}

let seatsClient: SeatsClient | null = null;
function getSeatsClient(): SeatsClient {
  if (!seatsClient) seatsClient = createDesktopSeatsClient();
  return seatsClient;
}

let savingsFindingsClient: SavingsFindingsClient | null = null;
function getSavingsFindingsClient(): SavingsFindingsClient {
  if (!savingsFindingsClient) savingsFindingsClient = createDesktopSavingsFindingsClient();
  return savingsFindingsClient;
}

let rightsizingClient: RightsizingClient | null = null;
function getRightsizingClient(): RightsizingClient {
  if (!rightsizingClient) rightsizingClient = createDesktopRightsizingClient();
  return rightsizingClient;
}

// Keyed by mode (org id or "local"): cloud and local clients differ in both
// transports and saved-query availability, and the panel remounts on switch.
const logWorkspaceClients = new Map<string, LogWorkspaceClient>();
function getLogWorkspaceClient(activeCloudOrgId: string | null): LogWorkspaceClient {
  const key = activeCloudOrgId ?? "local";
  let client = logWorkspaceClients.get(key);
  if (!client) {
    client = createDesktopLogWorkspaceClient(activeCloudOrgId);
    logWorkspaceClients.set(key, client);
  }
  return client;
}

// Desktop-side glue between WorkspaceTabsViewport (in @infrawrench/ui) and the
// per-kind panel components. Each open tab is rendered once and kept mounted
// across tab switches: see WorkspaceTabsViewport for the rendering rules.
export function DesktopWorkspaceTabsViewport() {
  const gt = useGT();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const hash = useRouterState({ select: (s) => s.location.hash });
  // Under hash history the query string lives inside the hash fragment, so
  // window.location.search is always empty: read it from router state.
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const tabsHydrated = useUIStore((s) => s.tabsHydrated);
  const activeCloudOrgId = useUIStore((s) => s.activeCloudOrgId);

  // The URL is a "tab URL" when syncWorkspaceRouteFromPath returns a target.
  // On non-tab routes (index) we hide all tab panels so the route's
  // <Outlet/> renders alone: tabs stay mounted in the DOM.
  const showActive = syncWorkspaceRouteFromPath(pathname, hash, searchStr) !== null;

  // Direct URL navigation (deep link, browser back/forward) needs to add the
  // matching tab to the workspace if it isn't already open.
  useEffect(() => {
    if (!tabsHydrated) return;
    const target = syncWorkspaceRouteFromPath(pathname, hash, searchStr);
    if (!target) return;
    const { workspaceTabs: latestTabs } = useUIStore.getState();
    if (latestTabs.some((tab) => workspaceTabTargetsEqual(tab.target, target))) return;
    useUIStore.getState().syncWorkspaceRoute(target);
  }, [tabsHydrated, pathname, hash, searchStr]);

  return (
    <IssueFiling orgId={activeCloudOrgId}>
      <BaseViewport
        showActive={showActive}
        renderTabPanel={(tab) => renderPanel(tab, navigate, activeCloudOrgId, gt)}
      />
    </IssueFiling>
  );
}

/**
 * Bind the shared issue-filing provider (Jira and Linear) to the desktop's
 * cloud transport, so the Costs, Savings, and Posture tabs offer to file a
 * finding exactly as web does.
 *
 * Local (non-cloud) mode has no org and no cloud credentials, so it renders
 * the children bare: the filing context is then absent and every button
 * resolves to nothing, which is the correct answer rather than a control that
 * could only fail.
 *
 * Requests go over the same settings client the settings sections use;
 * `/jira` and `/linear` are in the cloud transport's Settings allowlist
 * (electron/cloud-allowlist.ts).
 */
function IssueFiling({ orgId, children }: { orgId: string | null; children: ReactNode }) {
  const api = useMemo(() => createDesktopSettingsApi(), []);
  const [permissions, setPermissions] = useState<readonly string[]>([]);

  useEffect(() => {
    if (!orgId) {
      setPermissions([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const me = await api.get<{ permissions: string[] }>(`/api/org/${orgId}/team/me`);
        if (!cancelled) setPermissions(me.permissions);
      } catch {
        if (!cancelled) setPermissions([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, orgId]);

  if (!orgId) return <>{children}</>;

  return (
    <IssueFilingProvider
      orgId={orgId}
      api={api}
      canReadJira={hasPermission(permissions, "jira:read")}
      canFileJira={hasPermission(permissions, "jira:write")}
      canReadLinear={hasPermission(permissions, "linear:read")}
      canFileLinear={hasPermission(permissions, "linear:write")}
      canReadGithub={hasPermission(permissions, "github-issues:read")}
      canFileGithub={hasPermission(permissions, "github-issues:write")}
      openExternal={(url) => void openExternalUrl(url)}
    >
      {children}
    </IssueFilingProvider>
  );
}

function renderPanel(
  tab: WorkspaceTab,
  navigate: ReturnType<typeof useNavigate>,
  activeCloudOrgId: string | null,
  gt: ReturnType<typeof useGT>,
) {
  const t = tab.target;
  switch (t.kind) {
    case "dashboard":
      return <DashboardPanel dashboardId={t.dashboardId} />;
    case "account":
      return (
        <div className="flex h-full min-h-0 flex-col">
          <DesktopAccountLeakBanner
            accountId={t.accountId}
            onReview={() => void navigate(getWorkspaceNavigateArgs(postureTabTarget()))}
          />
          <div className="min-h-0 flex-1">
            <AccountPanel accountId={t.accountId} />
          </div>
        </div>
      );
    case "agents":
      return <DesktopAgentsPanel navigate={(args) => void navigate(args)} />;
    case "workflows":
      return <DesktopWorkflowsPanel workflowId={t.workflowId} />;
    case "costs":
      return (
        <CostsPanel
          // Keyed by org so switching org refetches rather than showing the
          // previous org's budgets and flagged resources.
          key={activeCloudOrgId ?? "local"}
          client={getCostsClient()}
          // Cloud-only: reports read the server's network-flow store.
          networkFlowReports={activeCloudOrgId ? getNetworkFlowReportsClient() : undefined}
          // Cloud-only: reports read server-side cost rows and the inventory.
          commitmentReports={activeCloudOrgId ? getCommitmentReportsClient() : undefined}
          // Always the system browser: a provider's top-up page is a billing
          // flow and has no business inside the app shell.
          onOpenExternal={(url) => void openExternalUrl(url)}
          onOpenDashboard={(dashboardId) =>
            void navigate(getWorkspaceNavigateArgs(dashboardTabTarget(dashboardId)))
          }
          // Available in both modes: the orphan rules are declarative and the
          // scan runs over stored state, so local mode classifies this
          // machine's workspace (without cost annotation) rather than
          // dropping the section. The client picks the store: see
          // lib/orphans-client.ts.
          orphans={getOrphansClient(Boolean(activeCloudOrgId))}
          // Cloud-only: the percentiles live in the cloud metrics warehouse
          // and the size catalogs need the org's credentials, so local mode
          // omits the section entirely (the schedules rule).
          rightsizing={activeCloudOrgId ? getRightsizingClient() : undefined}
          onOpenOversizedResource={(r, accountId) => {
            if (!r.id) return;
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(accountId, r.id, r.pluginId, r.resourceTypeId),
              ),
            );
          }}
          // Both modes: support calendars are declarations over stored
          // versions. Local mode is list price only (no billing read).
          extendedSupport={getExtendedSupportClient()}
          onOpenExtendedSupportResource={(f) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(f.accountId, f.resourceId, f.pluginId, f.resourceTypeId),
              ),
            )
          }
          // Cloud-only: the rows live server-side and the cloud poller runs
          // the transitions, so local mode omits the section entirely.
          seats={activeCloudOrgId ? getSeatsClient() : undefined}
          // Cloud-only: statuses, detected dates and saved views are kept
          // server-side.
          findings={activeCloudOrgId ? getSavingsFindingsClient() : undefined}
          onOpenFindingResource={(f) => {
            if (!f.resourceId || !f.accountId || !f.pluginId || !f.resourceTypeId) return;
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(f.accountId, f.resourceId, f.pluginId, f.resourceTypeId),
              ),
            );
          }}
          schedules={activeCloudOrgId ? getSchedulesClient() : undefined}
          onOpenScheduledResource={(s) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(s.accountId, s.resourceId, s.pluginId, s.resourceTypeId),
              ),
            )
          }
          onOpenResource={(r, accountId) => {
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(accountId, r.id, r.pluginId, r.resourceTypeId),
              ),
            );
          }}
          // An anomaly's driving resource, and the report its breakdown saves.
          onOpenAnomalyResource={(r) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(r.accountId, r.id, r.pluginId, r.resourceTypeId),
              ),
            )
          }
          onOpenCostReport={(reportId) =>
            void navigate(getWorkspaceNavigateArgs(costReportsTabTarget(reportId)))
          }
        />
      );
    case "cost-reports":
      // Cloud-only, like Costs: reports are org rows over server-collected
      // spend, so local mode has neither the store nor the data. The tile is
      // hidden without an org; this guard covers a restored tab.
      return activeCloudOrgId ? (
        <CostReportsPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's reports.
          key={activeCloudOrgId}
          client={getCostReportsClient()}
          reportId={t.reportId}
          // The URL owns which report is open, so navigating is what records it
          // on the tab and brings it back on reactivation.
          onSelectReport={(reportId) =>
            void navigate(getWorkspaceNavigateArgs(costReportsTabTarget(reportId)))
          }
          onOpenDashboard={(dashboardId) =>
            void navigate(getWorkspaceNavigateArgs(dashboardTabTarget(dashboardId)))
          }
        />
      ) : (
        <div className="h-full flex items-center justify-center px-8 text-center text-sm text-on-surface-faint">
          {gt(
            "Cost reports live in Infrawrench Cloud. Sign in and pick an organization to see them.",
          )}
        </div>
      );
    case "cost-canvases":
      // Cloud-only, like Cost reports: a canvas is an org row over
      // server-collected spend, built by the cloud chat agent.
      return activeCloudOrgId ? (
        <CostCanvasesPanel
          key={activeCloudOrgId}
          client={getCostCanvasesClient(activeCloudOrgId)}
          canvasId={t.canvasId}
          onSelectCanvas={(canvasId) =>
            void navigate(getWorkspaceNavigateArgs(costCanvasesTabTarget(canvasId)))
          }
          onOpenDashboard={(dashboardId) =>
            void navigate(getWorkspaceNavigateArgs(dashboardTabTarget(dashboardId)))
          }
        />
      ) : (
        <div className="h-full flex items-center justify-center px-8 text-center text-sm text-on-surface-faint">
          {gt("Canvases live in Infrawrench Cloud. Sign in and pick an organization to see them.")}
        </div>
      );
    case "k8s-efficiency":
      // Cloud-only, like Cost reports: the report reads server-collected
      // Kubernetes cost rows.
      return activeCloudOrgId ? (
        <KubernetesEfficiencyPanel
          key={activeCloudOrgId}
          client={getKubernetesEfficiencyClient(activeCloudOrgId)}
          reportId={t.reportId}
          onSelectReport={(reportId) =>
            void navigate(getWorkspaceNavigateArgs(k8sEfficiencyTabTarget(reportId)))
          }
        />
      ) : (
        <div className="h-full flex items-center justify-center px-8 text-center text-sm text-on-surface-faint">
          {gt(
            "Kubernetes efficiency reports live in Infrawrench Cloud. Sign in and pick an organization to see them.",
          )}
        </div>
      );
    case "invoices":
      // Cloud-only, like Costs and Cost reports: an invoice bills for spend
      // collected server-side, so local mode has neither the customers nor the
      // data. The tile is hidden without an org; this guard covers a restored
      // tab.
      return activeCloudOrgId ? (
        <InvoicesPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's customers.
          key={activeCloudOrgId}
          client={getInvoicesClient()}
          invoiceId={t.invoiceId}
          // The URL owns which invoice is open, so navigating is what records it
          // on the tab and brings it back on reactivation.
          onSelectInvoice={(invoiceId) =>
            void navigate(getWorkspaceNavigateArgs(invoicesTabTarget(invoiceId)))
          }
        />
      ) : (
        <div className="h-full flex items-center justify-center px-8 text-center text-sm text-on-surface-faint">
          {gt("Invoices live in Infrawrench Cloud. Sign in and pick an organization to see them.")}
        </div>
      );
    case "graph":
      return (
        <DesktopGraphPanel
          openResource={(node) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(node.accountId, node.id, node.pluginId, node.resourceTypeId),
              ),
            )
          }
        />
      );
    case "logs":
      return (
        <LogWorkspacePanel
          // Keyed by mode so switching org (or dropping to local) remounts
          // and re-discovers streams rather than tailing the previous set.
          key={activeCloudOrgId ?? "local"}
          client={getLogWorkspaceClient(activeCloudOrgId)}
          onOpenResource={(selector) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  selector.accountId,
                  selector.resourceId,
                  selector.pluginId,
                  selector.resourceTypeId,
                ),
              ),
            )
          }
        />
      );
    case "changes":
      return <DesktopChangesPanel />;
    case "expiring":
      return (
        <DesktopExpiryPanel
          // Keyed by mode so switching org (or dropping to local) remounts
          // and refetches rather than showing the previous mode's deadlines.
          key={activeCloudOrgId ?? "local"}
          openResource={(item) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  item.accountId,
                  item.resourceId,
                  item.pluginId,
                  item.resourceTypeId,
                ),
              ),
            )
          }
        />
      );
    case "crypto":
      return (
        <DesktopCryptoPanel
          // Keyed by mode so switching org (or dropping to local) remounts
          // and refetches rather than showing the previous mode's inventory.
          key={activeCloudOrgId ?? "local"}
          openResource={(resource) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  resource.accountId,
                  resource.resourceId,
                  resource.pluginId,
                  resource.resourceTypeId,
                ),
              ),
            )
          }
        />
      );
    case "posture":
      return (
        <DesktopPosturePanel
          // Keyed by mode so switching org (or dropping to local) remounts
          // and refetches rather than showing the previous mode's findings.
          key={activeCloudOrgId ?? "local"}
          openAccount={(accountId) =>
            void navigate(getWorkspaceNavigateArgs(accountTabTarget(accountId)))
          }
          openVulnerabilities={() =>
            void navigate(getWorkspaceNavigateArgs(vulnerabilitiesTabTarget()))
          }
          openResource={(finding) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  finding.accountId,
                  finding.resourceId,
                  finding.pluginId,
                  finding.resourceTypeId,
                ),
              ),
            )
          }
        />
      );
    case "vulnerabilities":
      return (
        <DesktopVulnerabilitiesPanel
          // Keyed by mode so switching org (or dropping to local) remounts.
          key={activeCloudOrgId ?? "local"}
          openPosture={() => void navigate(getWorkspaceNavigateArgs(postureTabTarget()))}
          openResource={(resource) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  resource.accountId,
                  resource.resourceId,
                  resource.pluginId,
                  resource.resourceTypeId,
                ),
              ),
            )
          }
          openService={(serviceId) =>
            void navigate(getWorkspaceNavigateArgs(servicesTabTarget(serviceId)))
          }
        />
      );
    case "compliance":
      return (
        <DesktopCompliancePanel
          // Keyed by mode so switching org (or dropping to local) remounts.
          key={activeCloudOrgId ?? "local"}
          framework={t.framework}
          // The URL owns which framework is open, the SLOs rule.
          onFrameworkChange={(framework) =>
            void navigate(getWorkspaceNavigateArgs(complianceTabTarget(framework)))
          }
        />
      );
    case "jit-access":
      return (
        <DesktopJitAccessPanel
          // Keyed by org so switching org remounts and refetches.
          key={activeCloudOrgId ?? "local"}
          openPolicies={() =>
            void navigate(getWorkspaceNavigateArgs(settingsTabTarget("jit-access")))
          }
        />
      );
    case "access-review":
      return (
        <DesktopAccessReviewPanel
          // Keyed by mode so switching org (or dropping to local) remounts
          // and refetches rather than showing the previous org's principals.
          key={activeCloudOrgId ?? "local"}
          openResource={(principal) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  principal.accountId,
                  principal.resourceId,
                  principal.pluginId,
                  principal.resourceTypeId,
                ),
              ),
            )
          }
        />
      );
    case "home":
      return (
        <DesktopHomePanel
          // Keyed by mode so switching org (or dropping to local) remounts.
          key={activeCloudOrgId ?? "local"}
          productId={t.productId}
        />
      );
    case "wallboard":
      return (
        <DesktopWallboardPanel
          // Keyed by mode so switching org (or dropping to local) remounts.
          key={activeCloudOrgId ?? "local"}
        />
      );
    case "calendar":
      return (
        <DesktopCalendarPanel
          // Keyed by mode so switching org (or dropping to local) remounts and
          // refetches rather than showing the previous org's month.
          key={activeCloudOrgId ?? "local"}
        />
      );
    case "runbooks":
      return (
        <DesktopRunbooksPanel
          // Keyed by mode so switching org (or dropping to local) remounts and
          // refetches rather than showing the previous org's procedures.
          key={activeCloudOrgId ?? "local"}
          openWorkflow={(workflowId) =>
            void navigate(getWorkspaceNavigateArgs(workflowsTabTarget(workflowId)))
          }
        />
      );
    case "query-monitors":
      return (
        <DesktopQueryMonitorsPanel
          // Keyed by mode so switching org (or dropping to local) remounts.
          key={activeCloudOrgId ?? "local"}
        />
      );
    case "backups":
      return (
        <DesktopBackupsPanel
          // Keyed by mode so switching org (or dropping to local) remounts and
          // refetches rather than showing the previous org's coverage.
          key={activeCloudOrgId ?? "local"}
          openResource={(target) =>
            void navigate(
              getWorkspaceNavigateArgs(resourceTabTarget(target.accountId, target.resourceId)),
            )
          }
        />
      );
    case "dns":
      return (
        <DesktopDnsPanel
          // Keyed by mode so switching org (or dropping to local) remounts
          // and refetches rather than showing the previous mode's zones.
          key={activeCloudOrgId ?? "local"}
          openRecord={(record) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  record.accountId,
                  record.resourceId,
                  record.pluginId,
                  record.resourceTypeId,
                ),
              ),
            )
          }
          openZone={(zone) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  zone.accountId,
                  zone.resourceId,
                  zone.pluginId,
                  zone.resourceTypeId,
                ),
              ),
            )
          }
        />
      );
    case "iac":
      return <DesktopIacPanel key={activeCloudOrgId ?? "local"} />;
    case "environment-diff":
      return (
        <DesktopEnvironmentDiffPanel
          // Keyed by mode so switching org (or dropping to local) remounts and
          // recompares rather than showing the previous mode's accounts.
          key={activeCloudOrgId ?? "local"}
          a={t.a}
          b={t.b}
          // Record the pair on the tab and in the URL, so the comparison
          // survives a restart. `replace` keeps the back button from stepping
          // through every dropdown change.
          onSelectionChange={(selection) =>
            void navigateToWorkspaceTarget(
              navigate,
              environmentDiffTabTarget(selection.a, selection.b),
              { replace: true },
            )
          }
          openResource={(target) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  target.accountId,
                  target.resourceId,
                  target.pluginId,
                  target.resourceTypeId,
                ),
              ),
            )
          }
        />
      );
    case "environments":
      return (
        <DesktopEnvironmentsPanel
          openResource={(target) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  target.accountId,
                  target.resourceId,
                  target.pluginId,
                  target.resourceTypeId,
                ),
              ),
            )
          }
        />
      );
    case "ssh-fanout":
      return <DesktopSshFanoutPanel />;
    case "metric-alerts":
      return <DesktopMetricAlertsPanel />;
    case "probes":
      return <DesktopProbesPanel />;
    case "heartbeats":
      return <DesktopHeartbeatsPanel />;
    case "env-files":
      return <DesktopEnvFilesPanel />;
    case "status-pages":
      return <DesktopStatusPagesPanel />;
    case "quotas":
      return <DesktopQuotasPanel />;
    case "price-catalog":
      return <DesktopPriceCatalogPanel />;
    case "migration-estimates":
      return <DesktopMigrationEstimatesPanel estimateId={t.estimateId} />;
    case "incidents":
      return <DesktopIncidentsPanel incidentId={t.incidentId} />;
    case "offboarding":
      return <DesktopOffboardingPanel offboardingId={t.offboardingId} />;
    case "slos":
      return <DesktopSlosPanel sloId={t.sloId} />;
    case "resource-reports":
      return <DesktopResourceReportsPanel reportId={t.reportId} />;
    case "services":
      return <DesktopServicesPanel serviceId={t.serviceId} view={t.view} />;
    case "delivery":
      return <DesktopDeliveryPanel />;
    case "ci":
      return <DesktopCiPanel runId={t.runId} />;
    case "hosting":
      return <DesktopHostingPanel />;
    case "project":
      return <DesktopProjectPanel projectId={t.projectId} environmentId={t.environmentId} />;
    case "settings":
      return <DesktopSettingsPanel section={t.section ?? ""} />;
    case "chat":
      return <CloudChatPanel conversationId={t.conversationId} />;
    case "linux-app":
      return (
        // Joins the session the host's Apps tab opened; it has no key of its
        // own, which is why closing that tab ends the windows with it.
        <AppWindowPanel
          accountId={t.accountId}
          resourceId={t.resourceId}
          windowId={t.windowId}
          tabId={tab.id}
        />
      );
    case "resource":
      return (
        <ResourcePanel
          accountId={t.accountId}
          resourceId={t.resourceId}
          peerPlugin={t.pluginId}
          peerType={t.resourceTypeId}
          peerParent={t.parentResourceId}
          view={t.view ?? "details"}
          agentSessionId={t.agentSessionId}
          sshKeyId={t.sshKeyId}
          sshKeyName={t.sshKeyName}
          initialCommand={t.initialCommand}
          initialCwd={t.initialCwd}
        />
      );
  }
}
