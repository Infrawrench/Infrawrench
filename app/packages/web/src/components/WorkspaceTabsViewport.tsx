import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useRouterState } from "@tanstack/react-router";
import {
  WorkspaceTabsViewport as BaseViewport,
  getWorkspaceTabId,
  lazyPanel,
  useUIStore,
  workspaceTabTargetsEqual,
  type WorkspaceTab,
} from "@infrawrench/ui";
import { DashboardPanel } from "@/routes/org.$orgId.dashboard.$dashboardId";
import { AccountPanel } from "@/routes/org.$orgId.accounts.$accountId";
import { ResourcePanel } from "@/routes/org.$orgId.resources.$pluginId.$resourceTypeId.$resourceId";
import {
  getWorkspaceNavigateArgs,
  isRouteHostedTabPanel,
  navigateToWorkspaceTarget,
  syncWorkspaceRouteFromPath,
} from "@/lib/workspace-tabs";
import { type WorkflowClient } from "@infrawrench/ui/workflows";
import { type AgentClient } from "@infrawrench/ui/agents";
import { createWebWorkflowClient } from "@/lib/workflow-client";
import { createWebCostReportsClient, createWebCostsClient } from "@/lib/cost-client";
import { createWebNetworkFlowReportsClient } from "@/lib/network-flow-reports-client";
import type { NetworkFlowReportsClient } from "@infrawrench/ui";
import { createWebCommitmentReportsClient } from "@/lib/commitment-reports-client";
import type { CommitmentReportsClient } from "@infrawrench/ui";
import { createWebInvoicesClient } from "@/lib/invoices-client";
import { type InvoicesClient } from "@infrawrench/ui/invoices";
import { createWebAgentClient } from "@/lib/agent-client";
// Static: ResourceDetailClient renders the Apps launcher from the same module.
import { WebAppWindowPanel } from "./WebAppsPanels";
import { type CostsClient } from "@infrawrench/ui/cost";
import { type CostReportsClient } from "@infrawrench/ui/cost-reports";
import { type CostCanvasesClient } from "@infrawrench/ui/cost-canvases";
import { createWebCostCanvasesClient } from "@/lib/cost-canvases-client";
import { type KubernetesEfficiencyClient } from "@infrawrench/ui/k8s-efficiency";
import { createWebKubernetesEfficiencyClient } from "@/lib/k8s-efficiency-client";
import {
  migrationEstimatesTabTarget,
  costReportsTabTarget,
  resourceReportsTabTarget,
  costCanvasesTabTarget,
  k8sEfficiencyTabTarget,
  incidentsTabTarget,
  offboardingTabTarget,
  slosTabTarget,
  ciTabTarget,
  hostingTabTarget,
  projectTabTarget,
  servicesTabTarget,
  invoicesTabTarget,
  workflowsTabTarget,
} from "@/lib/workspace-tabs";
import {
  accountTabTarget,
  costsTabTarget,
  environmentDiffTabTarget,
  postureTabTarget,
  expiringTabTarget,
  resourceTabTarget,
  settingsTabTarget,
  vulnerabilitiesTabTarget,
  complianceTabTarget,
  type OrphansClient,
  type RightsizingClient,
  type ExtendedSupportClient,
  type SeatsClient,
  type SavingsFindingsClient,
  type SchedulesClient,
} from "@infrawrench/ui";
import { createWebOrphansClient } from "@/lib/orphans-client";
import { createWebRightsizingClient } from "@/lib/rightsizing-client";
import { createWebExtendedSupportClient } from "@/lib/extended-support-client";
import { createWebSeatsClient } from "@/lib/seats-client";
import { createWebSavingsFindingsClient } from "@/lib/savings-findings-client";
import { createWebSchedulesClient } from "@/lib/schedules-client";
import { createWebLogWorkspaceClient } from "@/lib/log-workspace-client";
import { type LogWorkspaceClient } from "@infrawrench/ui";
import { WebAccountLeakBanner } from "./WebAccountLeakBanner";

