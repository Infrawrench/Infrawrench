import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { findProduct } from "../products/registry.js";

export type WorkspaceTabTarget =
  /**
   * Home, the grid of products, or one product's page when `productId` is
   * set. A product id the registry does not know falls back to Home.
   */
  | { kind: "home"; productId?: string }
  | { kind: "dashboard"; dashboardId: string }
  | { kind: "account"; accountId: string }
  | { kind: "agents" }
  | { kind: "costs" }
  | { kind: "cost-reports"; reportId?: string }
  /**
   * Resource reports: saved inventory tables with cost. Single-instance like
   * Cost reports; `reportId` is remembered state (which report is open).
   */
  | { kind: "resource-reports"; reportId?: string }
  /** Cost canvases: reports built from a description. `canvasId` is remembered state. */
  | { kind: "cost-canvases"; canvasId?: string }
  | { kind: "k8s-efficiency"; reportId?: string }
  | { kind: "invoices"; invoiceId?: string }
  | { kind: "graph" }
  | { kind: "logs" }
  | { kind: "changes" }
  | { kind: "expiring" }
  | { kind: "posture" }
  /** Quantum readiness: the inventory of public-key cryptography. Single-instance. */
  | { kind: "crypto" }
  /** Scanner-reported vulnerabilities, joined to what is running. Single-instance. */
  | { kind: "vulnerabilities" }
  /**
   * Compliance: evidence mapped to framework controls, plus evidence packs.
   * Single-instance; `framework` is remembered state (which framework the
   * tab is on), compared in workspaceTabTargetsEqual like Settings' section.
   */
  | { kind: "compliance"; framework?: string }
  | { kind: "access-review" }
  /** Just-in-time access: time-boxed provider roles, requested and approved. */
  | { kind: "jit-access" }
  /**
   * Offboarding sweeps: one checklist per person leaving. Single-instance,
   * remembering which offboarding is open (the incidents shape).
   */
  | { kind: "offboarding"; offboardingId?: string }
  | { kind: "backups" }
  /** The wallboard: one screen, read from across the room. */
  | { kind: "wallboard" }
  /** The operations calendar: every dated record on one axis. */
  | { kind: "calendar" }
  /** Runbooks: the org's written procedures and the runs against them. */
  | { kind: "runbooks" }
  /** Query monitors: a read-only SQL check on a schedule. */
  | { kind: "query-monitors" }
  | { kind: "dns" }
  | { kind: "iac" }
  | { kind: "environment-diff"; a?: string; b?: string }
  | { kind: "environments" }
  /** Environment files: a repository's `.infraenv`, edited and resolved. Single-instance. */
  | { kind: "env-files" }
  | { kind: "ssh-fanout" }
  | { kind: "metric-alerts" }
  | { kind: "probes" }
  | { kind: "heartbeats" }
  | { kind: "status-pages" }
  | { kind: "quotas" }
  /** Provider list prices: search, filter, compare. Single-instance. */
  | { kind: "price-catalog" }
  /**
   * Migration estimates: what a service or a set of resources would cost on
   * another provider. Single-instance, remembering the open estimate.
   */
  | { kind: "migration-estimates"; estimateId?: string }
  /**
   * Declared incidents (incident mode). Single-instance like Probes; the
   * detail view is addressed inside the panel rather than by tab, so an
   * operator flipping between two incidents keeps one tab.
   */
  | { kind: "incidents"; incidentId?: string }
  /**
   * Service-level objectives. Single-instance like Incidents, remembering the
   * SLO whose detail is open so reactivation and reload return to it.
   */
  | { kind: "slos"; sloId?: string }
  /**
   * Services and scorecards. Single-instance, remembering the open service
   * and which of the two views ("scorecards" for the matrix) is showing, so
   * reactivation and reload return to the same place.
   */
  | { kind: "services"; serviceId?: string; view?: "scorecards" }
  /** Delivery: DORA metrics over deploys and incidents. Single-instance, no state. */
  | { kind: "delivery" }
  /**
   * CI: GitHub accounts, runs and approvals. Single-instance, remembering
   * the open run, so reactivation and reload return to it.
   */
  | { kind: "ci"; runId?: string }
  /** Hosting: the organization's projects. Single-instance, no state. */
  | { kind: "hosting" }
  /**
   * One Hosting project's canvas, a tab per project, remembering the
   * environment it shows so reactivation and reload return to it.
   */
  | { kind: "project"; projectId: string; environmentId?: string }
  | { kind: "workflows"; workflowId?: string }
  | { kind: "settings"; section?: string }
  | { kind: "chat"; conversationId?: string }
  | {
      kind: "resource";
      accountId: string;
      resourceId: string;
      view?: "details" | "ssh" | "sftp" | "apps";
      pluginId?: string | undefined;
      resourceTypeId?: string | undefined;
      parentResourceId?: string | undefined;
      agentSessionId?: string;
      sshKeyId?: string | undefined;
      sshKeyName?: string | undefined;
      initialCommand?: string | undefined;
      initialCwd?: string | undefined;
    }
  /**
   * One window of a graphical Linux application running on a remote host.
   *
   * Its own kind rather than another `resource` view, because a resource tab is
   * one-per-resource by construction and a host can have a browser, an editor
   * and a file manager open at once. The session and window ids come from the
   * app server; a restored tab reattaches to them, and closes itself when the
   * window turns out to be gone.
   */
  | {
      kind: "linux-app";
      accountId: string;
      resourceId: string;
      sessionId: string;
      windowId: number;
      appId?: string;
      /**
       * The host resource's own plugin and type.
       *
       * Carried because the window is addressed at its resource's URL, and on
       * web that URL has the plugin and the type as path segments. They are not
       * derivable from anything else here: a host that runs applications can be
       * an SSH server, a GCP instance, a Hetzner box or anything else with a
       * shell, so assuming one is how a window tab ends up pointing at a
       * resource that does not exist.
       */
      pluginId?: string;
      resourceTypeId?: string;
    };

