import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  dashboardTabTarget,
  accountTabTarget,
  costReportsTabTarget,
  resourceReportsTabTarget,
  costCanvasesTabTarget,
  k8sEfficiencyTabTarget,
  invoicesTabTarget,
  postureTabTarget,
  cryptoTabTarget,
  vulnerabilitiesTabTarget,
  complianceTabTarget,
  accessReviewTabTarget,
  jitAccessTabTarget,
  backupsTabTarget,
  wallboardTabTarget,
  homeTabTarget,
  calendarTabTarget,
  runbooksTabTarget,
  queryMonitorsTabTarget,
  iacTabTarget,
  environmentDiffTabTarget,
  probesTabTarget,
  heartbeatsTabTarget,
  statusPagesTabTarget,
  incidentsTabTarget,
  offboardingTabTarget,
  slosTabTarget,
  servicesTabTarget,
  deliveryTabTarget,
  hostingTabTarget,
  projectTabTarget,
  workflowsTabTarget,
  environmentsTabTarget,
  envFilesTabTarget,
  resourceTabTarget,
  resourceSshTabTarget,
  resourceSftpTabTarget,
  resourceAppsTabTarget,
  navigateToWorkspaceTarget,
} from "../workspace-tabs";
import {
  getWorkspaceTabFallbackTitle,
  getWorkspaceTabId,
  useUIStore,
  workspaceTabTargetsEqual,
} from "../store/ui.store";