// Each tab kind's panel downloads the first time a tab of that kind mounts,
// not with the app (#912). Shared panels load by their `@infrawrench/ui`
// module subpath, never the barrel, or nothing splits; see `lazyPanel`. The
// dashboard, account and resource panels stay static: they live in route
// modules the route tree imports anyway.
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
const WebWorkflowsPanel = lazyPanel(() =>
  import("./WebWorkflowsPanel").then((m) => m.WebWorkflowsPanel),
);
const WebAgentsPanel = lazyPanel(() => import("./WebAgentsPanel").then((m) => m.WebAgentsPanel));
const WebChatPanel = lazyPanel(() => import("./WebChatPanel").then((m) => m.WebChatPanel));
const WebGraphPanel = lazyPanel(() => import("./WebGraphPanel").then((m) => m.WebGraphPanel));
const WebChangesPanel = lazyPanel(() => import("./WebChangesPanel").then((m) => m.WebChangesPanel));
const WebExpiryPanel = lazyPanel(() => import("./WebExpiryPanel").then((m) => m.WebExpiryPanel));
const WebPosturePanel = lazyPanel(() => import("./WebPosturePanel").then((m) => m.WebPosturePanel));
const WebCryptoPanel = lazyPanel(() => import("./WebCryptoPanel").then((m) => m.WebCryptoPanel));
const WebVulnerabilitiesPanel = lazyPanel(() =>
  import("./WebVulnerabilitiesPanel").then((m) => m.WebVulnerabilitiesPanel),
);
const WebCompliancePanel = lazyPanel(() =>
  import("./WebCompliancePanel").then((m) => m.WebCompliancePanel),
);
const WebAccessReviewPanel = lazyPanel(() =>
  import("./WebAccessReviewPanel").then((m) => m.WebAccessReviewPanel),
);
const WebJitAccessPanel = lazyPanel(() =>
  import("./WebJitAccessPanel").then((m) => m.WebJitAccessPanel),
);
const WebOffboardingPanel = lazyPanel(() =>
  import("./WebOffboardingPanel").then((m) => m.WebOffboardingPanel),
);
const WebBackupsPanel = lazyPanel(() => import("./WebBackupsPanel").then((m) => m.WebBackupsPanel));
const WebHomePanel = lazyPanel(() => import("./WebHomePanel").then((m) => m.WebHomePanel));
const WebWallboardPanel = lazyPanel(() =>
  import("./WebWallboardPanel").then((m) => m.WebWallboardPanel),
);
const WebCalendarPanel = lazyPanel(() =>
  import("./WebCalendarPanel").then((m) => m.WebCalendarPanel),
);
const WebRunbooksPanel = lazyPanel(() =>
  import("./WebRunbooksPanel").then((m) => m.WebRunbooksPanel),
);
const WebQueryMonitorsPanel = lazyPanel(() =>
  import("./WebQueryMonitorsPanel").then((m) => m.WebQueryMonitorsPanel),
);
const WebDnsPanel = lazyPanel(() => import("./WebDnsPanel").then((m) => m.WebDnsPanel));
const WebIacPanel = lazyPanel(() => import("./WebIacPanel").then((m) => m.WebIacPanel));
const WebEnvironmentDiffPanel = lazyPanel(() =>
  import("./WebEnvironmentDiffPanel").then((m) => m.WebEnvironmentDiffPanel),
);
const WebMetricAlertsPanel = lazyPanel(() =>
  import("./WebMetricAlertsPanel").then((m) => m.WebMetricAlertsPanel),
);
const WebProbesPanel = lazyPanel(() => import("./WebProbesPanel").then((m) => m.WebProbesPanel));
const WebHeartbeatsPanel = lazyPanel(() =>
  import("./WebHeartbeatsPanel").then((m) => m.WebHeartbeatsPanel),
);
const WebEnvFilesPanel = lazyPanel(() =>
  import("./WebEnvFilesPanel").then((m) => m.WebEnvFilesPanel),
);
const WebStatusPagesPanel = lazyPanel(() =>
  import("./WebStatusPagesPanel").then((m) => m.WebStatusPagesPanel),
);
const WebQuotasPanel = lazyPanel(() => import("./WebQuotasPanel").then((m) => m.WebQuotasPanel));
const WebPriceCatalogPanel = lazyPanel(() =>
  import("./WebPriceCatalogPanel").then((m) => m.WebPriceCatalogPanel),
);
const WebMigrationEstimatesPanel = lazyPanel(() =>
  import("./WebMigrationEstimatesPanel").then((m) => m.WebMigrationEstimatesPanel),
);
const WebIncidentsPanel = lazyPanel(() =>
  import("./WebIncidentsPanel").then((m) => m.WebIncidentsPanel),
);
const WebSlosPanel = lazyPanel(() => import("./WebSlosPanel").then((m) => m.WebSlosPanel));
const WebResourceReportsPanel = lazyPanel(() =>
  import("./WebResourceReportsPanel").then((m) => m.WebResourceReportsPanel),
);
const WebServicesPanel = lazyPanel(() =>
  import("./WebServicesPanel").then((m) => m.WebServicesPanel),
);
const WebDeliveryPanel = lazyPanel(() =>
  import("./WebDeliveryPanel").then((m) => m.WebDeliveryPanel),
);
const WebCiPanel = lazyPanel(() => import("./WebCiPanel").then((m) => m.WebCiPanel));
const WebHostingPanel = lazyPanel(() =>
  import("./WebHostingPanels").then((m) => m.WebHostingPanel),
);
const WebProjectPanel = lazyPanel(() =>
  import("./WebHostingPanels").then((m) => m.WebProjectPanel),
);
const WebEnvironmentsPanel = lazyPanel(() =>
  import("./WebEnvironmentsPanel").then((m) => m.WebEnvironmentsPanel),
);
const WebSshFanoutPanel = lazyPanel(() =>
  import("./WebSshFanoutPanel").then((m) => m.WebSshFanoutPanel),
);