export interface WorkspaceTab {
  id: string;
  target: WorkspaceTabTarget;
  title: string;
  /**
   * Optional `data:` URL shown before the title: a remote application's own
   * icon, today. Cosmetic by design: it is dropped rather than persisted when
   * oversized, because losing an icon is nothing and blowing the storage quota
   * loses the whole tab list.
   */
  icon?: string;
}

/**
 * Icons past this are kept in memory but not written to `localStorage`. Thirty
 * open tabs share one origin quota with everything else the app stores, and a
 * scalable icon can be tens of kilobytes.
 */
const MAX_PERSISTED_TAB_ICON = 8 * 1024;

const WORKSPACE_TABS_STORAGE_KEY = "infrawrench-workspace-tabs";

export function normalizeResourceId(resourceId: string): string {
  try {
    return decodeURIComponent(resourceId);
  } catch {
    return resourceId;
  }
}

export function getWorkspaceTabId(target: WorkspaceTabTarget): string {
  switch (target.kind) {
    case "home":
      // A tab per product, like chat's tab per conversation: each product
      // reads as its own app, and Home itself stays one tab.
      return target.productId ? `home:${target.productId}` : "home";
    case "dashboard":
      return `dashboard:${target.dashboardId}`;
    case "account":
      return `account:${target.accountId}`;
    case "agents":
      return "agents";
    case "costs":
      return "costs";
    case "cost-reports":
      // Not keyed by report: opening a second report should retarget the open
      // Cost reports tab rather than pile up a tab per report.
      return "cost-reports";
    case "resource-reports":
      // Same as Cost reports: one tab, the open report is remembered state.
      return "resource-reports";
    case "cost-canvases":
      // One Canvases tab whose open canvas is remembered state, like Reports.
      return "cost-canvases";
    case "k8s-efficiency":
      // One tab whose open report is remembered state, like Reports.
      return "k8s-efficiency";
    case "invoices":
      // Same as Cost reports: one Invoices tab whose open invoice is remembered
      // state, not a tab per invoice. A month of invoices is a list to work
      // down, and a tab each would bury every other tab in the workspace.
      return "invoices";
    case "graph":
      return "graph";
    case "logs":
      return "logs";
    case "changes":
      return "changes";
    case "expiring":
      return "expiring";
    case "posture":
      return "posture";
    case "crypto":
      return "crypto";
    case "vulnerabilities":
      return "vulnerabilities";
    case "compliance":
      // Not keyed by framework: one Compliance tab that remembers which
      // framework it was on.
      return "compliance";
    case "access-review":
      return "access-review";
    case "jit-access":
      return "jit-access";
    case "offboarding":
      return "offboarding";
    case "backups":
      return "backups";
    case "wallboard":
      return "wallboard";
    // Not keyed by the month: paging through the year is a control on the
    // page, not a new tab per month.
    case "calendar":
      return "calendar";
    case "runbooks":
      return "runbooks";
    case "query-monitors":
      return "query-monitors";
    case "dns":
      return "dns";
    case "iac":
      return "iac";
    // Not keyed by the two accounts: picking a different pair should retarget
    // the open Diff tab rather than pile up a tab per comparison.
    case "environment-diff":
      return "environment-diff";
    case "environments":
      return "environments";
    case "env-files":
      return "env-files";
    case "ssh-fanout":
      return "ssh-fanout";
    case "metric-alerts":
      return "metric-alerts";
    case "probes":
      return "probes";
    case "heartbeats":
      return "heartbeats";
    case "status-pages":
      return "status-pages";
    case "quotas":
      return "quotas";
    case "price-catalog":
      return "price-catalog";
    case "migration-estimates":
      // One tab, the open estimate is remembered state, like Resource reports.
      return "migration-estimates";
    case "incidents":
      return "incidents";
    case "slos":
      return "slos";
    case "services":
      return "services";
    case "delivery":
      return "delivery";
    case "ci":
      return "ci";
    case "hosting":
      return "hosting";
    case "project":
      // Keyed by project, not environment: switching environments retargets
      // the open tab.
      return `project:${target.projectId}`;
    case "workflows":
      // Not keyed by workflow: opening a second workflow should retarget the
      // open Workflows tab rather than pile up a tab per workflow. The id on
      // the target is remembered state (which editor is open), compared in
      // workspaceTabTargetsEqual so a reload or a tab switch comes back to it.
      return "workflows";
    case "settings":
      // Not keyed by section: one Settings tab that remembers where you were.
      return "settings";
    case "chat":
      return target.conversationId ? `chat:${target.conversationId}` : "chat";
    case "resource":
      if (target.view === "ssh") {
        const suffix = target.agentSessionId ? `:agent:${target.agentSessionId}` : "";
        return `resource:${target.accountId}:${normalizeResourceId(target.resourceId)}:ssh${suffix}`;
      }
      if (target.view === "sftp")
        return `resource:${target.accountId}:${normalizeResourceId(target.resourceId)}:sftp`;
      if (target.view === "apps")
        return `resource:${target.accountId}:${normalizeResourceId(target.resourceId)}:apps`;
      return `resource:${target.accountId}:${normalizeResourceId(target.resourceId)}`;
    case "linux-app":
      // Keyed by window: every window of every application on a host is its
      // own tab, and the same window after a reconnect is the same tab.
      return `linux-app:${target.sessionId}:${target.windowId}`;
  }
}

