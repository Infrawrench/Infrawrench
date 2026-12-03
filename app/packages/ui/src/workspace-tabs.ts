/**
 * Shared workspace tab target factory functions.
 * These create WorkspaceTabTarget objects used by both desktop and web apps.
 * The routing logic (getWorkspaceNavigateArgs) remains platform-specific
 * because desktop and web use different URL structures.
 */

import { isProductId } from "./products/registry.js";
import { normalizeResourceId, useUIStore, type WorkspaceTabTarget } from "./store/ui.store.js";

export interface RouteNavigator {
  (options: {
    to: string;
    params?: Record<string, string>;
    /**
     * Numbers are allowed because the router JSON-encodes each search value:
     * a number is written plainly (`window=4`), while the *string* "4" is
     * written as `%224%22` and comes back out of a raw query string with its
     * quotes attached. Anything read back with `URLSearchParams` (which is
     * how both apps recover a tab target from a URL) wants the plain form.
     */
    search?: Record<string, string | number>;
    replace?: boolean;
    hash?: string;
  }): Promise<void> | void;
}

/**
 * Home, or one product's page. An id the registry does not know is dropped,
 * so a stale link lands on Home rather than on an empty page.
 */
export function homeTabTarget(productId?: string): WorkspaceTabTarget {
  return { kind: "home", ...(isProductId(productId) ? { productId } : {}) };
}

export function dashboardTabTarget(dashboardId: string): WorkspaceTabTarget {
  return { kind: "dashboard", dashboardId };
}

export function accountTabTarget(accountId: string): WorkspaceTabTarget {
  return { kind: "account", accountId };
}

export function workflowsTabTarget(workflowId?: string): WorkspaceTabTarget {
  return { kind: "workflows", ...(workflowId ? { workflowId } : {}) };
}

export function logsTabTarget(): WorkspaceTabTarget {
  return { kind: "logs" };
}

export function changesTabTarget(): WorkspaceTabTarget {
  return { kind: "changes" };
}

export function expiringTabTarget(): WorkspaceTabTarget {
  return { kind: "expiring" };
}

export function postureTabTarget(): WorkspaceTabTarget {
  return { kind: "posture" };
}

/**
 * Quantum readiness: where RSA and elliptic-curve cryptography is used across
 * synced resources, held keys and probed endpoints. Single-instance like
 * Posture; the filters are controls on the page, not part of the tab's
 * identity.
 */
export function cryptoTabTarget(): WorkspaceTabTarget {
  return { kind: "crypto" };
}

/**
 * Vulnerabilities: what the providers' own scanners found, joined to the
 * resources running the affected image. Single-instance like Posture; the
 * filters are controls on the page, not part of the tab's identity.
 */
export function vulnerabilitiesTabTarget(): WorkspaceTabTarget {
  return { kind: "vulnerabilities" };
}

/**
 * Compliance: evidence Infrawrench already collects, mapped to framework
 * controls. Single-instance like Settings; `framework` is remembered state
 * (which framework the tab is on), not part of the tab's identity. The
 * period is a control on the page.
 */
export function complianceTabTarget(framework?: string): WorkspaceTabTarget {
  return { kind: "compliance", ...(framework ? { framework } : {}) };
}

/**
 * The cross-cloud access review: the principals inside the customer's clouds.
 * A single-instance tab like Posture: the staleness window is a control on the
 * page, not part of the tab's identity.
 */
export function accessReviewTabTarget(): WorkspaceTabTarget {
  return { kind: "access-review" };
}

/**
 * Just-in-time access: the queue of requests for time-boxed provider roles,
 * the grants live right now, and their history. Single-instance: which request
 * is in view is not part of the tab's identity (a request deep link lands on
 * the queue, where pending requests are at the top).
 */
export function jitAccessTabTarget(): WorkspaceTabTarget {
  return { kind: "jit-access" };
}

/** Backup & restore coverage: "what is your actual RPO?". */
export function backupsTabTarget(): WorkspaceTabTarget {
  return { kind: "backups" };
}

