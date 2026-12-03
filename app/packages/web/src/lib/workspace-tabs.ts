import {
  normalizeResourceId,
  useUIStore,
  dashboardTabTarget,
  accountTabTarget,
  agentsTabTarget,
  costsTabTarget,
  costReportsTabTarget,
  resourceReportsTabTarget,
  costCanvasesTabTarget,
  k8sEfficiencyTabTarget,
  invoicesTabTarget,
  homeTabTarget,
  graphTabTarget,
  logsTabTarget,
  changesTabTarget,
  expiringTabTarget,
  postureTabTarget,
  cryptoTabTarget,
  vulnerabilitiesTabTarget,
  complianceTabTarget,
  accessReviewTabTarget,
  jitAccessTabTarget,
  backupsTabTarget,
  wallboardTabTarget,
  calendarTabTarget,
  runbooksTabTarget,
  queryMonitorsTabTarget,
  dnsTabTarget,
  iacTabTarget,
  environmentDiffTabTarget,
  environmentsTabTarget,
  envFilesTabTarget,
  sshFanoutTabTarget,
  metricAlertsTabTarget,
  probesTabTarget,
  heartbeatsTabTarget,
  statusPagesTabTarget,
  quotasTabTarget,
  priceCatalogTabTarget,
  migrationEstimatesTabTarget,
  incidentsTabTarget,
  offboardingTabTarget,
  slosTabTarget,
  servicesTabTarget,
  deliveryTabTarget,
  ciTabTarget,
  hostingTabTarget,
  projectTabTarget,
  chatTabTarget,
  workflowsTabTarget,
  settingsTabTarget,
  resourceTabTarget,
  resourceSshTabTarget,
  resourceSftpTabTarget,
  resourceAppsTabTarget,
  linuxAppTabTarget,
  type WorkspaceTabTarget,
  type RouteNavigator,
} from "@infrawrench/ui";

// Re-export shared target factories
export {
  homeTabTarget,
  heartbeatsTabTarget,
  envFilesTabTarget,
  dashboardTabTarget,
  accountTabTarget,
  chatTabTarget,
  complianceTabTarget,
  incidentsTabTarget,
  offboardingTabTarget,
  slosTabTarget,
  servicesTabTarget,
  deliveryTabTarget,
  ciTabTarget,
  hostingTabTarget,
  projectTabTarget,
  workflowsTabTarget,
  costReportsTabTarget,
  resourceReportsTabTarget,
  migrationEstimatesTabTarget,
  costCanvasesTabTarget,
  k8sEfficiencyTabTarget,
  invoicesTabTarget,
  resourceTabTarget,
  resourceSshTabTarget,
  resourceSftpTabTarget,
  resourceAppsTabTarget,
  linuxAppTabTarget,
};