export function getWorkspaceTabFallbackTitle(target: WorkspaceTabTarget): string {
  switch (target.kind) {
    case "home":
      return findProduct(target.productId)?.name ?? "Home";
    case "dashboard":
      return "Dashboard";
    case "account":
      return "Account";
    case "agents":
      return "Agents";
    case "costs":
      return "Costs";
    case "cost-reports":
      return "Reports";
    case "resource-reports":
      return "Resource reports";
    case "cost-canvases":
      return "Canvases";
    case "k8s-efficiency":
      return "Kubernetes efficiency";
    case "invoices":
      return "Invoices";
    case "graph":
      return "Graph";
    case "logs":
      return "Logs";
    case "changes":
      return "Changes";
    case "expiring":
      return "Expiring";
    case "posture":
      return "Posture";
    case "crypto":
      return "Quantum readiness";
    case "vulnerabilities":
      return "Vulnerabilities";
    case "compliance":
      return "Compliance";
    case "access-review":
      return "Access review";
    case "jit-access":
      return "Just-in-time access";
    case "offboarding":
      return "Offboarding";
    case "backups":
      return "Backups";
    case "wallboard":
      return "Wallboard";
    case "calendar":
      return "Calendar";
    case "runbooks":
      return "Runbooks";
    case "query-monitors":
      return "Query monitors";
    case "dns":
      return "Domains";
    case "iac":
      return "IaC";
    case "environment-diff":
      return "Env diff";
    case "environments":
      return "Environments";
    case "env-files":
      return "Environment files";
    // Titles match the sidebar tiles the pages are opened from.
    case "ssh-fanout":
      return "Fan-out";
    case "metric-alerts":
      return "Alerts";
    case "probes":
      return "Probes";
    case "heartbeats":
      return "Heartbeats";
    case "status-pages":
      return "Status pages";
    case "quotas":
      return "Quotas";
    case "price-catalog":
      return "Price catalog";
    case "migration-estimates":
      return "Migration estimates";
    case "incidents":
      return "Incidents";
    case "slos":
      return "SLOs";
    case "services":
      return "Services";
    case "delivery":
      return "Delivery";
    case "ci":
      return "CI";
    case "hosting":
      return "Hosting";
    // Replaced by the project's name once it loads.
    case "project":
      return "Project";
    case "workflows":
      return "Workflows";
    case "settings":
      return "Settings";
    case "chat":
      return "Chat";
    case "resource":
      if (target.view === "ssh") return "SSH";
      if (target.view === "sftp") return "SFTP";
      if (target.view === "apps") return "Apps";
      return "Resource";
    // Replaced by the window's own title as soon as the host sends one.
    case "linux-app":
      return "App";
  }
}