describe("tab target factories", () => {
  it("dashboardTabTarget", () => {
    expect(dashboardTabTarget("main")).toEqual({ kind: "dashboard", dashboardId: "main" });
  });

  it("accountTabTarget", () => {
    expect(accountTabTarget("acc-1")).toEqual({ kind: "account", accountId: "acc-1" });
  });

  it("homeTabTarget", () => {
    expect(homeTabTarget()).toEqual({ kind: "home" });
    expect(homeTabTarget("costs")).toEqual({ kind: "home", productId: "costs" });
    // A product the registry does not know lands on Home.
    expect(homeTabTarget("not-a-product")).toEqual({ kind: "home" });
  });

  it("wallboardTabTarget", () => {
    expect(wallboardTabTarget()).toEqual({ kind: "wallboard" });
  });

  it("calendarTabTarget", () => {
    expect(calendarTabTarget()).toEqual({ kind: "calendar" });
  });

  it("runbooksTabTarget", () => {
    expect(runbooksTabTarget()).toEqual({ kind: "runbooks" });
  });

  it("queryMonitorsTabTarget", () => {
    expect(queryMonitorsTabTarget()).toEqual({ kind: "query-monitors" });
  });

  it("backupsTabTarget", () => {
    expect(backupsTabTarget()).toEqual({ kind: "backups" });
  });

  it("postureTabTarget", () => {
    expect(postureTabTarget()).toEqual({ kind: "posture" });
  });

  it("cryptoTabTarget", () => {
    expect(cryptoTabTarget()).toEqual({ kind: "crypto" });
  });

  it("vulnerabilitiesTabTarget", () => {
    expect(vulnerabilitiesTabTarget()).toEqual({ kind: "vulnerabilities" });
  });

  it("complianceTabTarget", () => {
    expect(complianceTabTarget()).toEqual({ kind: "compliance" });
    expect(complianceTabTarget("iso27001")).toEqual({ kind: "compliance", framework: "iso27001" });
  });

  it("accessReviewTabTarget", () => {
    expect(accessReviewTabTarget()).toEqual({ kind: "access-review" });
    expect(jitAccessTabTarget()).toEqual({ kind: "jit-access" });
  });

  it("iacTabTarget", () => {
    expect(iacTabTarget()).toEqual({ kind: "iac" });
  });

  it("environmentDiffTabTarget carries the pair when given, and omits it otherwise", () => {
    expect(environmentDiffTabTarget()).toEqual({ kind: "environment-diff" });
    expect(environmentDiffTabTarget("acc-a", "acc-b")).toEqual({
      kind: "environment-diff",
      a: "acc-a",
      b: "acc-b",
    });
  });

  it("environmentsTabTarget", () => {
    expect(environmentsTabTarget()).toEqual({ kind: "environments" });
  });

  it("envFilesTabTarget", () => {
    expect(envFilesTabTarget()).toEqual({ kind: "env-files" });
  });

  it("probesTabTarget", () => {
    expect(probesTabTarget()).toEqual({ kind: "probes" });
    expect(heartbeatsTabTarget()).toEqual({ kind: "heartbeats" });
  });

  it("statusPagesTabTarget", () => {
    expect(statusPagesTabTarget()).toEqual({ kind: "status-pages" });
  });

  it("incidentsTabTarget omits incidentId for the list view", () => {
    expect(incidentsTabTarget()).toEqual({ kind: "incidents" });
    expect(incidentsTabTarget("inc-1")).toEqual({ kind: "incidents", incidentId: "inc-1" });
  });

  it("offboardingTabTarget omits offboardingId for the list view", () => {
    expect(offboardingTabTarget()).toEqual({ kind: "offboarding" });
    expect(offboardingTabTarget("off-1")).toEqual({ kind: "offboarding", offboardingId: "off-1" });
  });

  it("slosTabTarget omits sloId for the list view", () => {
    expect(slosTabTarget()).toEqual({ kind: "slos" });
    expect(slosTabTarget("slo-1")).toEqual({ kind: "slos", sloId: "slo-1" });
  });

  it("servicesTabTarget carries a service or the scorecards view", () => {
    expect(servicesTabTarget()).toEqual({ kind: "services" });
    expect(servicesTabTarget("svc-1")).toEqual({ kind: "services", serviceId: "svc-1" });
    expect(servicesTabTarget(undefined, "scorecards")).toEqual({
      kind: "services",
      view: "scorecards",
    });
    // A service wins over the view: the detail is reached from either.
    expect(servicesTabTarget("svc-1", "scorecards")).toEqual({
      kind: "services",
      serviceId: "svc-1",
    });
  });

  it("deliveryTabTarget carries no state", () => {
    expect(deliveryTabTarget()).toEqual({ kind: "delivery" });
  });

  it("workflowsTabTarget omits workflowId for the list view", () => {
    expect(workflowsTabTarget()).toEqual({ kind: "workflows" });
    expect(workflowsTabTarget("wf-1")).toEqual({ kind: "workflows", workflowId: "wf-1" });
  });

  it("costReportsTabTarget omits reportId for the list view", () => {
    expect(costReportsTabTarget()).toEqual({ kind: "cost-reports" });
    expect(costReportsTabTarget("r1")).toEqual({ kind: "cost-reports", reportId: "r1" });
  });

  it("invoicesTabTarget omits invoiceId for the list view", () => {
    expect(invoicesTabTarget()).toEqual({ kind: "invoices" });
    expect(invoicesTabTarget("inv-1")).toEqual({ kind: "invoices", invoiceId: "inv-1" });
  });

  it("resourceTabTarget normalizes id and defaults to details view", () => {
    expect(resourceTabTarget("acc-1", "arn%3Aaws", "aws", "ec2", "parent-1")).toEqual({
      kind: "resource",
      accountId: "acc-1",
      resourceId: "arn:aws",
      view: "details",
      pluginId: "aws",
      resourceTypeId: "ec2",
      parentResourceId: "parent-1",
    });
  });

  it("resourceTabTarget omits optional ids when not provided", () => {
    expect(resourceTabTarget("acc-1", "r")).toEqual({
      kind: "resource",
      accountId: "acc-1",
      resourceId: "r",
      view: "details",
    });
  });

  it("resourceSshTabTarget sets ssh view", () => {
    expect(resourceSshTabTarget("acc-1", "r", "aws", "ec2")).toEqual({
      kind: "resource",
      accountId: "acc-1",
      resourceId: "r",
      view: "ssh",
      pluginId: "aws",
      resourceTypeId: "ec2",
    });
  });

  it("resourceSshTabTarget can carry agent launch metadata", () => {
    expect(
      resourceSshTabTarget("acc-1", "r", "aws", "ec2", {
        agentSessionId: "session-1",
        initialCommand: "codex",
        initialCwd: "~/repo",
      }),
    ).toEqual({
      kind: "resource",
      accountId: "acc-1",
      resourceId: "r",
      view: "ssh",
      pluginId: "aws",
      resourceTypeId: "ec2",
      agentSessionId: "session-1",
      initialCommand: "codex",
      initialCwd: "~/repo",
    });
  });

  it("resourceSftpTabTarget sets sftp view", () => {
    expect(resourceSftpTabTarget("acc-1", "r")).toEqual({
      kind: "resource",
      accountId: "acc-1",
      resourceId: "r",
      view: "sftp",
    });
  });
});