/**
 * The wallboard. Single-instance: it is one screen by construction, and a
 * second tab of it would be the same screen twice.
 */
export function wallboardTabTarget(): WorkspaceTabTarget {
  return { kind: "wallboard" };
}

/**
 * The operations calendar. Single-instance like Posture: which month is shown
 * is a control on the page rather than part of the tab's identity, so paging
 * through the year retargets the same tab instead of opening twelve.
 */
export function calendarTabTarget(): WorkspaceTabTarget {
  return { kind: "calendar" };
}

/**
 * Runbooks. Single-instance: a runbook and a run are both addressed *within*
 * the page, so following two procedures at once keeps one tab rather than
 * scattering an incident across several.
 */
export function runbooksTabTarget(): WorkspaceTabTarget {
  return { kind: "runbooks" };
}

/**
 * Query monitors. Single-instance like Metric alerts: a monitor is edited
 * within the page, so writing two of them keeps one tab.
 */
export function queryMonitorsTabTarget(): WorkspaceTabTarget {
  return { kind: "query-monitors" };
}

export function dnsTabTarget(): WorkspaceTabTarget {
  return { kind: "dns" };
}

/** Infrastructure as Code: the IaC reconciliation page (the ClickOps detector). */
export function iacTabTarget(): WorkspaceTabTarget {
  return { kind: "iac" };
}

/**
 * Environment diff. The two account ids are optional: opened from the sidebar
 * the panel asks which environments to compare, and opening it again with a
 * pair retargets the same tab.
 */
export function environmentDiffTabTarget(a?: string, b?: string): WorkspaceTabTarget {
  return { kind: "environment-diff", ...(a ? { a } : {}), ...(b ? { b } : {}) };
}

/**
 * The Environments page: ephemeral-environment templates and the live
 * instances stamped out of them, with their TTL countdowns. One tab: the page
 * is the surface, and a template or instance is something you open within it.
 */
export function environmentsTabTarget(): WorkspaceTabTarget {
  return { kind: "environments" };
}

/** Environment files: a repository's `.infraenv`, edited, resolved and committed. */
export function envFilesTabTarget(): WorkspaceTabTarget {
  return { kind: "env-files" };
}

export function sshFanoutTabTarget(): WorkspaceTabTarget {
  return { kind: "ssh-fanout" };
}

export function metricAlertsTabTarget(): WorkspaceTabTarget {
  return { kind: "metric-alerts" };
}

export function probesTabTarget(): WorkspaceTabTarget {
  return { kind: "probes" };
}

/** Heartbeat monitors for scheduled jobs. */
export function heartbeatsTabTarget(): WorkspaceTabTarget {
  return { kind: "heartbeats" };
}

/** Public status-page configuration. Kept separate from probe operations. */
export function statusPagesTabTarget(): WorkspaceTabTarget {
  return { kind: "status-pages" };
}

export function quotasTabTarget(): WorkspaceTabTarget {
  return { kind: "quotas" };
}

export function priceCatalogTabTarget(): WorkspaceTabTarget {
  return { kind: "price-catalog" };
}

/** Migration estimates. One tab, optionally remembering which estimate is open. */
export function migrationEstimatesTabTarget(estimateId?: string): WorkspaceTabTarget {
  return { kind: "migration-estimates", ...(estimateId ? { estimateId } : {}) };
}

/**
 * Offboarding sweeps. One tab, optionally remembering which person's
 * checklist is open (the incidents shape): an offboarding is worked through
 * over days, and a tab per person would be clutter nobody closes.
 */
export function offboardingTabTarget(offboardingId?: string): WorkspaceTabTarget {
  return { kind: "offboarding", ...(offboardingId ? { offboardingId } : {}) };
}

/**
 * Incident mode. One tab, optionally remembering which incident it was on:
 * during an incident people flip between the timeline and everything else, and
 * a tab per incident would bury the tab strip exactly when it is least
 * convenient to tidy.
 */