export function workspaceTabTargetsEqual(a: WorkspaceTabTarget, b: WorkspaceTabTarget): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "home":
      return a.productId === (b as { productId?: string }).productId;
    case "dashboard":
      return a.dashboardId === (b as { dashboardId: string }).dashboardId;
    case "account":
      return a.accountId === (b as { accountId: string }).accountId;
    case "agents":
    case "costs":
    case "graph":
    case "logs":
    case "changes":
    case "expiring":
    case "posture":
    case "crypto":
    case "vulnerabilities":
    case "access-review":
    case "jit-access":
    case "backups":
    case "wallboard":
    case "calendar":
    case "runbooks":
    case "query-monitors":
    case "delivery":
    case "dns":
    case "iac":
    case "environments":
    case "env-files":
    case "ssh-fanout":
    case "metric-alerts":
    case "probes":
    case "heartbeats":
    case "status-pages":
    case "quotas":
    case "price-catalog":
      return true;
    case "migration-estimates":
      // The Resource reports trick: compare the estimate so the route sync
      // records which one the tab is on and reactivation restores it.
      return a.estimateId === (b as { estimateId?: string }).estimateId;
    case "linux-app":
      return (
        a.sessionId === (b as { sessionId: string }).sessionId &&
        a.windowId === (b as { windowId: number }).windowId
      );
    case "offboarding":
      // The incidents trick: one tab, the open offboarding compared so the
      // route sync records which checklist the tab is on.
      return a.offboardingId === (b as { offboardingId?: string }).offboardingId;
    case "incidents":
      // The settings trick: one tab by id, but comparing the
      // incident is what makes the route sync record which one the tab is on,
      // so reactivating it lands back on that incident rather than the list.
      return a.incidentId === (b as { incidentId?: string }).incidentId;
    case "slos":
      // Same trick: one tab by id, the SLO compared so the route sync records
      // which detail is open.
      return a.sloId === (b as { sloId?: string }).sloId;
    case "ci":
      // And again for the open run.
      return a.runId === (b as { runId?: string }).runId;
    case "hosting":
      return true;
    case "project":
      // One tab per project, the environment compared so the route sync
      // records which one the tab shows.
      return (
        a.projectId === (b as { projectId: string }).projectId &&
        a.environmentId === (b as { environmentId?: string }).environmentId
      );
    case "services": {
      // Same trick again, over both the open service and the view.
      const other = b as { serviceId?: string; view?: "scorecards" };
      return a.serviceId === other.serviceId && a.view === other.view;
    }
    case "cost-reports":
      // The settings trick: one tab by id, but comparing the report
      // is what makes the route sync record which report the tab is on, so
      // reactivating it restores that report rather than the bare list.
      return a.reportId === (b as { reportId?: string }).reportId;
    case "resource-reports":
      // The Cost reports trick: compare the report so the route sync records
      // which one the tab is on and reactivation restores it.
      return a.reportId === (b as { reportId?: string }).reportId;
    case "cost-canvases":
      // The same trick as Cost reports: compare the canvas so the route sync
      // records which one the tab is on and reactivation restores it.
      return a.canvasId === (b as { canvasId?: string }).canvasId;
    case "k8s-efficiency":
      // Same trick: compare the report so reactivation restores it.
      return a.reportId === (b as { reportId?: string }).reportId;
    case "invoices":
      // Its own arm rather than the payload-free fallthrough above, for the
      // same reason: comparing the invoice is what records which one the tab is
      // on, so reactivating it comes back to that invoice and not the list.
      return a.invoiceId === (b as { invoiceId?: string }).invoiceId;
    // Same trick: one Diff tab by id, but comparing the two accounts lets the
    // route sync record which comparison the tab is showing.
    case "environment-diff": {
      const other = b as { a?: string; b?: string };
      return a.a === other.a && a.b === other.b;
    }
    case "compliance":
      // The settings trick: one tab by id, but comparing the framework lets
      // the route sync record which framework the tab is on, so reactivating
      // it restores that framework rather than the default.
      return a.framework === (b as { framework?: string }).framework;
    case "settings":
      // The same trick: single tab by id, but comparing the section
      // lets the route sync record which settings page the tab is on.
      return a.section === (b as { section?: string }).section;
    case "workflows":
      return a.workflowId === (b as { workflowId?: string }).workflowId;
    case "chat":
      return a.conversationId === (b as { conversationId?: string }).conversationId;
    case "resource":
      return (
        a.accountId === (b as { accountId: string }).accountId &&
        normalizeResourceId(a.resourceId) ===
          normalizeResourceId((b as { resourceId: string }).resourceId) &&
        (a.view ?? "details") ===
          ((b as { view?: "details" | "ssh" | "sftp" | "apps" }).view ?? "details") &&
        a.agentSessionId === (b as { agentSessionId?: string }).agentSessionId &&
        a.sshKeyId === (b as { sshKeyId?: string }).sshKeyId &&
        a.sshKeyName === (b as { sshKeyName?: string }).sshKeyName
      );
  }
}

