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
  dashboardTabTarget,
  accountTabTarget,
  agentsTabTarget,
  costsTabTarget,
  costReportsTabTarget,
  resourceReportsTabTarget,
  costCanvasesTabTarget,
  k8sEfficiencyTabTarget,
  invoicesTabTarget,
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
};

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
  switch (target.kind) {
    case "home":
      return {
        to: "/home",
        ...(target.productId ? { search: { product: target.productId } } : {}),
        ...(replace ? { replace: true } : {}),
      };
    case "dashboard":
      return {
        to: "/dashboard/$dashboardId",
        params: { dashboardId: target.dashboardId },
        ...(replace ? { replace: true } : {}),
      };
    case "account":
      return {
        to: "/accounts/$accountId",
        params: { accountId: target.accountId },
        ...(replace ? { replace: true } : {}),
      };
    case "agents":
      return { to: "/agents", ...(replace ? { replace: true } : {}) };
    case "workflows":
      // Search passed explicitly, the settings/chat rule: navigating from a
      // workflow back to the list must CLEAR ?workflow= or the route resolves
      // straight back into the workflow somebody just left.
      return {
        to: "/workflows",
        search: target.workflowId ? { workflow: target.workflowId } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "costs":
      return { to: "/costs", ...(replace ? { replace: true } : {}) };
    // Like chat and settings: the search object is always passed, so navigating
    // from a report back to the list CLEARS ?report= instead of resolving
    // straight back into the report.
    case "cost-reports":
      return {
        to: "/cost-reports",
        search: target.reportId ? { report: target.reportId } : {},
        ...(replace ? { replace: true } : {}),
      };
    // Resource reports: the Cost reports shape, `?report=<id>` (always pass
    // `search` so going back to the list clears it).
    case "resource-reports":
      return {
        to: "/resource-reports",
        search: target.reportId ? { report: target.reportId } : {},
        ...(replace ? { replace: true } : {}),
      };
    // Canvases: the Cost reports shape, `?canvas=<id>` (always pass `search`).
    case "cost-canvases":
      return {
        to: "/cost-canvases",
        search: target.canvasId ? { canvas: target.canvasId } : {},
        ...(replace ? { replace: true } : {}),
      };
    // Kubernetes efficiency: the Cost reports shape, `?report=<id>`.
    case "k8s-efficiency":
      return {
        to: "/k8s-efficiency",
        search: target.reportId ? { report: target.reportId } : {},
        ...(replace ? { replace: true } : {}),
      };
    // Same always-pass-`search` rule as Cost reports: omitting the key makes
    // TanStack retain ?invoice= when navigating from an invoice to the list.
    case "invoices":
      return {
        to: "/invoices",
        search: target.invoiceId ? { invoice: target.invoiceId } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "graph":
      return { to: "/graph", ...(replace ? { replace: true } : {}) };
    case "logs":
      return { to: "/logs", ...(replace ? { replace: true } : {}) };
    case "changes":
      return { to: "/changes", ...(replace ? { replace: true } : {}) };
    case "expiring":
      return { to: "/expiring", ...(replace ? { replace: true } : {}) };
    case "posture":
      return { to: "/posture", ...(replace ? { replace: true } : {}) };
    case "crypto":
      return { to: "/crypto", ...(replace ? { replace: true } : {}) };
    case "vulnerabilities":
      return { to: "/vulnerabilities", ...(replace ? { replace: true } : {}) };
    // `?framework=` is which framework the tab is on. Search passed
    // explicitly, the settings rule: going back to the default CLEARS it.
    case "compliance":
      return {
        to: "/compliance",
        search: target.framework ? { framework: target.framework } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "access-review":
      return { to: "/access-review", ...(replace ? { replace: true } : {}) };
    case "jit-access":
      return { to: "/jit-access", ...(replace ? { replace: true } : {}) };
    case "backups":
      return { to: "/backups", ...(replace ? { replace: true } : {}) };
    case "wallboard":
      return { to: "/wallboard", ...(replace ? { replace: true } : {}) };
    case "calendar":
      return { to: "/calendar", ...(replace ? { replace: true } : {}) };
    case "runbooks":
      return { to: "/runbooks", ...(replace ? { replace: true } : {}) };
    case "query-monitors":
      return { to: "/query-monitors", ...(replace ? { replace: true } : {}) };
    case "delivery":
      return { to: "/delivery", ...(replace ? { replace: true } : {}) };
    case "ci":
      // The SLOs rule: search passed explicitly so going back to the list
      // CLEARS ?run= instead of resolving straight back into the run.
      return {
        to: "/ci",
        search: target.runId ? { run: target.runId } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "hosting":
      return { to: "/hosting", ...(replace ? { replace: true } : {}) };
    case "project":
      // The project is a path segment; the environment is `?environment=`,
      // passed explicitly so switching back to production clears it.
      return {
        to: "/hosting/$projectId",
        params: { projectId: target.projectId },
        search: target.environmentId ? { environment: target.environmentId } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "dns":
      return { to: "/dns", ...(replace ? { replace: true } : {}) };
    case "iac":
      return { to: "/iac", ...(replace ? { replace: true } : {}) };
    // The two accounts ride as query parameters rather than path segments:
    // they are a pair of optional ids, not a hierarchy, and the panel is
    // reachable with neither of them chosen.
    case "environment-diff": {
      const search: Record<string, string> = {};
      if (target.a) search["a"] = target.a;
      if (target.b) search["b"] = target.b;
      return {
        to: "/environment-diff",
        ...(Object.keys(search).length > 0 ? { search } : {}),
        ...(replace ? { replace: true } : {}),
      };
    }
    case "environments":
      return { to: "/environments", ...(replace ? { replace: true } : {}) };
    case "env-files":
      return { to: "/env-files", ...(replace ? { replace: true } : {}) };
    case "ssh-fanout":
      return { to: "/ssh-fanout", ...(replace ? { replace: true } : {}) };
    case "metric-alerts":
      return { to: "/metric-alerts", ...(replace ? { replace: true } : {}) };
    case "probes":
      return { to: "/probes", ...(replace ? { replace: true } : {}) };
    case "heartbeats":
      return { to: "/heartbeats", ...(replace ? { replace: true } : {}) };
    case "status-pages":
      return { to: "/status-pages", ...(replace ? { replace: true } : {}) };
    case "quotas":
      return { to: "/quotas", ...(replace ? { replace: true } : {}) };
    case "price-catalog":
      return { to: "/price-catalog", ...(replace ? { replace: true } : {}) };
    // Migration estimates: the Resource reports shape, `?estimate=<id>`
    // (always pass `search` so going back to the list clears it).
    case "migration-estimates":
      return {
        to: "/migration-estimates",
        search: target.estimateId ? { estimate: target.estimateId } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "offboarding":
      // The incidents rule: search passed explicitly so going back to the
      // list CLEARS ?offboarding= instead of resolving straight back into it.
      return {
        to: "/offboarding",
        search: target.offboardingId ? { offboarding: target.offboardingId } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "incidents":
      // Search passed explicitly, the settings/chat rule: navigating from an
      // incident back to the list must CLEAR ?incident= or the route resolves
      // straight back into the incident somebody just left.
      return {
        to: "/incidents",
        search: target.incidentId ? { incident: target.incidentId } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "slos":
      // The incidents rule: search passed explicitly so going back to the
      // list CLEARS ?slo= instead of resolving straight back into the SLO.
      return {
        to: "/slos",
        search: target.sloId ? { slo: target.sloId } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "services":
      // The SLOs rule: search passed explicitly so going back to the list
      // CLEARS ?service= / ?view= instead of resolving back into them.
      return {
        to: "/services",
        search: target.serviceId
          ? { service: target.serviceId }
          : target.view
            ? { view: target.view }
            : {},
        ...(replace ? { replace: true } : {}),
      };
    case "settings":
      // Like chat: search passed explicitly so navigating back to the General
      // section CLEARS the ?section= param instead of resolving back to it.
      return {
        to: "/settings",
        search: target.section ? { section: target.section } : {},
        ...(replace ? { replace: true } : {}),
      };
    case "chat":
      // Always pass search explicitly: navigating from a conversation
      // (?conversation=x) to the list must CLEAR the param, or the route
      // resolves straight back to the conversation.
      return {
        to: "/chat",
        search: target.conversationId ? { conversation: target.conversationId } : {},
        ...(replace ? { replace: true } : {}),
      };
    // A window belongs to a resource, so it lives at that resource's route
    // with the window identified in the query rather than at a route of its
    // own: there is nothing at a window URL without a live session anyway.
    case "linux-app":
      return {
        to: "/resource/$accountId/$resourceId",
        params: {
          accountId: target.accountId,
          resourceId: encodeURIComponent(normalizeResourceId(target.resourceId)),
        },
        search: {
          window: target.windowId,
          session: target.sessionId,
          ...(target.appId ? { app: target.appId } : {}),
          // Same as the resource case below: the route takes the plugin and
          // the type from the query, and a window tab that dropped them would
          // rebuild itself as a resource the route cannot resolve.
          ...(target.pluginId ? { plugin: target.pluginId } : {}),
          ...(target.resourceTypeId ? { type: target.resourceTypeId } : {}),
        },
        hash: "window",
        ...(replace ? { replace: true } : {}),
      };
    case "resource": {
      const search: Record<string, string> = {};
      if (target.pluginId) search["plugin"] = target.pluginId;
      if (target.resourceTypeId) search["type"] = target.resourceTypeId;
      if (target.parentResourceId) search["parent"] = target.parentResourceId;
      if (target.agentSessionId) search["agentSession"] = target.agentSessionId;
      if (target.sshKeyId) search["sshKeyId"] = target.sshKeyId;
      if (target.sshKeyName) search["sshKeyName"] = target.sshKeyName;
      return {
        to: "/resource/$accountId/$resourceId",
        params: {
          accountId: target.accountId,
          resourceId: encodeURIComponent(normalizeResourceId(target.resourceId)),
        },
        ...(Object.keys(search).length > 0 ? { search } : {}),
        ...(target.view === "ssh"
          ? { hash: "ssh" }
          : target.view === "sftp"
            ? { hash: "sftp" }
            : target.view === "apps"
              ? { hash: "apps" }
              : {}),
        ...(replace ? { replace: true } : {}),
      };
    }
  }
  throw new Error(`Unsupported workspace tab target: ${JSON.stringify(target)}`);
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
  // The router's search string (ParsedLocation.searchStr). The desktop app
  // runs on createHashHistory, so the real URL is `…#/path?query#view` and
  // window.location.search is always empty: callers must pass the search
  // string from router state instead of relying on window.location.
  search?: string,
): WorkspaceTabTarget | null {
  if (pathname === "/") return null;
  const normalizedHash = hash?.replace(/^#/, "");
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] === "home") {
    const params = new URLSearchParams(search ?? "");
    return homeTabTarget(params.get("product") ?? undefined);
  }
  if (segments[0] === "workflows") {
    const params = new URLSearchParams(search ?? "");
    return workflowsTabTarget(params.get("workflow") ?? undefined);
  }
  if (segments[0] === "agents") {
    return agentsTabTarget();
  }
  // /savings was the standalone potential-savings page; it is now a section of
  // Costs. Old links keep working by landing on the tab that carries the
  // content.
  if (segments[0] === "costs" || segments[0] === "savings") {
    return costsTabTarget();
  }
  if (segments[0] === "cost-reports") {
    const params = new URLSearchParams(search ?? "");
    return costReportsTabTarget(params.get("report") ?? undefined);
  }
  if (segments[0] === "resource-reports") {
    const params = new URLSearchParams(search ?? "");
    return resourceReportsTabTarget(params.get("report") ?? undefined);
  }
  if (segments[0] === "cost-canvases") {
    const params = new URLSearchParams(search ?? "");
    return costCanvasesTabTarget(params.get("canvas") ?? undefined);
  }
  if (segments[0] === "k8s-efficiency") {
    const params = new URLSearchParams(search ?? "");
    return k8sEfficiencyTabTarget(params.get("report") ?? undefined);
  }
  if (segments[0] === "invoices") {
    const params = new URLSearchParams(search ?? "");
    return invoicesTabTarget(params.get("invoice") ?? undefined);
  }
  if (segments[0] === "graph") {
    return graphTabTarget();
  }
  if (segments[0] === "logs") {
    return logsTabTarget();
  }
  if (segments[0] === "changes") {
    return changesTabTarget();
  }
  if (segments[0] === "expiring") {
    return expiringTabTarget();
  }
  if (segments[0] === "posture") {
    return postureTabTarget();
  }
  if (segments[0] === "crypto") {
    return cryptoTabTarget();
  }
  if (segments[0] === "vulnerabilities") {
    return vulnerabilitiesTabTarget();
  }
  if (segments[0] === "compliance") {
    const params = new URLSearchParams(search ?? "");
    return complianceTabTarget(params.get("framework") ?? undefined);
  }
  if (segments[0] === "access-review") {
    return accessReviewTabTarget();
  }
  if (segments[0] === "jit-access") {
    return jitAccessTabTarget();
  }
  if (segments[0] === "backups") {
    return backupsTabTarget();
  }
  if (segments[0] === "wallboard") {
    return wallboardTabTarget();
  }
  if (segments[0] === "calendar") {
    return calendarTabTarget();
  }
  if (segments[0] === "runbooks") {
    return runbooksTabTarget();
  }
  if (segments[0] === "query-monitors") {
    return queryMonitorsTabTarget();
  }
  if (segments[0] === "delivery") {
    return deliveryTabTarget();
  }
  if (segments[0] === "dns") {
    return dnsTabTarget();
  }
  if (segments[0] === "iac") {
    return iacTabTarget();
  }
  if (segments[0] === "environment-diff") {
    const params = new URLSearchParams(search ?? "");
    return environmentDiffTabTarget(params.get("a") ?? undefined, params.get("b") ?? undefined);
  }
  if (segments[0] === "environments") {
    return environmentsTabTarget();
  }
  if (segments[0] === "env-files") {
    return envFilesTabTarget();
  }
  if (segments[0] === "ssh-fanout") {
    return sshFanoutTabTarget();
  }
  if (segments[0] === "metric-alerts") {
    return metricAlertsTabTarget();
  }
  if (segments[0] === "probes") {
    return probesTabTarget();
  }
  if (segments[0] === "heartbeats") {
    return heartbeatsTabTarget();
  }
  if (segments[0] === "status-pages") {
    return statusPagesTabTarget();
  }
  if (segments[0] === "quotas") {
    return quotasTabTarget();
  }
  if (segments[0] === "price-catalog") {
    return priceCatalogTabTarget();
  }
  if (segments[0] === "migration-estimates") {
    const params = new URLSearchParams(search ?? "");
    return migrationEstimatesTabTarget(params.get("estimate") ?? undefined);
  }
  if (segments[0] === "offboarding") {
    const params = new URLSearchParams(search ?? "");
    return offboardingTabTarget(params.get("offboarding") ?? undefined);
  }
  if (segments[0] === "incidents") {
    const params = new URLSearchParams(search ?? "");
    return incidentsTabTarget(params.get("incident") ?? undefined);
  }
  if (segments[0] === "slos") {
    const params = new URLSearchParams(search ?? "");
    return slosTabTarget(params.get("slo") ?? undefined);
  }
  if (segments[0] === "ci") {
    const params = new URLSearchParams(search ?? "");
    return ciTabTarget(params.get("run") ?? undefined);
  }
  if (segments[0] === "hosting") {
    // /hosting is the projects; /hosting/{id} one project, its own tab.
    if (!segments[1]) return hostingTabTarget();
    const params = new URLSearchParams(search ?? "");
    const environment = params.get("environment")?.replace(/^"(.*)"$/, "$1") || undefined;
    return projectTabTarget(decodeURIComponent(segments[1]), environment);
  }
  if (segments[0] === "services") {
    const params = new URLSearchParams(search ?? "");
    return servicesTabTarget(
      params.get("service") ?? undefined,
      params.get("view") === "scorecards" ? "scorecards" : undefined,
    );
  }
  if (segments[0] === "chat") {
    const params = new URLSearchParams(search ?? "");
    return chatTabTarget(params.get("conversation") ?? undefined);
  }
  if (segments[0] === "settings") {
    const params = new URLSearchParams(search ?? "");
    return settingsTabTarget(params.get("section") ?? undefined);
  }
  if (segments[0] === "dashboard" && segments[1]) {
    return dashboardTabTarget(segments[1]);
  }
  if (segments[0] === "accounts" && segments[1]) {
    return accountTabTarget(segments[1]);
  }
  if (segments[0] === "resource" && segments[1] && segments[2]) {
    const params = new URLSearchParams(search ?? "");
    const agentSessionId = params.get("agentSession") ?? undefined;
    const sshKeyId = params.get("sshKeyId") ?? undefined;
    const sshKeyName = params.get("sshKeyName") ?? undefined;
    if (normalizedHash === "ssh")
      return resourceSshTabTarget(segments[1], segments.slice(2).join("/"), undefined, undefined, {
        ...(agentSessionId ? { agentSessionId } : {}),
        ...(sshKeyId ? { sshKeyId } : {}),
        ...(sshKeyName ? { sshKeyName } : {}),
      });
    if (normalizedHash === "sftp")
      return resourceSftpTabTarget(segments[1], segments.slice(2).join("/"));
    if (normalizedHash === "apps")
      return resourceAppsTabTarget(segments[1], segments.slice(2).join("/"));
    if (normalizedHash === "window") {
      const windowId = searchInt(params.get("window"));
      const sessionId = params.get("session");
      // Both halves or nothing: a window id without its session addresses a
      // window on a host we have no connection to.
      if (Number.isInteger(windowId) && windowId > 0 && sessionId) {
        const appId = params.get("app");
        const pluginId = params.get("plugin");
        const resourceTypeId = params.get("type");
        return linuxAppTabTarget({
          accountId: segments[1],
          resourceId: segments.slice(2).join("/"),
          sessionId,
          windowId,
          ...(appId ? { appId } : {}),
          // Carried back onto the target so the tab can rebuild its own URL.
          ...(pluginId ? { pluginId } : {}),
          ...(resourceTypeId ? { resourceTypeId } : {}),
        });
      }
      // `#window` with no identifiable window is a transient inconsistency,
      // not a request for the resource page: demoting to the resource detail
      // is what would replace a freshly launched app's tab with the VM info
      // page. Answer "no target" and let the settled location decide.
      return null;
    }
    return resourceTabTarget(segments[1], segments.slice(2).join("/"));
  }
  return null;
}

/**
 * Document title for *plain* routes: pages that render outside the
 * workspace-tab system, where `syncWorkspaceRouteFromPath` returns null and
 * the active tab's title would therefore go stale in the window title.
 * Labels match the sidebar tiles the pages are opened from. Returns null on
 * tab routes (the tab title applies) and on unknown paths.
 */
export function plainRouteDocumentTitle(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  switch (segments[0]) {
    case "moment":
      return "Moment";
    default:
      return null;
  }
}