function getCurrentOrgId(): string {
  if (typeof window === "undefined") return "";
  const match = window.location.pathname.match(/^\/org\/([^/]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

export function getWorkspaceNavigateArgs(
  target: WorkspaceTabTarget,
  replace = false,
): {
  to: string;
  params?: Record<string, string>;
  // Numbers are allowed, and load-bearing for the window id: the router
  // JSON-encodes search values, so the *string* "4" is written to the URL as
  // `window=%224%22` and read back out of the raw query string with its quotes
  // still attached.
  search?: Record<string, string | number>;
  replace?: boolean;
  hash?: string;
} {
  const orgId = getCurrentOrgId();
  switch (target.kind) {
    // Web addresses a product by path segment; desktop uses a ?product=
    // query param. Both map to the same home tab target.
    case "home":
      return target.productId
        ? {
            to: "/org/$orgId/home/$productId",
            params: { orgId, productId: target.productId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/home",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    case "dashboard":
      return {
        to: "/org/$orgId/dashboard/$dashboardId",
        params: { orgId, dashboardId: target.dashboardId },
        ...(replace ? { replace: true } : {}),
      };
    case "account":
      return {
        to: "/org/$orgId/accounts/$accountId",
        params: { orgId, accountId: target.accountId },
        ...(replace ? { replace: true } : {}),
      };
    case "agents":
      return {
        to: "/org/$orgId/agents",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "workflows":
      // The workflow id is a path segment rather than a search param, so a
      // workflow link reads as a place: /org/{org}/workflows/{id}. Slack/Teams
      // `infra.page()` buttons and the mobile app already mint that URL.
      return target.workflowId
        ? {
            to: "/org/$orgId/workflows/$workflowId",
            params: { orgId, workflowId: target.workflowId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/workflows",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    case "costs":
      return {
        to: "/org/$orgId/costs",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    // Web addresses a report by path segment; desktop uses a ?report= query
    // param. Both map to the same single Cost reports tab.
    case "cost-reports":
      return target.reportId
        ? {
            to: "/org/$orgId/cost-reports/$reportId",
            params: { orgId, reportId: target.reportId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/cost-reports",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    // Resource reports: the Cost reports shape (path segment on web, ?report=
    // on desktop).
    case "resource-reports":
      return target.reportId
        ? {
            to: "/org/$orgId/resource-reports/$reportId",
            params: { orgId, reportId: target.reportId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/resource-reports",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    // Canvases: the Cost reports shape (path segment on web, ?canvas= on desktop).
    case "cost-canvases":
      return target.canvasId
        ? {
            to: "/org/$orgId/cost-canvases/$canvasId",
            params: { orgId, canvasId: target.canvasId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/cost-canvases",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    // Kubernetes efficiency: the Cost reports shape again.
    case "k8s-efficiency":
      return target.reportId
        ? {
            to: "/org/$orgId/k8s-efficiency/$reportId",
            params: { orgId, reportId: target.reportId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/k8s-efficiency",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    // Same shape as Cost reports: web addresses one invoice by path segment,
    // desktop by ?invoice=. Both map to the single Invoices tab.
    case "invoices":
      return target.invoiceId
        ? {
            to: "/org/$orgId/invoices/$invoiceId",
            params: { orgId, invoiceId: target.invoiceId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/invoices",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    case "graph":
      return {
        to: "/org/$orgId/graph",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "logs":
      return {
        to: "/org/$orgId/logs",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "changes":
      return {
        to: "/org/$orgId/changes",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "expiring":
      return {
        to: "/org/$orgId/expiring",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "posture":
      return {
        to: "/org/$orgId/posture",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "crypto":
      return {
        to: "/org/$orgId/crypto",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "vulnerabilities":
      return {
        to: "/org/$orgId/vulnerabilities",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "compliance":
      // The SLOs shape: the framework is a path segment, so a link reads as a
      // place, /org/{org}/compliance/{framework}.
      return target.framework
        ? {
            to: "/org/$orgId/compliance/$framework",
            params: { orgId, framework: target.framework },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/compliance",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    case "access-review":
      return {
        to: "/org/$orgId/access-review",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "jit-access":
      return {
        to: "/org/$orgId/jit-access",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "backups":
      return {
        to: "/org/$orgId/backups",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "wallboard":
      return {
        to: "/org/$orgId/wallboard",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "calendar":
      return {
        to: "/org/$orgId/calendar",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "runbooks":
      return {
        to: "/org/$orgId/runbooks",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "query-monitors":
      return {
        to: "/org/$orgId/query-monitors",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "delivery":
      return {
        to: "/org/$orgId/delivery",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "ci":
      // The SLOs shape: the open run is a path segment.
      return target.runId
        ? {
            to: "/org/$orgId/ci/$runId",
            params: { orgId, runId: target.runId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/ci",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    case "hosting":
      return {
        to: "/org/$orgId/hosting",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "project":
      // The project is a path segment; the environment it shows is a query
      // value, absent for production.
      return {
        to: "/org/$orgId/hosting/$projectId",
        params: { orgId, projectId: target.projectId },
        ...(target.environmentId ? { search: { environment: target.environmentId } } : {}),
        ...(replace ? { replace: true } : {}),
      };
    case "dns":
      return {
        to: "/org/$orgId/dns",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "iac":
      return {
        to: "/org/$orgId/iac",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    // The two accounts ride as query parameters rather than path segments:
    // they are a pair of optional ids, not a hierarchy, and the panel is
    // reachable with neither of them chosen.
    case "environment-diff": {
      const search: Record<string, string> = {};
      if (target.a) search["a"] = target.a;
      if (target.b) search["b"] = target.b;
      return {
        to: "/org/$orgId/environment-diff",
        params: { orgId },
        ...(Object.keys(search).length > 0 ? { search } : {}),
        ...(replace ? { replace: true } : {}),
      };
    }
    case "environments":
      return {
        to: "/org/$orgId/environments",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "env-files":
      return {
        to: "/org/$orgId/env-files",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "ssh-fanout":
      return {
        to: "/org/$orgId/ssh-fanout",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "metric-alerts":
      return {
        to: "/org/$orgId/metric-alerts",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "probes":
      return {
        to: "/org/$orgId/probes",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "heartbeats":
      return {
        to: "/org/$orgId/heartbeats",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "status-pages":
      return {
        to: "/org/$orgId/status-pages",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "quotas":
      return {
        to: "/org/$orgId/quotas",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    case "price-catalog":
      return {
        to: "/org/$orgId/price-catalog",
        params: { orgId },
        ...(replace ? { replace: true } : {}),
      };
    // Migration estimates: the Resource reports shape (path segment on web,
    // ?estimate= on desktop).
    case "migration-estimates":
      return target.estimateId
        ? {
            to: "/org/$orgId/migration-estimates/$estimateId",
            params: { orgId, estimateId: target.estimateId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/migration-estimates",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    case "offboarding":
      // The incidents shape: the offboarding id is a path segment, so a
      // checklist link reads as a place, /org/{org}/offboarding/{id}.
      return target.offboardingId
        ? {
            to: "/org/$orgId/offboarding/$offboardingId",
            params: { orgId, offboardingId: target.offboardingId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/offboarding",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    case "incidents":
      // The incident id is a path segment rather than a search param, so an
      // incident link reads as a place: /org/{org}/incidents/{id}.
      return target.incidentId
        ? {
            to: "/org/$orgId/incidents/$incidentId",
            params: { orgId, incidentId: target.incidentId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/incidents",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    case "slos":
      // The incidents shape: the SLO id is a path segment, so an SLO link
      // reads as a place, /org/{org}/slos/{id}.
      return target.sloId
        ? {
            to: "/org/$orgId/slos/$sloId",
            params: { orgId, sloId: target.sloId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/slos",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    case "services":
      // The SLOs shape, plus a static `scorecards` child for the matrix view.
      // Service ids are uuids, so the static segment never shadows a service.
      return target.serviceId
        ? {
            to: "/org/$orgId/services/$serviceId",
            params: { orgId, serviceId: target.serviceId },
            ...(replace ? { replace: true } : {}),
          }
        : target.view === "scorecards"
          ? {
              to: "/org/$orgId/services/scorecards",
              params: { orgId },
              ...(replace ? { replace: true } : {}),
            }
          : {
              to: "/org/$orgId/services",
              params: { orgId },
              ...(replace ? { replace: true } : {}),
            };
    // The section is a static child route, not a path param, so the path is
    // built concretely rather than through `params`.
    case "settings":
      return {
        to: `/org/${orgId}/settings${target.section ? `/${target.section}` : ""}`,
        ...(replace ? { replace: true } : {}),
      };
    // Web addresses conversations by path segment; desktop uses a
    // ?conversation= query param. Both map to the same chat tab target.
    case "chat":
      return target.conversationId
        ? {
            to: "/org/$orgId/chat/$conversationId",
            params: { orgId, conversationId: target.conversationId },
            ...(replace ? { replace: true } : {}),
          }
        : {
            to: "/org/$orgId/chat",
            params: { orgId },
            ...(replace ? { replace: true } : {}),
          };
    // Same reasoning as desktop: the window lives at its resource's route with
    // the window in the query, because a window URL means nothing without a
    // live session behind it.
    case "linux-app": {
      const rid = normalizeResourceId(target.resourceId);
      // Without the host's own plugin and type there is no resource URL to
      // build, and guessing one addresses a resource that does not exist:
      // the account is the honest fallback. Every launcher supplies them.
      if (!target.pluginId || !target.resourceTypeId) {
        return {
          to: "/org/$orgId/accounts/$accountId",
          params: { orgId, accountId: target.accountId },
          ...(replace ? { replace: true } : {}),
        };
      }
      return {
        to: "/org/$orgId/resources/$pluginId/$resourceTypeId/$resourceId",
        params: {
          orgId,
          pluginId: target.pluginId,
          resourceTypeId: target.resourceTypeId,
          resourceId: rid,
        },
        search: {
          accountId: target.accountId,
          window: target.windowId,
          session: target.sessionId,
          ...(target.appId ? { app: target.appId } : {}),
        },
        hash: "window",
        ...(replace ? { replace: true } : {}),
      };
    }
    case "resource": {
      const rid = normalizeResourceId(target.resourceId);
      const hash =
        target.view === "ssh"
          ? "ssh"
          : target.view === "sftp"
            ? "sftp"
            : target.view === "apps"
              ? "apps"
              : undefined;
      if (target.pluginId && target.resourceTypeId) {
        const search: Record<string, string> = { accountId: target.accountId };
        if (target.parentResourceId) search["parent"] = target.parentResourceId;
        if (target.agentSessionId) search["agentSession"] = target.agentSessionId;
        if (target.sshKeyId) search["sshKeyId"] = target.sshKeyId;
        if (target.sshKeyName) search["sshKeyName"] = target.sshKeyName;
        return {
          to: "/org/$orgId/resources/$pluginId/$resourceTypeId/$resourceId",
          params: {
            orgId,
            pluginId: target.pluginId,
            resourceTypeId: target.resourceTypeId,
            resourceId: rid,
          },
          search,
          ...(hash ? { hash } : {}),
          ...(replace ? { replace: true } : {}),
        };
      }
      return {
        to: "/org/$orgId/accounts/$accountId",
        params: { orgId, accountId: target.accountId },
        ...(hash ? { hash } : {}),
        ...(replace ? { replace: true } : {}),
      };
    }
  }
}

// Note: each platform re-implements this thin wrapper to enable test mocking
// of useUIStore at the import boundary.
export function navigateToWorkspaceTarget(
  navigate: RouteNavigator,
  target: WorkspaceTabTarget,
  options?: { label?: string; replace?: boolean; mode?: "reuse-active" | "pin" },
): Promise<void> | void {
  const mode = options?.mode ?? "reuse-active";
  if (mode === "pin") {
    if (options?.label) useUIStore.getState().pinWorkspaceTab(target, options.label);
    else useUIStore.getState().pinWorkspaceTab(target);
  } else {
    if (options?.label) useUIStore.getState().openInActiveWorkspaceTab(target, options.label);
    else useUIStore.getState().openInActiveWorkspaceTab(target);
  }
  return navigate(getWorkspaceNavigateArgs(target, options?.replace));
}

/**
 * True when the Settings router subtree (not `WorkspaceTabsViewport`) is
 * rendering this tab's panel.
 *
 * Settings is the one workspace tab on web whose content is route-rendered:
 * `/org/$orgId/settings/*` draws the section nav and the section itself into
 * `__root`'s `<Outlet />`, a sibling of the viewport, so the viewport hides
 * every panel (`showActive === false`) while the Settings tab still reads as
 * selected in the strip. Left alone that means an `aria-selected` tab whose
 * `role="tabpanel"` is empty and `display: none`: present in the DOM but
 * absent from the accessibility tree, and unrelated to the settings UI the
 * user is actually looking at.
 *
 * So the settings layout route spreads `workspaceTabPanelProps` onto its own
 * container (making it the panel) and the viewport skips the tab. Both halves
 * are driven from this one predicate: the moment the URL leaves settings, the
 * layout route unmounts and the viewport must render the panel element again,
 * or the tab (still in the strip) controls nothing.
 *
 * Desktop needs no equivalent: its `/settings` route is a no-op stub and
 * `DesktopSettingsPanel` renders inside the viewport's panel like every other
 * tab kind.
 */
export function isRouteHostedTabPanel(
  routeTarget: WorkspaceTabTarget | null,
  tab: { target: WorkspaceTabTarget },
): boolean {
  return tab.target.kind === "settings" && routeTarget?.kind === "settings";
}

/**
 * An integer read out of a raw query string.
 *
 * The router JSON-encodes search values, so a value it wrote from a string
 * comes back quoted (`window=%224%22`) while one written from a number does
 * not. We write numbers, and this reads either: a bare `Number()` on the
 * quoted form is NaN, which silently demotes a window URL to its resource.
 */
function searchInt(value: string | null): number {
  return Number(value?.replace(/^"(.*)"$/, "$1") ?? NaN);
}

export function syncWorkspaceRouteFromPath(
  pathname: string,
  hash?: string,
  // Optional router search string (ParsedLocation.searchStr). The web app
  // runs on browser history, so window.location.search is a valid fallback
  // when the caller doesn't pass one (unlike desktop's hash history).
  search?: string,
): WorkspaceTabTarget | null {
  const normalizedHash = hash?.replace(/^#/, "");
  const segments = pathname.split("/").filter(Boolean);

  if (segments.length === 0) return null;

  // Strip /org/{orgId} prefix
  let offset = 0;
  if (segments[0] === "org" && segments[1]) {
    offset = 2;
  }

  const s = segments.slice(offset);

  if (s[0] === "home") {
    // /home is the grid of products; /home/{id} is one product's page.
    return homeTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "workflows") {
    return workflowsTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "agents") {
    return agentsTabTarget();
  }
  // /savings was the standalone potential-savings page; it is now a section of
  // Costs. Old bookmarks and links keep working by landing on the tab that
  // carries the content.
  if (s[0] === "costs" || s[0] === "savings") {
    return costsTabTarget();
  }
  if (s[0] === "cost-reports") {
    // /cost-reports is the list; /cost-reports/{id} is one report. Both are the
    // same tab: the id is remembered state, not a second tab.
    return costReportsTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "resource-reports") {
    // /resource-reports is the list; /resource-reports/{id} one report. One tab.
    return resourceReportsTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "cost-canvases") {
    // /cost-canvases is the list; /cost-canvases/{id} is one canvas. One tab.
    return costCanvasesTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "k8s-efficiency") {
    // /k8s-efficiency is the list; /k8s-efficiency/{id} is one report. One tab.
    return k8sEfficiencyTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "invoices") {
    // /invoices is the list; /invoices/{id} is one invoice. Both are the same
    // tab: the id is remembered state, not a second tab.
    return invoicesTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "graph") {
    return graphTabTarget();
  }
  if (s[0] === "logs") {
    return logsTabTarget();
  }
  if (s[0] === "changes") {
    return changesTabTarget();
  }
  if (s[0] === "expiring") {
    return expiringTabTarget();
  }
  if (s[0] === "posture") {
    return postureTabTarget();
  }
  if (s[0] === "crypto") {
    return cryptoTabTarget();
  }
  if (s[0] === "vulnerabilities") {
    return vulnerabilitiesTabTarget();
  }
  if (s[0] === "compliance") {
    return complianceTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "access-review") {
    return accessReviewTabTarget();
  }
  if (s[0] === "jit-access") {
    return jitAccessTabTarget();
  }
  if (s[0] === "backups") {
    return backupsTabTarget();
  }
  if (s[0] === "wallboard") {
    return wallboardTabTarget();
  }
  if (s[0] === "calendar") {
    return calendarTabTarget();
  }
  if (s[0] === "runbooks") {
    return runbooksTabTarget();
  }
  if (s[0] === "query-monitors") {
    return queryMonitorsTabTarget();
  }
  if (s[0] === "delivery") {
    return deliveryTabTarget();
  }
  if (s[0] === "ci") {
    return ciTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "hosting") {
    // /hosting is the projects; /hosting/{id} one project, its own tab.
    if (!s[1]) return hostingTabTarget();
    const params = new URLSearchParams(
      search ?? (typeof window === "undefined" ? "" : window.location.search),
    );
    const environment = params.get("environment")?.replace(/^"(.*)"$/, "$1") || undefined;
    return projectTabTarget(decodeURIComponent(s[1]), environment);
  }
  if (s[0] === "dns") {
    return dnsTabTarget();
  }
  if (s[0] === "iac") {
    return iacTabTarget();
  }
  if (s[0] === "environment-diff") {
    const params = new URLSearchParams(
      search ?? (typeof window === "undefined" ? "" : window.location.search),
    );
    return environmentDiffTabTarget(params.get("a") ?? undefined, params.get("b") ?? undefined);
  }
  if (s[0] === "environments") {
    return environmentsTabTarget();
  }
  if (s[0] === "env-files") {
    return envFilesTabTarget();
  }
  if (s[0] === "ssh-fanout") {
    return sshFanoutTabTarget();
  }
  if (s[0] === "metric-alerts") {
    return metricAlertsTabTarget();
  }
  if (s[0] === "probes") {
    return probesTabTarget();
  }
  if (s[0] === "heartbeats") {
    return heartbeatsTabTarget();
  }
  if (s[0] === "status-pages") {
    return statusPagesTabTarget();
  }
  if (s[0] === "quotas") {
    return quotasTabTarget();
  }
  if (s[0] === "price-catalog") {
    return priceCatalogTabTarget();
  }
  if (s[0] === "migration-estimates") {
    // /migration-estimates is the list; /migration-estimates/{id} one estimate. One tab.
    return migrationEstimatesTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "offboarding") {
    return offboardingTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "incidents") {
    return incidentsTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "slos") {
    return slosTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "services") {
    if (s[1] === "scorecards") return servicesTabTarget(undefined, "scorecards");
    return servicesTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "settings") {
    return settingsTabTarget(s.slice(1).join("/") || undefined);
  }
  if (s[0] === "chat") {
    // /chat is the conversation list; /chat/{id} is one conversation. Each
    // gets its own tab, same as desktop.
    return chatTabTarget(s[1] ? decodeURIComponent(s[1]) : undefined);
  }
  if (s[0] === "dashboard" && s[1]) {
    return dashboardTabTarget(s[1]);
  }
  if (s[0] === "accounts" && s[1]) {
    return accountTabTarget(s[1]);
  }
  if (s[0] === "resources" && s[1] && s[2] && s[3]) {
    const pluginId = decodeURIComponent(s[1]);
    const resourceTypeId = decodeURIComponent(s[2]);
    // Pass the raw path segment through: the shared target factories decode
    // it exactly once via normalizeResourceId (decoding here too would
    // double-decode IDs containing literal %-sequences).
    const resourceId = s[3];
    const params = new URLSearchParams(
      search ?? (typeof window === "undefined" ? "" : window.location.search),
    );
    const accountId =
      params.get("accountId") ?? normalizeResourceId(resourceId).split(":")[0] ?? "";
    const agentSessionId = params.get("agentSession") ?? undefined;
    const sshKeyId = params.get("sshKeyId") ?? undefined;
    const sshKeyName = params.get("sshKeyName") ?? undefined;
    if (normalizedHash === "ssh")
      return resourceSshTabTarget(accountId, resourceId, pluginId, resourceTypeId, {
        ...(agentSessionId ? { agentSessionId } : {}),
        ...(sshKeyId ? { sshKeyId } : {}),
        ...(sshKeyName ? { sshKeyName } : {}),
      });
    if (normalizedHash === "sftp")
      return resourceSftpTabTarget(accountId, resourceId, pluginId, resourceTypeId);
    if (normalizedHash === "apps")
      return resourceAppsTabTarget(accountId, resourceId, pluginId, resourceTypeId);
    if (normalizedHash === "window") {
      const windowId = searchInt(params.get("window"));
      const sessionId = params.get("session");
      if (Number.isInteger(windowId) && windowId > 0 && sessionId) {
        const appId = params.get("app");
        return linuxAppTabTarget({
          accountId,
          resourceId,
          sessionId,
          windowId,
          // The path already says which resource this is; carrying it back onto
          // the target is what lets the tab rebuild its own URL later.
          pluginId,
          resourceTypeId,
          ...(appId ? { appId } : {}),
        });
      }
      // `#window` with no identifiable window is a transient inconsistency,
      // not a request for the resource page: mid-navigation the hash can be
      // ahead of the query string, and demoting to the resource detail here
      // is what replaced a freshly launched app's tab with the VM info page.
      // Answer "no target" and let the settled location decide.
      return null;
    }
    return resourceTabTarget(accountId, resourceId, pluginId, resourceTypeId);
  }
  return null;
}

/**
 * Document title for *plain* routes: pages that render outside the
 * workspace-tab system, where `syncWorkspaceRouteFromPath` returns null and
 * the active tab's title would therefore go stale in the browser tab.
 * Labels match the sidebar tiles the pages are opened from. Returns null on
 * tab routes (the tab title applies) and on unknown paths.
 */
export function plainRouteDocumentTitle(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  const s = segments[0] === "org" && segments[1] ? segments.slice(2) : segments;
  switch (s[0]) {
    case "moment":
      return "Moment";
    case "admin":
      return "Admin";
    default:
      return null;
  }
}