function createWorkspaceTab(
  target: WorkspaceTabTarget,
  title?: string,
  id?: string,
  icon?: string,
): WorkspaceTab {
  return {
    ...(icon ? { icon } : {}),
    id: id ?? getWorkspaceTabId(target),
    target:
      target.kind === "resource"
        ? {
            ...target,
            resourceId: normalizeResourceId(target.resourceId),
            view: target.view ?? "details",
          }
        : target,
    title: title?.trim() || getWorkspaceTabFallbackTitle(target),
  };
}

/** Bumped whenever a stored tab shape stops being renderable. See migrateWorkspaceTabs. */
const PERSISTED_TABS_VERSION = 2;

interface PersistedWorkspaceTabs {
  workspaceTabs: WorkspaceTab[];
  activeWorkspaceTabId: string | null;
  activeCloudOrgId: string | null;
}

/**
 * A stored tab whose kind no longer exists. Stored tabs are typed as current
 * targets, so a dead kind needs a widening cast to be recognised at all.
 */
function hasRetiredKind(tab: WorkspaceTab, kind: string): boolean {
  return (tab.target as { kind: string }).kind === kind;
}

/**
 * v1: fold any open Savings tab into Costs. Without this the tab rehydrates
 * with a kind no viewport case renders: a permanently blank tab the user can
 * only close.
 */
function foldSavingsTabs(state: PersistedWorkspaceTabs): PersistedWorkspaceTabs {
  const retired = state.workspaceTabs.filter((tab) => hasRetiredKind(tab, "savings"));
  if (retired.length === 0) return state;

  // Retarget the first one in place so it keeps its position in the strip, and
  // drop the rest: duplicate ids would break tab selection. If Costs is
  // already open there is nothing to retarget onto.
  const hasCosts = state.workspaceTabs.some((tab) => tab.target.kind === "costs");
  const workspaceTabs = state.workspaceTabs.flatMap((tab) => {
    if (!hasRetiredKind(tab, "savings")) return [tab];
    if (hasCosts || tab !== retired[0]) return [];
    return [createWorkspaceTab({ kind: "costs" })];
  });

  const wasActive = retired.some((tab) => tab.id === state.activeWorkspaceTabId);
  return {
    ...state,
    workspaceTabs,
    activeWorkspaceTabId: wasActive
      ? (workspaceTabs.find((tab) => tab.target.kind === "costs")?.id ??
        workspaceTabs[0]?.id ??
        null)
      : state.activeWorkspaceTabId,
  };
}

/**
 * v2: close any open Deploy tab. The page was removed with nothing to
 * retarget onto, and the kind is gone from `validate-tabs`, which rejects a
 * request naming it, so leaving the tab in place would also stop every other
 * restored tab from being validated.
 */
function dropDeployTabs(state: PersistedWorkspaceTabs): PersistedWorkspaceTabs {
  const workspaceTabs = state.workspaceTabs.filter((tab) => !hasRetiredKind(tab, "deployments"));
  if (workspaceTabs.length === state.workspaceTabs.length) return state;
  const stillOpen = workspaceTabs.some((tab) => tab.id === state.activeWorkspaceTabId);
  return {
    ...state,
    workspaceTabs,
    activeWorkspaceTabId: stillOpen ? state.activeWorkspaceTabId : (workspaceTabs[0]?.id ?? null),
  };
}

/** Bring persisted tabs from `version` up to {@link PERSISTED_TABS_VERSION}. */
export function migrateWorkspaceTabs(persisted: unknown, version: number): PersistedWorkspaceTabs {
  let state = persisted as PersistedWorkspaceTabs;
  if (version >= PERSISTED_TABS_VERSION || !Array.isArray(state?.workspaceTabs)) return state;
  if (version < 1) state = foldSavingsTabs(state);
  if (version < 2) state = dropDeployTabs(state);
  return state;
}