interface WebWorkspaceTabsViewportProps {
  orgId: string;
  /**
   * False until the restored tabs have been validated against this org
   * (see the validate-tabs effect in __root.tsx). While false, only the tab
   * matching the current URL mounts: tabs persisted from another org must
   * not mount and fetch ids that don't exist here.
   */
  tabsValidated: boolean;
}

// Web-side glue between WorkspaceTabsViewport (in @infrawrench/ui) and the
// per-kind panel components. Each open tab is rendered once and kept mounted
// across tab switches: see WorkspaceTabsViewport for the rendering rules.
export function WebWorkspaceTabsViewport({ orgId, tabsValidated }: WebWorkspaceTabsViewportProps) {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const hash = useRouterState({ select: (s) => s.location.hash });
  // From the same router snapshot as pathname/hash, never window.location:
  // @tanstack/history flushes history.pushState asynchronously, so the two
  // can disagree mid-navigation and the parse then lands on the wrong target
  // (see the route-sync effect in __root.tsx for the bug that caught).
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const tabsHydrated = useUIStore((s) => s.tabsHydrated);

  // The URL is a "tab URL" when syncWorkspaceRouteFromPath returns a target.
  // On non-tab routes (onboarding) we hide all tab panels so the route's
  // <Outlet/> renders alone: tabs stay mounted in the DOM. Settings is a
  // hybrid: it lives in the tab strip like any other tab, but its content is
  // route-rendered (the section pages are a router subtree), so the viewport
  // steps aside for the <Outlet/> the same way, and hands the Settings tab's
  // panel over to the layout route, which is the element that holds what the
  // tab opens (see isRouteHostedTabPanel).
  const routeTarget = syncWorkspaceRouteFromPath(pathname, hash, searchStr);
  const showActive = routeTarget !== null && routeTarget.kind !== "settings";

  // Direct URL navigation (deep link, browser back/forward) needs to add the
  // matching tab to the workspace if it isn't already open. The viewport
  // itself only renders tabs from the store, so this hook keeps the store
  // in sync with the URL. Compute the target inside the effect so the dep
  // array stays primitive (otherwise the fresh object refires every render).
  useEffect(() => {
    if (!tabsHydrated) return;
    const target = syncWorkspaceRouteFromPath(pathname, hash, searchStr);
    if (!target) return;
    const { workspaceTabs: latestTabs } = useUIStore.getState();
    if (latestTabs.some((tab) => workspaceTabTargetsEqual(tab.target, target))) return;
    useUIStore.getState().syncWorkspaceRoute(target);
  }, [tabsHydrated, pathname, hash, searchStr]);

  return (
    <BaseViewport
      showActive={showActive}
      panelRenderedByHost={(tab: WorkspaceTab) => isRouteHostedTabPanel(routeTarget, tab)}
      {...(tabsValidated
        ? {}
        : {
            shouldMountTab: (tab: WorkspaceTab) =>
              routeTarget !== null && workspaceTabTargetsEqual(tab.target, routeTarget),
          })}
      renderTabPanel={(tab) => renderPanel(tab, orgId, navigate)}
    />
  );
}

// Stable WorkflowClient per org so the panel's effects don't refire each render.
const workflowClients = new Map<string, WorkflowClient>();
const agentClients = new Map<string, AgentClient>();
const costsClients = new Map<string, CostsClient>();
function getWorkflowClient(orgId: string): WorkflowClient {
  let client = workflowClients.get(orgId);
  if (!client) {
    client = createWebWorkflowClient(orgId);
    workflowClients.set(orgId, client);
  }
  return client;
}

function getAgentClient(orgId: string): AgentClient {
  let client = agentClients.get(orgId);
  if (!client) {
    client = createWebAgentClient(orgId);
    agentClients.set(orgId, client);
  }
  return client;
}