describe("navigateToWorkspaceTarget", () => {
  beforeEach(() => {
    useUIStore.setState({ workspaceTabs: [], activeWorkspaceTabId: null, tabsHydrated: false });
  });

  const getNavigateArgs = (_: unknown, replace?: boolean) => ({
    to: "/dashboard",
    ...(replace ? { replace: true } : {}),
  });

  it("reuse-active mode opens in active tab and navigates", () => {
    const navigate = vi.fn();
    navigateToWorkspaceTarget(navigate, dashboardTabTarget("main"), getNavigateArgs, {
      label: "Home",
    });
    expect(useUIStore.getState().workspaceTabs).toHaveLength(1);
    expect(navigate).toHaveBeenCalledWith({ to: "/dashboard" });
  });

  it("pin mode pins a new tab", () => {
    const navigate = vi.fn();
    navigateToWorkspaceTarget(navigate, accountTabTarget("acc-1"), getNavigateArgs, {
      mode: "pin",
      label: "Acc",
    });
    expect(useUIStore.getState().workspaceTabs).toHaveLength(1);
    expect(useUIStore.getState().workspaceTabs[0]!.title).toBe("Acc");
  });

  it("passes replace through to navigate args", () => {
    const navigate = vi.fn();
    navigateToWorkspaceTarget(navigate, dashboardTabTarget("main"), getNavigateArgs, {
      replace: true,
    });
    expect(navigate).toHaveBeenCalledWith({ to: "/dashboard", replace: true });
  });

  it("works without options (defaults to reuse-active, no label)", () => {
    const navigate = vi.fn();
    navigateToWorkspaceTarget(navigate, dashboardTabTarget("main"), getNavigateArgs);
    expect(useUIStore.getState().workspaceTabs).toHaveLength(1);
    expect(navigate).toHaveBeenCalled();
  });

  it("pin mode without label still pins", () => {
    const navigate = vi.fn();
    navigateToWorkspaceTarget(navigate, accountTabTarget("acc-2"), getNavigateArgs, {
      mode: "pin",
    });
    expect(useUIStore.getState().workspaceTabs).toHaveLength(1);
  });
});

/**
 * The single-tab-with-remembered-state pattern, as used by Deploy and
 * Settings: one tab id regardless of the state field, but the field IS
 * compared, so the route sync records it and reactivating the tab restores it.
 * Getting either half wrong is silent: a tab per report, or a report that
 * vanishes on reload.
 */
describe("cost-canvases tab identity", () => {
  it("uses one tab id whatever canvas is open", () => {
    expect(getWorkspaceTabId(costCanvasesTabTarget())).toBe("cost-canvases");
    expect(getWorkspaceTabId(costCanvasesTabTarget("c1"))).toBe("cost-canvases");
  });

  it("has a fallback title", () => {
    expect(getWorkspaceTabFallbackTitle(costCanvasesTabTarget())).toBe("Canvases");
  });

  it("compares the canvas so the route sync retargets the open tab", () => {
    expect(workspaceTabTargetsEqual(costCanvasesTabTarget("c1"), costCanvasesTabTarget("c1"))).toBe(
      true,
    );
    expect(workspaceTabTargetsEqual(costCanvasesTabTarget("c1"), costCanvasesTabTarget("c2"))).toBe(
      false,
    );
    expect(workspaceTabTargetsEqual(costCanvasesTabTarget(), costCanvasesTabTarget("c1"))).toBe(
      false,
    );
  });
});

describe("cost-reports tab identity", () => {
  it("uses one tab id whatever report is open", () => {
    expect(getWorkspaceTabId(costReportsTabTarget())).toBe("cost-reports");
    expect(getWorkspaceTabId(costReportsTabTarget("r1"))).toBe("cost-reports");
  });

  it("has a fallback title", () => {
    expect(getWorkspaceTabFallbackTitle(costReportsTabTarget())).toBe("Reports");
  });

  it("compares the report so the route sync retargets the open tab", () => {
    expect(workspaceTabTargetsEqual(costReportsTabTarget("r1"), costReportsTabTarget("r1"))).toBe(
      true,
    );
    expect(workspaceTabTargetsEqual(costReportsTabTarget("r1"), costReportsTabTarget("r2"))).toBe(
      false,
    );
    expect(workspaceTabTargetsEqual(costReportsTabTarget(), costReportsTabTarget("r1"))).toBe(
      false,
    );
  });

  it("is never equal to another kind", () => {
    expect(workspaceTabTargetsEqual(costReportsTabTarget(), { kind: "costs" })).toBe(false);
  });
});