function createWorkspaceTabInstance(target: WorkspaceTabTarget, title?: string): WorkspaceTab {
  return createWorkspaceTab(target, title, `${getWorkspaceTabId(target)}::${crypto.randomUUID()}`);
}

function upsertWorkspaceTabTitle(tab: WorkspaceTab, title?: string): WorkspaceTab {
  if (!title?.trim() || title === tab.title) return tab;
  return { ...tab, title };
}

function updateWorkspaceTab(
  tab: WorkspaceTab,
  target: WorkspaceTabTarget,
  title?: string,
): WorkspaceTab {
  const next = createWorkspaceTab(mergeWorkspaceTabTarget(tab.target, target), title, tab.id);
  return {
    ...next,
    title: title?.trim() || tab.title,
  };
}

function mergeWorkspaceTabTarget(
  existing: WorkspaceTabTarget,
  next: WorkspaceTabTarget,
): WorkspaceTabTarget {
  if (existing.kind !== "resource" || next.kind !== "resource") return next;
  if (existing.accountId !== next.accountId) return next;
  if (normalizeResourceId(existing.resourceId) !== normalizeResourceId(next.resourceId))
    return next;
  if ((existing.view ?? "details") !== (next.view ?? "details")) return next;
  if (existing.agentSessionId !== next.agentSessionId) return next;
  return {
    ...next,
    pluginId: next.pluginId ?? existing.pluginId,
    resourceTypeId: next.resourceTypeId ?? existing.resourceTypeId,
    parentResourceId: next.parentResourceId ?? existing.parentResourceId,
    sshKeyId: next.sshKeyId ?? existing.sshKeyId,
    sshKeyName: next.sshKeyName ?? existing.sshKeyName,
    initialCommand: next.initialCommand ?? existing.initialCommand,
    initialCwd: next.initialCwd ?? existing.initialCwd,
  };
}

function applyWorkspaceNavigation(
  tabs: WorkspaceTab[],
  activeTabId: string | null,
  target: WorkspaceTabTarget,
  title: string | undefined,
  mode: "reuse-active" | "pin",
): Pick<UIState, "workspaceTabs" | "activeWorkspaceTabId"> {
  const nextTab = createWorkspaceTab(target, title);
  const activeTab = activeTabId ? tabs.find((tab) => tab.id === activeTabId) : undefined;

  const existingById = tabs.find((tab) => tab.id === nextTab.id);
  if (existingById) {
    return {
      workspaceTabs: tabs.map((tab) =>
        tab.id === existingById.id ? updateWorkspaceTab(tab, target, title) : tab,
      ),
      activeWorkspaceTabId: existingById.id,
    };
  }

  if (activeTab && workspaceTabTargetsEqual(activeTab.target, nextTab.target)) {
    return {
      workspaceTabs: tabs.map((tab) =>
        tab.id === activeTab.id ? updateWorkspaceTab(tab, target, title) : tab,
      ),
      activeWorkspaceTabId: activeTab.id,
    };
  }

  const existing = tabs.find((tab) => workspaceTabTargetsEqual(tab.target, nextTab.target));

  if (existing) {
    return {
      workspaceTabs: tabs.map((tab) =>
        tab.id === existing.id ? updateWorkspaceTab(tab, target, title) : tab,
      ),
      activeWorkspaceTabId: existing.id,
    };
  }

  if (mode === "pin") {
    const activeIndex = activeTabId ? tabs.findIndex((tab) => tab.id === activeTabId) : -1;
    const insertAt = activeIndex >= 0 ? activeIndex + 1 : tabs.length;
    return {
      workspaceTabs: [...tabs.slice(0, insertAt), nextTab, ...tabs.slice(insertAt)],
      activeWorkspaceTabId: nextTab.id,
    };
  }

  if (!activeTabId) {
    return { workspaceTabs: [...tabs, nextTab], activeWorkspaceTabId: nextTab.id };
  }

  const activeIndex = tabs.findIndex((tab) => tab.id === activeTabId);
  if (activeIndex === -1) {
    return { workspaceTabs: [...tabs, nextTab], activeWorkspaceTabId: nextTab.id };
  }

  return {
    workspaceTabs: tabs.map((tab, index) => (index === activeIndex ? nextTab : tab)),
    activeWorkspaceTabId: nextTab.id,
  };
}