export function incidentsTabTarget(incidentId?: string): WorkspaceTabTarget {
  return { kind: "incidents", ...(incidentId ? { incidentId } : {}) };
}

/**
 * Service-level objectives. One tab, optionally remembering which SLO's
 * detail is open (the incidents shape).
 */
export function slosTabTarget(sloId?: string): WorkspaceTabTarget {
  return { kind: "slos", ...(sloId ? { sloId } : {}) };
}

/**
 * Services and scorecards. One tab, optionally remembering the open service
 * or that the scorecards matrix is showing. A service id wins over the view:
 * the detail is reached from either.
 */
export function servicesTabTarget(serviceId?: string, view?: "scorecards"): WorkspaceTabTarget {
  if (serviceId) return { kind: "services", serviceId };
  return { kind: "services", ...(view ? { view } : {}) };
}

/**
 * Delivery: DORA metrics. Single-instance with no remembered state; the range
 * and scope are view state, like the Changes feed's filters.
 */
export function deliveryTabTarget(): WorkspaceTabTarget {
  return { kind: "delivery" };
}

/**
 * CI: GitHub accounts, runs and approvals. One tab, optionally remembering
 * the open run (the SLOs shape).
 */
export function ciTabTarget(runId?: string): WorkspaceTabTarget {
  return { kind: "ci", ...(runId ? { runId } : {}) };
}

export function hostingTabTarget(): WorkspaceTabTarget {
  return { kind: "hosting" };
}

export function projectTabTarget(projectId: string, environmentId?: string): WorkspaceTabTarget {
  return { kind: "project", projectId, ...(environmentId ? { environmentId } : {}) };
}

export function agentsTabTarget(): WorkspaceTabTarget {
  return { kind: "agents" };
}

export function settingsTabTarget(section?: string): WorkspaceTabTarget {
  return { kind: "settings", ...(section ? { section } : {}) };
}

export function costsTabTarget(): WorkspaceTabTarget {
  return { kind: "costs" };
}

/**
 * The Cost reports page. With a `reportId` it opens that report's detail view;
 * without one it opens the list. One tab either way: the id is remembered
 * state, not a second tab (see `getWorkspaceTabId`).
 */
export function costReportsTabTarget(reportId?: string): WorkspaceTabTarget {
  return { kind: "cost-reports", ...(reportId ? { reportId } : {}) };
}

/** Resource reports. One tab, optionally remembering which report is open. */
export function resourceReportsTabTarget(reportId?: string): WorkspaceTabTarget {
  return { kind: "resource-reports", ...(reportId ? { reportId } : {}) };
}

/**
 * The Canvases page. With a `canvasId` it opens that canvas; without one the
 * list. One tab either way, like Cost reports.
 */
export function costCanvasesTabTarget(canvasId?: string): WorkspaceTabTarget {
  return { kind: "cost-canvases", ...(canvasId ? { canvasId } : {}) };
}

/**
 * Kubernetes efficiency reports. With a `reportId` it opens that report;
 * without one the list. One tab either way, like Cost reports.
 */
export function k8sEfficiencyTabTarget(reportId?: string): WorkspaceTabTarget {
  return { kind: "k8s-efficiency", ...(reportId ? { reportId } : {}) };
}

/**
 * The Invoices page: managed accounts and the invoices raised against them.
 * With an `invoiceId` it opens that invoice; without one it opens the list.
 * One tab either way, like Cost reports.
 */
export function invoicesTabTarget(invoiceId?: string): WorkspaceTabTarget {
  return { kind: "invoices", ...(invoiceId ? { invoiceId } : {}) };
}

export function graphTabTarget(): WorkspaceTabTarget {
  return { kind: "graph" };
}

export function chatTabTarget(conversationId?: string): WorkspaceTabTarget {
  return { kind: "chat", ...(conversationId ? { conversationId } : {}) };
}