function getCostsClient(orgId: string): CostsClient {
  let client = costsClients.get(orgId);
  if (!client) {
    client = createWebCostsClient(orgId);
    costsClients.set(orgId, client);
  }
  return client;
}

const commitmentReportsClients = new Map<string, CommitmentReportsClient>();
function getCommitmentReportsClient(orgId: string): CommitmentReportsClient {
  let client = commitmentReportsClients.get(orgId);
  if (!client) {
    client = createWebCommitmentReportsClient(orgId);
    commitmentReportsClients.set(orgId, client);
  }
  return client;
}

const networkFlowReportsClients = new Map<string, NetworkFlowReportsClient>();
function getNetworkFlowReportsClient(orgId: string): NetworkFlowReportsClient {
  let client = networkFlowReportsClients.get(orgId);
  if (!client) {
    client = createWebNetworkFlowReportsClient(orgId);
    networkFlowReportsClients.set(orgId, client);
  }
  return client;
}

const costReportsClients = new Map<string, CostReportsClient>();
function getCostReportsClient(orgId: string): CostReportsClient {
  let client = costReportsClients.get(orgId);
  if (!client) {
    client = createWebCostReportsClient(orgId);
    costReportsClients.set(orgId, client);
  }
  return client;
}

const costCanvasesClients = new Map<string, CostCanvasesClient>();
function getCostCanvasesClient(orgId: string): CostCanvasesClient {
  let client = costCanvasesClients.get(orgId);
  if (!client) {
    client = createWebCostCanvasesClient(orgId);
    costCanvasesClients.set(orgId, client);
  }
  return client;
}

const k8sEfficiencyClients = new Map<string, KubernetesEfficiencyClient>();
function getKubernetesEfficiencyClient(orgId: string): KubernetesEfficiencyClient {
  let client = k8sEfficiencyClients.get(orgId);
  if (!client) {
    client = createWebKubernetesEfficiencyClient(orgId);
    k8sEfficiencyClients.set(orgId, client);
  }
  return client;
}

const invoicesClients = new Map<string, InvoicesClient>();
function getInvoicesClient(orgId: string): InvoicesClient {
  let client = invoicesClients.get(orgId);
  if (!client) {
    client = createWebInvoicesClient(orgId);
    invoicesClients.set(orgId, client);
  }
  return client;
}

const orphansClients = new Map<string, OrphansClient>();
function getOrphansClient(orgId: string): OrphansClient {
  let client = orphansClients.get(orgId);
  if (!client) {
    client = createWebOrphansClient(orgId);
    orphansClients.set(orgId, client);
  }
  return client;
}

const rightsizingClients = new Map<string, RightsizingClient>();
function getRightsizingClient(orgId: string): RightsizingClient {
  let client = rightsizingClients.get(orgId);
  if (!client) {
    client = createWebRightsizingClient(orgId);
    rightsizingClients.set(orgId, client);
  }
  return client;
}

const extendedSupportClients = new Map<string, ExtendedSupportClient>();
function getExtendedSupportClient(orgId: string): ExtendedSupportClient {
  let client = extendedSupportClients.get(orgId);
  if (!client) {
    client = createWebExtendedSupportClient(orgId);
    extendedSupportClients.set(orgId, client);
  }
  return client;
}

const seatsClients = new Map<string, SeatsClient>();
function getSeatsClient(orgId: string): SeatsClient {
  let client = seatsClients.get(orgId);
  if (!client) {
    client = createWebSeatsClient(orgId);
    seatsClients.set(orgId, client);
  }
  return client;
}

const savingsFindingsClients = new Map<string, SavingsFindingsClient>();
function getSavingsFindingsClient(orgId: string): SavingsFindingsClient {
  let client = savingsFindingsClients.get(orgId);
  if (!client) {
    client = createWebSavingsFindingsClient(orgId);
    savingsFindingsClients.set(orgId, client);
  }
  return client;
}

const schedulesClients = new Map<string, SchedulesClient>();
function getSchedulesClient(orgId: string): SchedulesClient {
  let client = schedulesClients.get(orgId);
  if (!client) {
    client = createWebSchedulesClient(orgId);
    schedulesClients.set(orgId, client);
  }
  return client;
}

const logWorkspaceClients = new Map<string, LogWorkspaceClient>();
function getLogWorkspaceClient(orgId: string): LogWorkspaceClient {
  let client = logWorkspaceClients.get(orgId);
  if (!client) {
    client = createWebLogWorkspaceClient(orgId);
    logWorkspaceClients.set(orgId, client);
  }
  return client;
}