interface UIState {
  /** Currently selected resource for detail view */
  selectedResource: { pluginId: string; resourceTypeId: string; resourceId: string } | null;
  selectResource: (pluginId: string, resourceTypeId: string, resourceId: string) => void;
  clearSelection: () => void;

  /** Sidebar collapsed state */
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;

  /** Active dashboard ID */
  activeDashboardId: string | null;
  setActiveDashboard: (id: string | null) => void;

  /** Active cloud org ID: null means local-only mode (desktop) */
  activeCloudOrgId: string | null;
  setActiveCloudOrgId: (id: string | null) => void;

  /** The field key being "rerolled": triggers AssociationPicker modal */
  rerollingField: { resourceId: string; fieldKey: string } | null;
  openReroll: (resourceId: string, fieldKey: string) => void;
  closeReroll: () => void;

  /** Account IDs with a live verified connection */
  connectedAccounts: Set<string>;
  setAccountConnected: (accountId: string, connected: boolean) => void;

  /** Increment to tell DashboardView to reload its pins */
  dashboardPinsVersion: number;
  bumpDashboardPins: () => void;

  /** Increment to tell SidebarAccounts to reload */
  accountsVersion: number;
  bumpAccounts: () => void;

  /** Global non-modal workspace tabs */
  workspaceTabs: WorkspaceTab[];
  activeWorkspaceTabId: string | null;
  tabsHydrated: boolean;
  openInActiveWorkspaceTab: (target: WorkspaceTabTarget, title?: string) => void;
  pinWorkspaceTab: (target: WorkspaceTabTarget, title?: string) => void;
  createWorkspaceTabInstance: (target: WorkspaceTabTarget, title?: string) => void;
  syncWorkspaceRoute: (target: WorkspaceTabTarget, title?: string) => void;
  activateWorkspaceTab: (tabId: string) => void;
  closeWorkspaceTab: (tabId: string) => void;
  reorderWorkspaceTabs: (activeId: string, overId: string) => void;
  setWorkspaceTabTitle: (tabId: string, title: string) => void;
  /** Set (or clear, with undefined) the small icon shown before a tab's title. */
  setWorkspaceTabIcon: (tabId: string, icon: string | undefined) => void;
  replaceWorkspaceTabs: (tabs: WorkspaceTab[], activeTabId?: string | null) => void;
  removeWorkspaceTabs: (tabIds: string[]) => void;
  setTabsHydrated: (hydrated: boolean) => void;
}