describe("resource-reports tab identity", () => {
  it("omits reportId for the list view", () => {
    expect(resourceReportsTabTarget()).toEqual({ kind: "resource-reports" });
    expect(resourceReportsTabTarget("r1")).toEqual({ kind: "resource-reports", reportId: "r1" });
  });

  it("uses one tab id whatever report is open", () => {
    expect(getWorkspaceTabId(resourceReportsTabTarget())).toBe("resource-reports");
    expect(getWorkspaceTabId(resourceReportsTabTarget("r1"))).toBe("resource-reports");
  });

  it("has a fallback title", () => {
    expect(getWorkspaceTabFallbackTitle(resourceReportsTabTarget())).toBe("Resource reports");
  });

  it("compares the report so the route sync retargets the open tab", () => {
    expect(
      workspaceTabTargetsEqual(resourceReportsTabTarget("r1"), resourceReportsTabTarget("r1")),
    ).toBe(true);
    expect(
      workspaceTabTargetsEqual(resourceReportsTabTarget("r1"), resourceReportsTabTarget("r2")),
    ).toBe(false);
    expect(
      workspaceTabTargetsEqual(resourceReportsTabTarget(), resourceReportsTabTarget("r1")),
    ).toBe(false);
  });

  it("is never equal to a cost reports tab on the same report", () => {
    expect(
      workspaceTabTargetsEqual(resourceReportsTabTarget("r1"), costReportsTabTarget("r1")),
    ).toBe(false);
  });
});

describe("invoices tab identity", () => {
  it("uses one tab id whatever invoice is open", () => {
    expect(getWorkspaceTabId(invoicesTabTarget())).toBe("invoices");
    expect(getWorkspaceTabId(invoicesTabTarget("inv-1"))).toBe("invoices");
  });

  it("has a fallback title matching both sidebars' label", () => {
    expect(getWorkspaceTabFallbackTitle(invoicesTabTarget())).toBe("Invoices");
  });

  it("compares the invoice so the route sync retargets the open tab", () => {
    expect(workspaceTabTargetsEqual(invoicesTabTarget("i1"), invoicesTabTarget("i1"))).toBe(true);
    expect(workspaceTabTargetsEqual(invoicesTabTarget("i1"), invoicesTabTarget("i2"))).toBe(false);
    expect(workspaceTabTargetsEqual(invoicesTabTarget(), invoicesTabTarget("i1"))).toBe(false);
  });

  it("is never equal to another kind", () => {
    expect(workspaceTabTargetsEqual(invoicesTabTarget(), { kind: "cost-reports" })).toBe(false);
  });
});

describe("hosting tab identity", () => {
  it("is one Hosting tab and one tab per project", () => {
    expect(hostingTabTarget()).toEqual({ kind: "hosting" });
    expect(getWorkspaceTabId(hostingTabTarget())).toBe("hosting");
    expect(projectTabTarget("p-1")).toEqual({ kind: "project", projectId: "p-1" });
    expect(projectTabTarget("p-1", "env-2")).toEqual({
      kind: "project",
      projectId: "p-1",
      environmentId: "env-2",
    });
    // The environment is remembered state: the same tab whatever it shows.
    expect(getWorkspaceTabId(projectTabTarget("p-1"))).toBe("project:p-1");
    expect(getWorkspaceTabId(projectTabTarget("p-1", "env-2"))).toBe("project:p-1");
    expect(getWorkspaceTabId(projectTabTarget("p-2"))).toBe("project:p-2");
  });

  it("has fallback titles", () => {
    expect(getWorkspaceTabFallbackTitle(hostingTabTarget())).toBe("Hosting");
    expect(getWorkspaceTabFallbackTitle(projectTabTarget("p-1"))).toBe("Project");
  });

  it("compares the environment so the route sync records it", () => {
    expect(workspaceTabTargetsEqual(hostingTabTarget(), hostingTabTarget())).toBe(true);
    expect(workspaceTabTargetsEqual(projectTabTarget("p-1"), projectTabTarget("p-1"))).toBe(true);
    expect(
      workspaceTabTargetsEqual(projectTabTarget("p-1", "e"), projectTabTarget("p-1", "e")),
    ).toBe(true);
    expect(workspaceTabTargetsEqual(projectTabTarget("p-1"), projectTabTarget("p-1", "e"))).toBe(
      false,
    );
    expect(workspaceTabTargetsEqual(projectTabTarget("p-1"), projectTabTarget("p-2"))).toBe(false);
    expect(workspaceTabTargetsEqual(projectTabTarget("p-1"), hostingTabTarget())).toBe(false);
  });
});