export function resourceTabTarget(
  accountId: string,
  resourceId: string,
  pluginId?: string,
  resourceTypeId?: string,
  parentResourceId?: string,
): WorkspaceTabTarget {
  return {
    kind: "resource",
    accountId,
    resourceId: normalizeResourceId(resourceId),
    view: "details",
    ...(pluginId ? { pluginId } : {}),
    ...(resourceTypeId ? { resourceTypeId } : {}),
    ...(parentResourceId ? { parentResourceId } : {}),
  };
}

export function resourceSshTabTarget(
  accountId: string,
  resourceId: string,
  pluginId?: string,
  resourceTypeId?: string,
  options?: {
    agentSessionId?: string;
    sshKeyId?: string;
    sshKeyName?: string;
    initialCommand?: string;
    initialCwd?: string;
  },
): WorkspaceTabTarget {
  return {
    kind: "resource",
    accountId,
    resourceId: normalizeResourceId(resourceId),
    view: "ssh",
    ...(pluginId ? { pluginId } : {}),
    ...(resourceTypeId ? { resourceTypeId } : {}),
    ...(options?.agentSessionId ? { agentSessionId: options.agentSessionId } : {}),
    ...(options?.sshKeyId ? { sshKeyId: options.sshKeyId } : {}),
    ...(options?.sshKeyName ? { sshKeyName: options.sshKeyName } : {}),
    ...(options?.initialCommand ? { initialCommand: options.initialCommand } : {}),
    ...(options?.initialCwd ? { initialCwd: options.initialCwd } : {}),
  };
}

export function resourceSftpTabTarget(
  accountId: string,
  resourceId: string,
  pluginId?: string,
  resourceTypeId?: string,
): WorkspaceTabTarget {
  return {
    kind: "resource",
    accountId,
    resourceId: normalizeResourceId(resourceId),
    view: "sftp",
    ...(pluginId ? { pluginId } : {}),
    ...(resourceTypeId ? { resourceTypeId } : {}),
  };
}

/**
 * The app launcher for a host: what is installed, and what is running. One
 * tab per resource, like SSH and SFTP: the launcher belongs to the machine.
 */
export function resourceAppsTabTarget(
  accountId: string,
  resourceId: string,
  pluginId?: string,
  resourceTypeId?: string,
): WorkspaceTabTarget {
  return {
    kind: "resource",
    accountId,
    resourceId: normalizeResourceId(resourceId),
    view: "apps",
    ...(pluginId ? { pluginId } : {}),
    ...(resourceTypeId ? { resourceTypeId } : {}),
  };
}

/**
 * One window of a graphical application running on a remote host.
 *
 * Not a `resource` view: a resource tab is one-per-resource, and a host can
 * have several windows open at the same time.
 */
export function linuxAppTabTarget(options: {
  accountId: string;
  resourceId: string;
  sessionId: string;
  windowId: number;
  appId?: string;
  /** The host resource's plugin and type: the window's URL is built from them. */
  pluginId?: string;
  resourceTypeId?: string;
}): WorkspaceTabTarget {
  return {
    kind: "linux-app",
    accountId: options.accountId,
    resourceId: normalizeResourceId(options.resourceId),
    sessionId: options.sessionId,
    windowId: options.windowId,
    ...(options.appId ? { appId: options.appId } : {}),
    ...(options.pluginId ? { pluginId: options.pluginId } : {}),
    ...(options.resourceTypeId ? { resourceTypeId: options.resourceTypeId } : {}),
  };
}

/**
 * Navigate to a workspace target, updating the store and routing.
 * Platform-specific `getNavigateArgs` must be curried in by each platform.
 * Note: each platform re-implements this thin wrapper to enable test mocking
 * of useUIStore at the import boundary.
 */
export function navigateToWorkspaceTarget(
  navigate: RouteNavigator,
  target: WorkspaceTabTarget,
  getNavigateArgs: (target: WorkspaceTabTarget, replace?: boolean) => Parameters<RouteNavigator>[0],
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
  return navigate(getNavigateArgs(target, options?.replace));
}