export const useUIStore = create<UIState>()(
  persist(
    (set) => ({
      selectedResource: null,
      selectResource: (pluginId, resourceTypeId, resourceId) =>
        set({ selectedResource: { pluginId, resourceTypeId, resourceId } }),
      clearSelection: () => set({ selectedResource: null }),

      sidebarCollapsed: false,
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

      activeDashboardId: null,
      setActiveDashboard: (id) => set({ activeDashboardId: id }),

      activeCloudOrgId: null,
      setActiveCloudOrgId: (id) => set({ activeCloudOrgId: id }),

      rerollingField: null,
      openReroll: (resourceId, fieldKey) => set({ rerollingField: { resourceId, fieldKey } }),
      closeReroll: () => set({ rerollingField: null }),

      connectedAccounts: new Set(),
      setAccountConnected: (accountId, connected) =>
        set((s) => {
          const next = new Set(s.connectedAccounts);
          if (connected) next.add(accountId);
          else next.delete(accountId);
          return { connectedAccounts: next };
        }),

      dashboardPinsVersion: 0,
      bumpDashboardPins: () => set((s) => ({ dashboardPinsVersion: s.dashboardPinsVersion + 1 })),

      accountsVersion: 0,
      bumpAccounts: () => set((s) => ({ accountsVersion: s.accountsVersion + 1 })),

      workspaceTabs: [],
      activeWorkspaceTabId: null,
      tabsHydrated: false,
      openInActiveWorkspaceTab: (target, title) =>
        set((state) =>
          applyWorkspaceNavigation(
            state.workspaceTabs,
            state.activeWorkspaceTabId,
            target,
            title,
            "reuse-active",
          ),
        ),
      pinWorkspaceTab: (target, title) =>
        set((state) =>
          applyWorkspaceNavigation(
            state.workspaceTabs,
            state.activeWorkspaceTabId,
            target,
            title,
            "pin",
          ),
        ),
      createWorkspaceTabInstance: (target, title) =>
        set((state) => {
          const nextTab = createWorkspaceTabInstance(target, title);
          const activeIndex = state.activeWorkspaceTabId
            ? state.workspaceTabs.findIndex((tab) => tab.id === state.activeWorkspaceTabId)
            : -1;
          const insertAt = activeIndex >= 0 ? activeIndex + 1 : state.workspaceTabs.length;
          return {
            workspaceTabs: [
              ...state.workspaceTabs.slice(0, insertAt),
              nextTab,
              ...state.workspaceTabs.slice(insertAt),
            ],
            activeWorkspaceTabId: nextTab.id,
          };
        }),
      syncWorkspaceRoute: (target, title) =>
        set((state) =>
          applyWorkspaceNavigation(
            state.workspaceTabs,
            state.activeWorkspaceTabId,
            target,
            title,
            "reuse-active",
          ),
        ),
      activateWorkspaceTab: (tabId) => set({ activeWorkspaceTabId: tabId }),
      closeWorkspaceTab: (tabId) =>
        set((state) => {
          const index = state.workspaceTabs.findIndex((tab) => tab.id === tabId);
          if (index === -1) return state;
          const nextTabs = state.workspaceTabs.filter((tab) => tab.id !== tabId);
          const nextActiveTabId =
            state.activeWorkspaceTabId === tabId
              ? (nextTabs[index]?.id ?? nextTabs[index - 1]?.id ?? nextTabs[0]?.id ?? null)
              : state.activeWorkspaceTabId;
          return { workspaceTabs: nextTabs, activeWorkspaceTabId: nextActiveTabId };
        }),
      reorderWorkspaceTabs: (activeId, overId) =>
        set((state) => {
          if (activeId === overId) return state;
          const fromIndex = state.workspaceTabs.findIndex((tab) => tab.id === activeId);
          const toIndex = state.workspaceTabs.findIndex((tab) => tab.id === overId);
          if (fromIndex === -1 || toIndex === -1) return state;
          const nextTabs = [...state.workspaceTabs];
          const [moved] = nextTabs.splice(fromIndex, 1);
          if (!moved) return state;
          nextTabs.splice(toIndex, 0, moved);
          return { workspaceTabs: nextTabs };
        }),
      setWorkspaceTabTitle: (tabId, title) =>
        set((state) => ({
          workspaceTabs: state.workspaceTabs.map((tab) =>
            tab.id === tabId ? upsertWorkspaceTabTitle(tab, title) : tab,
          ),
        })),
      setWorkspaceTabIcon: (tabId, icon) =>
        set((state) => ({
          workspaceTabs: state.workspaceTabs.map((tab) => {
            if (tab.id !== tabId || tab.icon === icon) return tab;
            const { icon: _dropped, ...rest } = tab;
            return icon ? { ...rest, icon } : rest;
          }),
        })),
      replaceWorkspaceTabs: (tabs, activeTabId) =>
        set(() => {
          const deduped = Array.from(
            new Map(
              tabs.map((tab) => [
                tab.id,
                createWorkspaceTab(tab.target, tab.title, tab.id, tab.icon),
              ]),
            ).values(),
          );
          return {
            workspaceTabs: deduped,
            activeWorkspaceTabId: deduped.some((tab) => tab.id === activeTabId)
              ? (activeTabId ?? null)
              : (deduped[0]?.id ?? null),
          };
        }),
      removeWorkspaceTabs: (tabIds) =>
        set((state) => {
          if (tabIds.length === 0) return state;
          const nextTabs = state.workspaceTabs.filter((tab) => !tabIds.includes(tab.id));
          return {
            workspaceTabs: nextTabs,
            activeWorkspaceTabId: nextTabs.some((tab) => tab.id === state.activeWorkspaceTabId)
              ? state.activeWorkspaceTabId
              : (nextTabs[0]?.id ?? null),
          };
        }),
      setTabsHydrated: (hydrated) => set({ tabsHydrated: hydrated }),
    }),
    {
      name: WORKSPACE_TABS_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      version: PERSISTED_TABS_VERSION,
      migrate: migrateWorkspaceTabs,
      partialize: (state) => ({
        // Icons are dropped rather than truncated when they are too big: a
        // half-written data URL renders as a broken image, and the tab is
        // perfectly usable without one.
        workspaceTabs: state.workspaceTabs.map((tab) =>
          tab.icon && tab.icon.length > MAX_PERSISTED_TAB_ICON
            ? { id: tab.id, target: tab.target, title: tab.title }
            : tab,
        ),
        activeWorkspaceTabId: state.activeWorkspaceTabId,
        activeCloudOrgId: state.activeCloudOrgId,
      }),
      onRehydrateStorage: () => (state) => {
        state?.setTabsHydrated(true);
      },
    },
  ),
);