describe("apps tab identity", () => {
  it("is a view of the host, distinct from its other tabs", () => {
    const apps = resourceAppsTabTarget("acc-1", "res-1");
    expect(getWorkspaceTabId(apps)).toBe("resource:acc-1:res-1:apps");
    expect(getWorkspaceTabFallbackTitle(apps)).toBe("Apps");
    expect(workspaceTabTargetsEqual(apps, resourceSshTabTarget("acc-1", "res-1"))).toBe(false);
    expect(workspaceTabTargetsEqual(apps, resourceAppsTabTarget("acc-1", "res-1"))).toBe(true);
  });
});

describe("tab icons", () => {
  beforeEach(() => {
    useUIStore.setState({ workspaceTabs: [], activeWorkspaceTabId: null });
  });

  const openTab = () => {
    useUIStore
      .getState()
      .createWorkspaceTabInstance(resourceAppsTabTarget("acc-1", "res-1"), "Apps");
    return useUIStore.getState().workspaceTabs[0]!.id;
  };

  it("sets and clears the icon on a tab", () => {
    const id = openTab();
    useUIStore.getState().setWorkspaceTabIcon(id, "data:image/png;base64,AAA");
    expect(useUIStore.getState().workspaceTabs[0]?.icon).toBe("data:image/png;base64,AAA");

    useUIStore.getState().setWorkspaceTabIcon(id, undefined);
    expect(useUIStore.getState().workspaceTabs[0]).not.toHaveProperty("icon");
  });

  it("leaves other tabs alone", () => {
    const first = openTab();
    useUIStore.getState().createWorkspaceTabInstance(resourceSshTabTarget("acc-1", "res-1"), "SSH");
    useUIStore.getState().setWorkspaceTabIcon(first, "data:image/png;base64,AAA");
    const icons = useUIStore.getState().workspaceTabs.map((tab) => tab.icon);
    expect(icons.filter(Boolean)).toHaveLength(1);
  });

  it("survives a title change", () => {
    // A remote window retitles constantly (every document it opens) and the
    // icon must not blink out each time.
    const id = openTab();
    useUIStore.getState().setWorkspaceTabIcon(id, "data:image/png;base64,AAA");
    useUIStore.getState().setWorkspaceTabTitle(id, "Files");
    expect(useUIStore.getState().workspaceTabs[0]).toMatchObject({
      title: "Files",
      icon: "data:image/png;base64,AAA",
    });
  });

  it("survives the reload path that rebuilds every tab", () => {
    const id = openTab();
    useUIStore.getState().setWorkspaceTabIcon(id, "data:image/png;base64,AAA");
    const tabs = useUIStore.getState().workspaceTabs;
    useUIStore.getState().replaceWorkspaceTabs(tabs, id);
    expect(useUIStore.getState().workspaceTabs[0]?.icon).toBe("data:image/png;base64,AAA");
  });
});

describe("k8s-efficiency tab identity", () => {
  it("uses one tab id whatever report is open", () => {
    expect(getWorkspaceTabId(k8sEfficiencyTabTarget())).toBe("k8s-efficiency");
    expect(getWorkspaceTabId(k8sEfficiencyTabTarget("r1"))).toBe("k8s-efficiency");
  });

  it("has a fallback title", () => {
    expect(getWorkspaceTabFallbackTitle(k8sEfficiencyTabTarget())).toBe("Kubernetes efficiency");
  });

  it("compares the report so the route sync retargets the open tab", () => {
    expect(
      workspaceTabTargetsEqual(k8sEfficiencyTabTarget("r1"), k8sEfficiencyTabTarget("r1")),
    ).toBe(true);
    expect(
      workspaceTabTargetsEqual(k8sEfficiencyTabTarget("r1"), k8sEfficiencyTabTarget("r2")),
    ).toBe(false);
    expect(workspaceTabTargetsEqual(k8sEfficiencyTabTarget(), k8sEfficiencyTabTarget("r1"))).toBe(
      false,
    );
  });
});