function renderPanel(tab: WorkspaceTab, orgId: string, navigate: ReturnType<typeof useNavigate>) {
  const t = tab.target;
  switch (t.kind) {
    case "dashboard":
      return <DashboardPanel orgId={orgId} dashboardId={t.dashboardId} />;
    case "account":
      return (
        <div className="flex h-full min-h-0 flex-col">
          <WebAccountLeakBanner
            orgId={orgId}
            accountId={t.accountId}
            onReview={() => void navigate(getWorkspaceNavigateArgs(postureTabTarget()))}
          />
          <div className="min-h-0 flex-1">
            <AccountPanel orgId={orgId} accountId={t.accountId} />
          </div>
        </div>
      );
    case "agents":
      return (
        <WebAgentsPanel
          client={getAgentClient(orgId)}
          orgId={orgId}
          openWorkspaceTarget={(target) => void navigate(getWorkspaceNavigateArgs(target))}
        />
      );
    case "workflows":
      return (
        <WebWorkflowsPanel
          client={getWorkflowClient(orgId)}
          orgId={orgId}
          workflowId={t.workflowId}
          // The URL owns which workflow is open: navigating is what records it
          // on the tab, so a reload or a tab switch comes back to it.
          onSelectWorkflow={(workflowId) =>
            void navigate(getWorkspaceNavigateArgs(workflowsTabTarget(workflowId ?? undefined)))
          }
        />
      );
    case "costs":
      return (
        <CostsPanel
          // Keyed by org so switching org remounts the panel and refetches
          // rather than showing the previous org's budgets and flagged
          // resources.
          key={orgId}
          client={getCostsClient(orgId)}
          networkFlowReports={getNetworkFlowReportsClient(orgId)}
          commitmentReports={getCommitmentReportsClient(orgId)}
          onOpenExternal={(url) => window.open(url, "_blank", "noopener,noreferrer")}
          onOpenDashboard={(dashboardId) =>
            void navigate(getWorkspaceNavigateArgs({ kind: "dashboard", dashboardId }))
          }
          orphans={getOrphansClient(orgId)}
          onOpenResource={(r, accountId) => {
            if (!r.id) return;
            void navigate(
              getWorkspaceNavigateArgs({
                kind: "resource",
                accountId,
                resourceId: r.id,
                view: "details",
                pluginId: r.pluginId,
                resourceTypeId: r.resourceTypeId,
              }),
            );
          }}
          rightsizing={getRightsizingClient(orgId)}
          onOpenOversizedResource={(r, accountId) => {
            if (!r.id) return;
            void navigate(
              getWorkspaceNavigateArgs({
                kind: "resource",
                accountId,
                resourceId: r.id,
                view: "details",
                pluginId: r.pluginId,
                resourceTypeId: r.resourceTypeId,
              }),
            );
          }}
          extendedSupport={getExtendedSupportClient(orgId)}
          onOpenExtendedSupportResource={(f) =>
            void navigate(
              getWorkspaceNavigateArgs({
                kind: "resource",
                accountId: f.accountId,
                resourceId: f.resourceId,
                view: "details",
                pluginId: f.pluginId,
                resourceTypeId: f.resourceTypeId,
              }),
            )
          }
          seats={getSeatsClient(orgId)}
          findings={getSavingsFindingsClient(orgId)}
          onOpenFindingResource={(f) => {
            if (!f.resourceId || !f.accountId || !f.pluginId || !f.resourceTypeId) return;
            void navigate(
              getWorkspaceNavigateArgs({
                kind: "resource",
                accountId: f.accountId,
                resourceId: f.resourceId,
                view: "details",
                pluginId: f.pluginId,
                resourceTypeId: f.resourceTypeId,
              }),
            );
          }}
          schedules={getSchedulesClient(orgId)}
          onOpenScheduledResource={(s) =>
            void navigate(
              getWorkspaceNavigateArgs({
                kind: "resource",
                accountId: s.accountId,
                resourceId: s.resourceId,
                view: "details",
                pluginId: s.pluginId,
                resourceTypeId: s.resourceTypeId,
              }),
            )
          }
          // An anomaly's driving resource, and the report its breakdown saves.
          onOpenAnomalyResource={(r) =>
            void navigate(
              getWorkspaceNavigateArgs({
                kind: "resource",
                accountId: r.accountId,
                resourceId: r.id,
                view: "details",
                pluginId: r.pluginId,
                resourceTypeId: r.resourceTypeId,
              }),
            )
          }
          onOpenCostReport={(reportId) =>
            void navigate(getWorkspaceNavigateArgs(costReportsTabTarget(reportId)))
          }
        />
      );
    case "cost-reports":
      return (
        <CostReportsPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's reports.
          key={orgId}
          client={getCostReportsClient(orgId)}
          reportId={t.reportId}
          // The URL owns which report is open: navigating is what records it
          // on the tab, so a reload or a tab switch comes back to it.
          onSelectReport={(reportId) =>
            void navigate(getWorkspaceNavigateArgs(costReportsTabTarget(reportId)))
          }
          onOpenDashboard={(dashboardId) =>
            void navigate(getWorkspaceNavigateArgs({ kind: "dashboard", dashboardId }))
          }
        />
      );
    case "resource-reports":
      return (
        <WebResourceReportsPanel
          key={orgId}
          orgId={orgId}
          reportId={t.reportId}
          // The URL owns which report is open, the cost reports rule.
          onSelectReport={(reportId) =>
            void navigate(getWorkspaceNavigateArgs(resourceReportsTabTarget(reportId ?? undefined)))
          }
          onOpenResource={(ref) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(ref.accountId, ref.resourceId, ref.pluginId, ref.resourceTypeId),
              ),
            )
          }
        />
      );
    case "cost-canvases":
      return (
        <CostCanvasesPanel
          key={orgId}
          client={getCostCanvasesClient(orgId)}
          canvasId={t.canvasId}
          // The URL owns which canvas is open, as for Cost reports.
          onSelectCanvas={(canvasId) =>
            void navigate(getWorkspaceNavigateArgs(costCanvasesTabTarget(canvasId)))
          }
          onOpenDashboard={(dashboardId) =>
            void navigate(getWorkspaceNavigateArgs({ kind: "dashboard", dashboardId }))
          }
        />
      );
    case "k8s-efficiency":
      return (
        <KubernetesEfficiencyPanel
          key={orgId}
          client={getKubernetesEfficiencyClient(orgId)}
          reportId={t.reportId}
          // The URL owns which report is open, as for Cost reports.
          onSelectReport={(reportId) =>
            void navigate(getWorkspaceNavigateArgs(k8sEfficiencyTabTarget(reportId)))
          }
        />
      );
    case "invoices":
      return (
        <InvoicesPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's customers.
          key={orgId}
          client={getInvoicesClient(orgId)}
          invoiceId={t.invoiceId}
          // The URL owns which invoice is open: navigating is what records it
          // on the tab, so a reload or a tab switch comes back to it.
          onSelectInvoice={(invoiceId) =>
            void navigate(getWorkspaceNavigateArgs(invoicesTabTarget(invoiceId)))
          }
        />
      );
    case "graph":
      return (
        <WebGraphPanel
          orgId={orgId}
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
          // Keyed by org so switching org remounts the panel and refetches
          // rather than tailing the previous org's streams.
          key={orgId}
          client={getLogWorkspaceClient(orgId)}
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
      return <WebChangesPanel key={orgId} orgId={orgId} />;
    case "expiring":
      return (
        <WebExpiryPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's deadlines.
          key={orgId}
          orgId={orgId}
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
        <WebCryptoPanel
          // Keyed by org so switching org remounts and refetches.
          key={orgId}
          orgId={orgId}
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
        <WebPosturePanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's findings.
          key={orgId}
          orgId={orgId}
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
        <WebVulnerabilitiesPanel
          // Keyed by org so switching org remounts and refetches.
          key={orgId}
          orgId={orgId}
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
        <WebCompliancePanel
          // Keyed by org so switching org remounts and refetches.
          key={orgId}
          orgId={orgId}
          framework={t.framework}
          // The URL owns which framework is open, the SLOs rule.
          onFrameworkChange={(framework) =>
            void navigate(getWorkspaceNavigateArgs(complianceTabTarget(framework)))
          }
        />
      );
    case "jit-access":
      return (
        <WebJitAccessPanel
          // Keyed by org so switching org remounts and refetches.
          key={orgId}
          orgId={orgId}
          openPolicies={() =>
            void navigate({
              to: "/org/$orgId/settings/jit-access",
              params: { orgId },
            })
          }
        />
      );
    case "offboarding":
      return (
        <WebOffboardingPanel
          key={orgId}
          orgId={orgId}
          offboardingId={t.offboardingId}
          // The URL owns which checklist is open, the incidents rule.
          onSelect={(offboardingId) =>
            void navigate(getWorkspaceNavigateArgs(offboardingTabTarget(offboardingId)))
          }
          openResource={(item) => {
            if (!item.accountId || !item.resourceId) return;
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(
                  item.accountId,
                  item.resourceId,
                  item.pluginId ?? undefined,
                  item.resourceTypeId ?? undefined,
                ),
              ),
            );
          }}
        />
      );
    case "access-review":
      return (
        <WebAccessReviewPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's principals.
          key={orgId}
          orgId={orgId}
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
    case "backups":
      return (
        <WebBackupsPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's coverage.
          key={orgId}
          orgId={orgId}
          openResource={(target) =>
            void navigate(
              getWorkspaceNavigateArgs(resourceTabTarget(target.accountId, target.resourceId)),
            )
          }
        />
      );
    case "home":
      return (
        <WebHomePanel
          // Keyed by org so switching org refetches which tools it has.
          key={orgId}
          orgId={orgId}
          productId={t.productId}
        />
      );
    case "wallboard":
      return (
        <WebWallboardPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's wall.
          key={orgId}
          orgId={orgId}
        />
      );
    case "calendar":
      return (
        <WebCalendarPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's month.
          key={orgId}
          orgId={orgId}
          openResource={(target) =>
            void navigate(
              getWorkspaceNavigateArgs(resourceTabTarget(target.accountId, target.resourceId)),
            )
          }
          openTab={(tab) =>
            void navigate(
              getWorkspaceNavigateArgs(
                tab === "expiring"
                  ? expiringTabTarget()
                  : tab === "incidents"
                    ? incidentsTabTarget()
                    : tab === "workflows"
                      ? workflowsTabTarget()
                      : tab === "costs"
                        ? costsTabTarget()
                        : // The only remaining destination is Settings, and the
                          // freeze editor lives in its Change Freezes section.
                          settingsTabTarget("freezes"),
              ),
            )
          }
        />
      );
    case "runbooks":
      return (
        <WebRunbooksPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's procedures.
          key={orgId}
          orgId={orgId}
          openWorkflow={(workflowId) =>
            void navigate(getWorkspaceNavigateArgs(workflowsTabTarget(workflowId)))
          }
        />
      );
    case "query-monitors":
      return (
        <WebQueryMonitorsPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's monitors.
          key={orgId}
          orgId={orgId}
        />
      );
    case "dns":
      return (
        <WebDnsPanel
          // Keyed by org so switching org remounts and refetches rather than
          // showing the previous org's zones.
          key={orgId}
          orgId={orgId}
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
      return <WebIacPanel key={orgId} orgId={orgId} />;
    case "environment-diff":
      return (
        <WebEnvironmentDiffPanel
          // Keyed by org so switching org remounts and refetches rather than
          // comparing this org's accounts against the previous one's ids.
          key={orgId}
          orgId={orgId}
          a={t.a}
          b={t.b}
          // Record the pair on the tab and in the URL, so the comparison
          // survives a reload and can be shared as a link. `replace` keeps the
          // back button from stepping through every dropdown change.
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
        <WebEnvironmentsPanel
          key={orgId}
          orgId={orgId}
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
      return <WebSshFanoutPanel key={orgId} orgId={orgId} />;
    case "metric-alerts":
      return <WebMetricAlertsPanel key={orgId} orgId={orgId} />;
    case "probes":
      return <WebProbesPanel key={orgId} orgId={orgId} />;
    case "heartbeats":
      return <WebHeartbeatsPanel key={orgId} orgId={orgId} />;
    case "env-files":
      return <WebEnvFilesPanel key={orgId} orgId={orgId} />;
    case "status-pages":
      return <WebStatusPagesPanel key={orgId} orgId={orgId} />;
    case "quotas":
      return <WebQuotasPanel key={orgId} orgId={orgId} />;
    case "price-catalog":
      return <WebPriceCatalogPanel key={orgId} orgId={orgId} />;
    case "migration-estimates":
      return (
        <WebMigrationEstimatesPanel
          key={orgId}
          orgId={orgId}
          estimateId={t.estimateId}
          // The URL owns which estimate is open, the resource reports rule.
          onSelectEstimate={(estimateId) =>
            void navigate(
              getWorkspaceNavigateArgs(migrationEstimatesTabTarget(estimateId ?? undefined)),
            )
          }
          onOpenResource={(ref) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(ref.accountId, ref.resourceId, ref.pluginId, ref.resourceTypeId),
              ),
            )
          }
          onOpenServices={() => void navigate(getWorkspaceNavigateArgs(servicesTabTarget()))}
          onOpenResourceReports={() =>
            void navigate(getWorkspaceNavigateArgs(resourceReportsTabTarget()))
          }
        />
      );
    case "incidents":
      return (
        <WebIncidentsPanel
          key={orgId}
          orgId={orgId}
          incidentId={t.incidentId}
          // The URL owns which incident is open: navigating is what records it
          // on the tab, so a reload or a tab switch comes back to it.
          onSelectIncident={(incidentId) =>
            void navigate(getWorkspaceNavigateArgs(incidentsTabTarget(incidentId ?? undefined)))
          }
        />
      );
    case "slos":
      return (
        <WebSlosPanel
          key={orgId}
          orgId={orgId}
          sloId={t.sloId}
          // The URL owns which SLO is open, the incidents rule.
          onSelectSlo={(sloId) =>
            void navigate(getWorkspaceNavigateArgs(slosTabTarget(sloId ?? undefined)))
          }
        />
      );
    case "services":
      return (
        <WebServicesPanel
          key={orgId}
          orgId={orgId}
          serviceId={t.serviceId}
          view={t.view}
          // The URL owns where the panel is, the SLOs rule.
          onNavigate={(next) =>
            void navigate(getWorkspaceNavigateArgs(servicesTabTarget(next.serviceId, next.view)))
          }
          onOpenResource={(ref) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(ref.accountId, ref.resourceId, ref.pluginId, ref.resourceTypeId),
              ),
            )
          }
        />
      );
    case "delivery":
      return <WebDeliveryPanel key={orgId} orgId={orgId} />;
    case "ci":
      return (
        <WebCiPanel
          key={orgId}
          orgId={orgId}
          runId={t.runId}
          // The URL owns which run is open, the SLOs rule.
          onSelectRun={(runId) =>
            void navigate(getWorkspaceNavigateArgs(ciTabTarget(runId ?? undefined)))
          }
        />
      );
    case "hosting":
      return (
        <WebHostingPanel
          key={orgId}
          orgId={orgId}
          onOpenProject={(projectId) =>
            void navigate(getWorkspaceNavigateArgs(projectTabTarget(projectId)))
          }
        />
      );
    case "project":
      return (
        <WebProjectPanel
          key={`${orgId}:${t.projectId}`}
          orgId={orgId}
          projectId={t.projectId}
          environmentId={t.environmentId}
          // The URL owns which environment shows, the SLOs rule.
          onEnvironmentChange={(environmentId) =>
            void navigate(
              getWorkspaceNavigateArgs(projectTabTarget(t.projectId, environmentId), true),
            )
          }
          onOpenResource={(ref) =>
            void navigate(
              getWorkspaceNavigateArgs(
                resourceTabTarget(ref.accountId, ref.resourceId, ref.pluginId, ref.resourceTypeId),
              ),
            )
          }
          onProjectDeleted={() => {
            const { workspaceTabs, closeWorkspaceTab } = useUIStore.getState();
            const id = getWorkspaceTabId(projectTabTarget(t.projectId));
            if (workspaceTabs.some((tab) => tab.id === id)) closeWorkspaceTab(id);
            void navigate(getWorkspaceNavigateArgs(hostingTabTarget()));
          }}
        />
      );
    case "chat":
      return <WebChatPanel orgId={orgId} conversationId={t.conversationId} />;
    case "settings":
      // Route-rendered (see showActive above): the tab only marks the place
      // in the strip; the settings router subtree draws the content.
      return null;
    case "linux-app":
      // Joins the session the host's Apps tab opened; a window tab carries no
      // key of its own, which is why closing that tab ends its windows too.
      return (
        <WebAppWindowPanel
          accountId={t.accountId}
          resourceId={t.resourceId}
          windowId={t.windowId}
          tabId={tab.id}
        />
      );
    case "resource":
      if (!t.pluginId || !t.resourceTypeId) {
        // Without pluginId/resourceTypeId we can't construct the detail URL.
        // Fall through to the account panel for the resource's account so
        // the user lands somewhere sensible.
        return (
          <div className="flex h-full min-h-0 flex-col">
            <WebAccountLeakBanner
              orgId={orgId}
              accountId={t.accountId}
              onReview={() => void navigate(getWorkspaceNavigateArgs(postureTabTarget()))}
            />
            <div className="min-h-0 flex-1">
              <AccountPanel orgId={orgId} accountId={t.accountId} />
            </div>
          </div>
        );
      }
      return (
        <ResourcePanel
          orgId={orgId}
          pluginId={t.pluginId}
          resourceTypeId={t.resourceTypeId}
          resourceId={t.resourceId}
          accountId={t.accountId}
          parent={t.parentResourceId}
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
