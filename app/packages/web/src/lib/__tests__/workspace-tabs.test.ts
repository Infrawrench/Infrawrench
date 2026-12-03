import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPinWorkspaceTab = vi.fn();
const mockOpenInActiveWorkspaceTab = vi.fn();

// Mock the @infrawrench/ui module before importing the module under test
vi.mock("@infrawrench/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@infrawrench/ui")>();
  return {
    ...actual,
    normalizeResourceId: (id: string) => decodeURIComponent(id),
    useUIStore: {
      getState: () => ({
        pinWorkspaceTab: mockPinWorkspaceTab,
        openInActiveWorkspaceTab: mockOpenInActiveWorkspaceTab,
      }),
    },
  };
});

import {
  dashboardTabTarget,
  accountTabTarget,
  resourceTabTarget,
  resourceSshTabTarget,
  resourceSftpTabTarget,
  resourceAppsTabTarget,
  costReportsTabTarget,
  resourceReportsTabTarget,
  migrationEstimatesTabTarget,
  costCanvasesTabTarget,
  k8sEfficiencyTabTarget,
  invoicesTabTarget,
  workflowsTabTarget,
  getWorkspaceNavigateArgs,
  isRouteHostedTabPanel,
  navigateToWorkspaceTarget,
  syncWorkspaceRouteFromPath,
} from "../workspace-tabs";
import { getWorkspaceTabId } from "@infrawrench/ui";

// Mock window.location for getWorkspaceNavigateArgs (reads orgId from URL)
beforeEach(() => {
  (globalThis as Record<string, unknown>).window = {
    location: { pathname: "/org/test-org/dashboard/d1", search: "" },
  };
});

describe("dashboardTabTarget", () => {
  it("returns a dashboard target", () => {
    expect(dashboardTabTarget("d1")).toEqual({ kind: "dashboard", dashboardId: "d1" });
  });
});

describe("accountTabTarget", () => {
  it("returns an account target", () => {
    expect(accountTabTarget("a1")).toEqual({ kind: "account", accountId: "a1" });
  });
});

describe("resourceTabTarget", () => {
  it("returns a resource target with details view", () => {
    expect(resourceTabTarget("a1", "r1")).toEqual({
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "details",
    });
  });
});

describe("resourceSshTabTarget", () => {
  it("returns a resource target with ssh view", () => {
    expect(resourceSshTabTarget("a1", "r1")).toEqual({
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "ssh",
    });
  });
});

describe("resourceSftpTabTarget", () => {
  it("returns a resource target with sftp view", () => {
    expect(resourceSftpTabTarget("a1", "r1")).toEqual({
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "sftp",
    });
  });
});

describe("resourceAppsTabTarget", () => {
  it("returns a resource target with the apps view", () => {
    expect(resourceAppsTabTarget("a1", "r1", "ssh", "server")).toEqual({
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "apps",
      pluginId: "ssh",
      resourceTypeId: "server",
    });
  });

  it("is its own tab, separate from the host's SSH and details tabs", () => {
    // One tab per view: the launcher for a machine sits alongside its terminal
    // rather than replacing it.
    const apps = getWorkspaceTabId(resourceAppsTabTarget("a1", "r1"));
    expect(apps).not.toBe(getWorkspaceTabId(resourceSshTabTarget("a1", "r1")));
    expect(apps).not.toBe(getWorkspaceTabId(resourceTabTarget("a1", "r1")));
    expect(apps.endsWith(":apps")).toBe(true);
  });
});

describe("getWorkspaceNavigateArgs", () => {
  it("returns dashboard route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "dashboard", dashboardId: "d1" });
    expect(args).toEqual({
      to: "/org/$orgId/dashboard/$dashboardId",
      params: { orgId: "test-org", dashboardId: "d1" },
    });
  });

  it("returns account route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "account", accountId: "a1" });
    expect(args).toEqual({
      to: "/org/$orgId/accounts/$accountId",
      params: { orgId: "test-org", accountId: "a1" },
    });
  });

  it("returns probes route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "probes" });
    expect(args).toEqual({
      to: "/org/$orgId/probes",
      params: { orgId: "test-org" },
    });
  });

  it("returns env-files route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "env-files" });
    expect(args).toEqual({
      to: "/org/$orgId/env-files",
      params: { orgId: "test-org" },
    });
  });

  it("returns heartbeats route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "heartbeats" });
    expect(args).toEqual({
      to: "/org/$orgId/heartbeats",
      params: { orgId: "test-org" },
    });
  });

  it("returns status-pages route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "status-pages" });
    expect(args).toEqual({
      to: "/org/$orgId/status-pages",
      params: { orgId: "test-org" },
    });
  });

  it("returns price catalog route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "price-catalog" });
    expect(args).toEqual({
      to: "/org/$orgId/price-catalog",
      params: { orgId: "test-org" },
    });
  });

  it("returns quotas route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "quotas" });
    expect(args).toEqual({
      to: "/org/$orgId/quotas",
      params: { orgId: "test-org" },
    });
  });

  it("returns incidents list route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "incidents" });
    expect(args).toEqual({
      to: "/org/$orgId/incidents",
      params: { orgId: "test-org" },
    });
  });

  it("returns incident detail route args when the tab remembers one", () => {
    const args = getWorkspaceNavigateArgs({ kind: "incidents", incidentId: "inc-1" });
    expect(args).toEqual({
      to: "/org/$orgId/incidents/$incidentId",
      params: { orgId: "test-org", incidentId: "inc-1" },
    });
  });

  it("returns offboarding list and checklist route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "offboarding" })).toEqual({
      to: "/org/$orgId/offboarding",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs({ kind: "offboarding", offboardingId: "off-1" })).toEqual({
      to: "/org/$orgId/offboarding/$offboardingId",
      params: { orgId: "test-org", offboardingId: "off-1" },
    });
  });

  it("returns slos list route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "slos" })).toEqual({
      to: "/org/$orgId/slos",
      params: { orgId: "test-org" },
    });
  });

  it("returns SLO detail route args when the tab remembers one", () => {
    expect(getWorkspaceNavigateArgs({ kind: "slos", sloId: "slo-1" })).toEqual({
      to: "/org/$orgId/slos/$sloId",
      params: { orgId: "test-org", sloId: "slo-1" },
    });
  });

  it("returns services list route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "services" })).toEqual({
      to: "/org/$orgId/services",
      params: { orgId: "test-org" },
    });
  });

  it("returns service detail route args when the tab remembers one", () => {
    expect(getWorkspaceNavigateArgs({ kind: "services", serviceId: "svc-1" })).toEqual({
      to: "/org/$orgId/services/$serviceId",
      params: { orgId: "test-org", serviceId: "svc-1" },
    });
  });

  it("returns the scorecards view route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "services", view: "scorecards" })).toEqual({
      to: "/org/$orgId/services/scorecards",
      params: { orgId: "test-org" },
    });
  });

  it("returns ci route args, with the open run as a path segment", () => {
    expect(getWorkspaceNavigateArgs({ kind: "ci" })).toEqual({
      to: "/org/$orgId/ci",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs({ kind: "ci", runId: "run-1" })).toEqual({
      to: "/org/$orgId/ci/$runId",
      params: { orgId: "test-org", runId: "run-1" },
    });
  });

  it("returns hosting route args, the project as a path segment and its environment as a query value", () => {
    expect(getWorkspaceNavigateArgs({ kind: "hosting" })).toEqual({
      to: "/org/$orgId/hosting",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs({ kind: "project", projectId: "p-1" })).toEqual({
      to: "/org/$orgId/hosting/$projectId",
      params: { orgId: "test-org", projectId: "p-1" },
    });
    expect(
      getWorkspaceNavigateArgs({ kind: "project", projectId: "p-1", environmentId: "env-2" }),
    ).toEqual({
      to: "/org/$orgId/hosting/$projectId",
      params: { orgId: "test-org", projectId: "p-1" },
      search: { environment: "env-2" },
    });
  });

  it("returns delivery route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "delivery" })).toEqual({
      to: "/org/$orgId/delivery",
      params: { orgId: "test-org" },
    });
  });

  it("returns workflows list route args", () => {
    const args = getWorkspaceNavigateArgs({ kind: "workflows" });
    expect(args).toEqual({
      to: "/org/$orgId/workflows",
      params: { orgId: "test-org" },
    });
  });

  it("returns workflow detail route args when the tab remembers one", () => {
    const args = getWorkspaceNavigateArgs({ kind: "workflows", workflowId: "wf-1" });
    expect(args).toEqual({
      to: "/org/$orgId/workflows/$workflowId",
      params: { orgId: "test-org", workflowId: "wf-1" },
    });
  });

  it("returns resource route args with ssh hash (fallback without pluginId)", () => {
    const args = getWorkspaceNavigateArgs({
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "ssh",
    });
    expect(args).toMatchObject({
      to: "/org/$orgId/accounts/$accountId",
      params: { orgId: "test-org", accountId: "a1" },
      hash: "ssh",
    });
  });

  it("returns resource route args with ssh hash (with pluginId/resourceTypeId)", () => {
    const args = getWorkspaceNavigateArgs({
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "ssh",
      pluginId: "aws",
      resourceTypeId: "ec2-instance",
    });
    expect(args).toMatchObject({
      to: "/org/$orgId/resources/$pluginId/$resourceTypeId/$resourceId",
      params: {
        orgId: "test-org",
        pluginId: "aws",
        resourceTypeId: "ec2-instance",
        resourceId: "r1",
      },
      search: { accountId: "a1" },
      hash: "ssh",
    });
  });

  it("includes agent SSH key metadata in resource search params", () => {
    const args = getWorkspaceNavigateArgs(
      resourceSshTabTarget("a1", "r1", "digitalocean", "droplet", {
        agentSessionId: "session-1",
        sshKeyId: "agent-key-1",
        sshKeyName: "infrawrench-agent",
      }),
    );

    expect(args).toMatchObject({
      to: "/org/$orgId/resources/$pluginId/$resourceTypeId/$resourceId",
      search: {
        accountId: "a1",
        agentSession: "session-1",
        sshKeyId: "agent-key-1",
        sshKeyName: "infrawrench-agent",
      },
      hash: "ssh",
    });
  });

  it("returns resource route args with the apps hash", () => {
    const args = getWorkspaceNavigateArgs({
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "apps",
      pluginId: "ssh",
      resourceTypeId: "server",
    });
    expect(args).toMatchObject({ hash: "apps" });
  });

  it("routes a window tab to its resource with the window in the query", () => {
    const args = getWorkspaceNavigateArgs({
      kind: "linux-app",
      accountId: "acc-1",
      resourceId: "res-1",
      sessionId: "sess-9",
      windowId: 4,
      pluginId: "gcp",
      resourceTypeId: "compute-instance",
    });
    expect(args).toMatchObject({
      hash: "window",
      // A number, not a string: the router JSON-encodes search values, so "4"
      // reaches the URL as %224%22 and reads back out of the query string with
      // its quotes on, which made the window unidentifiable and sent the tab
      // to the resource detail.
      search: { window: 4, session: "sess-9", accountId: "acc-1" },
    });
  });

  it("reads a window id back whether or not the router quoted it", () => {
    for (const raw of ["window=4", "window=%224%22"]) {
      const target = syncWorkspaceRouteFromPath(
        "/org/o1/resources/hetzner/server/res-1",
        "#window",
        `?accountId=acc-1&session=sess-9&${raw}`,
      );
      expect(target).toMatchObject({ kind: "linux-app", windowId: 4 });
    }
  });

  it("addresses a window tab with the host's own plugin, not a guessed one", () => {
    // Any host with a shell can run applications. Assuming ssh/server built a
    // URL for a resource that does not exist, and the tab rendered "Resource
    // not found" instead of the window.
    const args = getWorkspaceNavigateArgs({
      kind: "linux-app",
      accountId: "acc-1",
      resourceId: "res-1",
      sessionId: "sess-9",
      windowId: 4,
      pluginId: "hetzner",
      resourceTypeId: "server",
    });
    expect(args.params).toMatchObject({ pluginId: "hetzner", resourceTypeId: "server" });
  });

  it("falls back to the account when a window tab has no plugin to address", () => {
    // Better an honest address than a wrong one: a target with no plugin can
    // only come from an older build, and guessing is what broke this before.
    const args = getWorkspaceNavigateArgs({
      kind: "linux-app",
      accountId: "acc-1",
      resourceId: "res-1",
      sessionId: "sess-9",
      windowId: 4,
    });
    expect(args).toMatchObject({
      to: "/org/$orgId/accounts/$accountId",
      params: { accountId: "acc-1" },
    });
  });

  it("recovers the plugin from the path when syncing a window URL", () => {
    const target = syncWorkspaceRouteFromPath(
      "/org/o1/resources/hetzner/server/res-1",
      "#window",
      "?accountId=acc-1&window=4&session=sess-9",
    );
    expect(target).toMatchObject({
      kind: "linux-app",
      pluginId: "hetzner",
      resourceTypeId: "server",
      windowId: 4,
    });
  });

  it("answers null for a window hash without an identifiable window", () => {
    // Mid-navigation the router's hash can be ahead of the query string
    // (@tanstack/history flushes history.pushState asynchronously) so
    // "#window with no window" is a transient inconsistency, not a request
    // for the resource page. Demoting to the resource detail here is what
    // replaced a freshly launched app's tab with the VM info page.
    expect(
      syncWorkspaceRouteFromPath(
        "/org/o1/resources/hetzner/server/res-1",
        "#window",
        "?accountId=acc-1",
      ),
    ).toBeNull();
    expect(
      syncWorkspaceRouteFromPath(
        "/org/o1/resources/hetzner/server/res-1",
        "#window",
        "?accountId=acc-1&window=4",
      ),
    ).toBeNull();
  });

  it("returns resource route args with sftp hash", () => {
    const args = getWorkspaceNavigateArgs({
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "sftp",
    });
    expect(args).toMatchObject({ hash: "sftp" });
  });

  it("returns home and product route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "home" })).toEqual({
      to: "/org/$orgId/home",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs({ kind: "home", productId: "costs" })).toEqual({
      to: "/org/$orgId/home/$productId",
      params: { orgId: "test-org", productId: "costs" },
    });
  });

  it("returns wallboard route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "wallboard" })).toEqual({
      to: "/org/$orgId/wallboard",
      params: { orgId: "test-org" },
    });
  });

  it("returns calendar route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "calendar" })).toEqual({
      to: "/org/$orgId/calendar",
      params: { orgId: "test-org" },
    });
  });

  it("returns runbooks route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "runbooks" })).toEqual({
      to: "/org/$orgId/runbooks",
      params: { orgId: "test-org" },
    });
  });

  it("returns query-monitors route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "query-monitors" })).toEqual({
      to: "/org/$orgId/query-monitors",
      params: { orgId: "test-org" },
    });
  });

  it("returns backups route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "backups" })).toEqual({
      to: "/org/$orgId/backups",
      params: { orgId: "test-org" },
    });
  });

  it("returns posture route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "posture" })).toEqual({
      to: "/org/$orgId/posture",
      params: { orgId: "test-org" },
    });
  });

  it("returns quantum readiness route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "crypto" })).toEqual({
      to: "/org/$orgId/crypto",
      params: { orgId: "test-org" },
    });
  });

  it("returns vulnerabilities route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "vulnerabilities" })).toEqual({
      to: "/org/$orgId/vulnerabilities",
      params: { orgId: "test-org" },
    });
  });

  it("returns compliance route args, with the framework as a path segment", () => {
    expect(getWorkspaceNavigateArgs({ kind: "compliance" })).toEqual({
      to: "/org/$orgId/compliance",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs({ kind: "compliance", framework: "iso27001" })).toEqual({
      to: "/org/$orgId/compliance/$framework",
      params: { orgId: "test-org", framework: "iso27001" },
    });
  });

  it("returns access review route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "access-review" })).toEqual({
      to: "/org/$orgId/access-review",
      params: { orgId: "test-org" },
    });
  });

  it("returns just-in-time access route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "jit-access" })).toEqual({
      to: "/org/$orgId/jit-access",
      params: { orgId: "test-org" },
    });
  });

  it("returns dns route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "dns" })).toEqual({
      to: "/org/$orgId/dns",
      params: { orgId: "test-org" },
    });
  });

  it("returns iac route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "iac" })).toEqual({
      to: "/org/$orgId/iac",
      params: { orgId: "test-org" },
    });
  });

  it("carries the environment diff pair as query parameters", () => {
    expect(getWorkspaceNavigateArgs({ kind: "environment-diff" })).toEqual({
      to: "/org/$orgId/environment-diff",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs({ kind: "environment-diff", a: "acc-a", b: "acc-b" })).toEqual({
      to: "/org/$orgId/environment-diff",
      params: { orgId: "test-org" },
      search: { a: "acc-a", b: "acc-b" },
    });
  });

  it("returns environments route args", () => {
    expect(getWorkspaceNavigateArgs({ kind: "environments" })).toEqual({
      to: "/org/$orgId/environments",
      params: { orgId: "test-org" },
    });
  });

  it("sets replace when requested", () => {
    const args = getWorkspaceNavigateArgs({ kind: "dashboard", dashboardId: "d1" }, true);
    expect(args.replace).toBe(true);
  });
});

describe("syncWorkspaceRouteFromPath", () => {
  it("returns null for root path", () => {
    expect(syncWorkspaceRouteFromPath("/")).toBeNull();
  });

  it("parses org-scoped dashboard path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/dashboard/d1")).toEqual({
      kind: "dashboard",
      dashboardId: "d1",
    });
  });

  it("parses org-scoped accounts path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/accounts/a1")).toEqual({
      kind: "account",
      accountId: "a1",
    });
  });

  it("parses the org-scoped home and product paths", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/home")).toEqual({ kind: "home" });
    expect(syncWorkspaceRouteFromPath("/org/test-org/home/costs")).toEqual({
      kind: "home",
      productId: "costs",
    });
    expect(syncWorkspaceRouteFromPath("/org/test-org/home/nope")).toEqual({ kind: "home" });
  });

  it("parses the org-scoped wallboard path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/wallboard")).toEqual({ kind: "wallboard" });
  });

  it("parses the org-scoped calendar path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/calendar")).toEqual({ kind: "calendar" });
  });

  it("parses the org-scoped runbooks path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/runbooks")).toEqual({ kind: "runbooks" });
  });

  it("parses the org-scoped query-monitors path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/query-monitors")).toEqual({
      kind: "query-monitors",
    });
  });

  it("parses the org-scoped backups path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/backups")).toEqual({ kind: "backups" });
  });

  it("parses the org-scoped posture path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/posture")).toEqual({ kind: "posture" });
  });

  it("parses the org-scoped quantum readiness path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/crypto")).toEqual({ kind: "crypto" });
  });

  it("parses the org-scoped vulnerabilities path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/vulnerabilities")).toEqual({
      kind: "vulnerabilities",
    });
  });

  it("parses the org-scoped compliance paths", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/compliance")).toEqual({ kind: "compliance" });
    expect(syncWorkspaceRouteFromPath("/org/test-org/compliance/soc2")).toEqual({
      kind: "compliance",
      framework: "soc2",
    });
  });

  it("parses the org-scoped access review path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/access-review")).toEqual({
      kind: "access-review",
    });
  });

  it("parses the org-scoped just-in-time access path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/jit-access")).toEqual({
      kind: "jit-access",
    });
  });

  it("parses the org-scoped dns path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/dns")).toEqual({ kind: "dns" });
  });

  it("parses the org-scoped iac path", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/iac")).toEqual({ kind: "iac" });
  });

  it("parses the environment diff path, with and without a pair", () => {
    expect(syncWorkspaceRouteFromPath("/org/test-org/environment-diff", undefined, "")).toEqual({
      kind: "environment-diff",
    });
    expect(
      syncWorkspaceRouteFromPath("/org/test-org/environment-diff", undefined, "?a=acc-a&b=acc-b"),
    ).toEqual({ kind: "environment-diff", a: "acc-a", b: "acc-b" });
  });

  it("parses the environments path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/environments")).toEqual({
      kind: "environments",
    });
  });

  // `/environments` and `/environment-diff` are distinct segments; a prefix
  // match would have swallowed one into the other.
  it("does not confuse environments with the environment diff", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/environment-diff", undefined, "")).toEqual({
      kind: "environment-diff",
    });
  });

  it("parses the probes path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/probes")).toEqual({ kind: "probes" });
  });

  it("parses the env-files path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/env-files")).toEqual({ kind: "env-files" });
  });

  it("parses the heartbeats path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/heartbeats")).toEqual({ kind: "heartbeats" });
  });

  it("parses the status-pages path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/status-pages")).toEqual({
      kind: "status-pages",
    });
  });

  it("parses the quotas path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/quotas")).toEqual({ kind: "quotas" });
  });

  it("parses the price catalog path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/price-catalog")).toEqual({
      kind: "price-catalog",
    });
  });

  it("parses the incidents list path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/incidents")).toEqual({ kind: "incidents" });
  });

  it("parses an incident detail path back onto the same tab", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/incidents/inc-1")).toEqual({
      kind: "incidents",
      incidentId: "inc-1",
    });
  });

  it("parses the offboarding paths back onto one tab", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/offboarding")).toEqual({ kind: "offboarding" });
    expect(syncWorkspaceRouteFromPath("/org/myorg/offboarding/off-1")).toEqual({
      kind: "offboarding",
      offboardingId: "off-1",
    });
  });

  it("parses the delivery path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/delivery")).toEqual({ kind: "delivery" });
  });

  it("parses the hosting paths, a project per tab with its environment", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/hosting")).toEqual({ kind: "hosting" });
    expect(syncWorkspaceRouteFromPath("/org/myorg/hosting/p-1", undefined, "")).toEqual({
      kind: "project",
      projectId: "p-1",
    });
    expect(
      syncWorkspaceRouteFromPath("/org/myorg/hosting/p-1", undefined, "?environment=env-2"),
    ).toEqual({ kind: "project", projectId: "p-1", environmentId: "env-2" });
    // A value the router JSON-quoted reads back without its quotes.
    expect(
      syncWorkspaceRouteFromPath("/org/myorg/hosting/p-1", undefined, "?environment=%2242%22"),
    ).toEqual({ kind: "project", projectId: "p-1", environmentId: "42" });
  });

  it("parses the ci paths", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/ci")).toEqual({ kind: "ci" });
    expect(syncWorkspaceRouteFromPath("/org/myorg/ci/run-1")).toEqual({
      kind: "ci",
      runId: "run-1",
    });
  });

  it("parses the slos list path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/slos")).toEqual({ kind: "slos" });
  });

  it("parses an SLO detail path back onto the same tab", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/slos/slo-1")).toEqual({
      kind: "slos",
      sloId: "slo-1",
    });
  });

  it("parses the services list path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/services")).toEqual({ kind: "services" });
  });

  it("parses a service detail path back onto the same tab", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/services/svc-1")).toEqual({
      kind: "services",
      serviceId: "svc-1",
    });
  });

  it("parses the scorecards view path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/services/scorecards")).toEqual({
      kind: "services",
      view: "scorecards",
    });
  });

  it("parses the workflows list path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/workflows")).toEqual({ kind: "workflows" });
  });

  it("parses a workflow detail path back onto the same tab", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/workflows/wf-1")).toEqual({
      kind: "workflows",
      workflowId: "wf-1",
    });
  });

  it("parses the chat list path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/chat")).toEqual({ kind: "chat" });
  });

  it("parses a chat conversation path", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/chat/c1")).toEqual({
      kind: "chat",
      conversationId: "c1",
    });
  });

  it("parses agent SSH key metadata from resource search params", () => {
    (globalThis as Record<string, unknown>).window = {
      location: {
        pathname: "/org/myorg/resources/digitalocean/droplet/r1",
        search:
          "?accountId=a1&agentSession=session-1&sshKeyId=agent-key-1&sshKeyName=infrawrench-agent",
      },
    };

    expect(
      syncWorkspaceRouteFromPath("/org/myorg/resources/digitalocean/droplet/r1", "#ssh"),
    ).toEqual({
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "ssh",
      pluginId: "digitalocean",
      resourceTypeId: "droplet",
      agentSessionId: "session-1",
      sshKeyId: "agent-key-1",
      sshKeyName: "infrawrench-agent",
    });
  });

  it("prefers an explicitly passed search string over window.location", () => {
    const result = syncWorkspaceRouteFromPath(
      "/org/myorg/resources/digitalocean/droplet/r1",
      "#ssh",
      "?accountId=a1&agentSession=session-1",
    );
    expect(result).toMatchObject({
      kind: "resource",
      accountId: "a1",
      view: "ssh",
      agentSessionId: "session-1",
    });
  });

  it("decodes the resource ID exactly once", () => {
    // A resource ID literally containing "%2F" arrives in the path as
    // "%252F"; decoding twice would corrupt it into "/".
    const result = syncWorkspaceRouteFromPath("/org/myorg/resources/p/t/ns%252Fname");
    expect(result).toMatchObject({ kind: "resource", resourceId: "ns%2Fname" });
  });

  it("tolerates a missing window (SSR) when no search string is passed", () => {
    delete (globalThis as Record<string, unknown>).window;
    const result = syncWorkspaceRouteFromPath(
      "/org/myorg/resources/digitalocean/droplet/r1",
      "#ssh",
    );
    expect(result).toMatchObject({ kind: "resource", accountId: "r1", view: "ssh" });
    expect(result).not.toHaveProperty("agentSessionId");
  });

  it("returns null for unknown paths", () => {
    expect(syncWorkspaceRouteFromPath("/moment")).toBeNull();
  });

  it("parses cost-report paths into the single Cost reports tab", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/cost-reports")).toEqual({
      kind: "cost-reports",
    });
    expect(syncWorkspaceRouteFromPath("/org/myorg/cost-reports/report-1")).toEqual({
      kind: "cost-reports",
      reportId: "report-1",
    });
  });

  it("parses invoice paths into the single Invoices tab", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/invoices")).toEqual({ kind: "invoices" });
    expect(syncWorkspaceRouteFromPath("/org/myorg/invoices/inv-1")).toEqual({
      kind: "invoices",
      invoiceId: "inv-1",
    });
  });

  it("parses settings paths into the single settings tab", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg/settings")).toEqual({ kind: "settings" });
    expect(syncWorkspaceRouteFromPath("/org/myorg/settings/team")).toEqual({
      kind: "settings",
      section: "team",
    });
    expect(syncWorkspaceRouteFromPath("/org/myorg/settings/ssh-host-keys")).toEqual({
      kind: "settings",
      section: "ssh-host-keys",
    });
  });

  it("returns null for org path without sub-route", () => {
    expect(syncWorkspaceRouteFromPath("/org/myorg")).toBeNull();
  });
});

describe("navigateToWorkspaceTarget", () => {
  it("opens SSH tab as a pinned workspace tab (desktop parity)", () => {
    mockPinWorkspaceTab.mockClear();
    const mockNavigate = vi.fn();

    navigateToWorkspaceTarget(
      mockNavigate,
      resourceSshTabTarget("acct-1", "res-1", "aws", "ec2-instance"),
      { label: "SSH: My EC2", mode: "pin" },
    );

    // Should pin a new tab with the SSH target
    expect(mockPinWorkspaceTab).toHaveBeenCalledWith(
      {
        kind: "resource",
        accountId: "acct-1",
        resourceId: "res-1",
        view: "ssh",
        pluginId: "aws",
        resourceTypeId: "ec2-instance",
      },
      "SSH: My EC2",
    );

    // Should navigate to the resource detail route with hash "ssh"
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/org/$orgId/resources/$pluginId/$resourceTypeId/$resourceId",
        params: expect.objectContaining({
          pluginId: "aws",
          resourceTypeId: "ec2-instance",
          resourceId: "res-1",
        }),
        hash: "ssh",
      }),
    );
  });

  it("opens SFTP tab as a pinned workspace tab (desktop parity)", () => {
    mockPinWorkspaceTab.mockClear();
    const mockNavigate = vi.fn();

    navigateToWorkspaceTarget(
      mockNavigate,
      resourceSftpTabTarget("acct-1", "res-1", "aws", "ec2-instance"),
      { label: "SFTP: My EC2", mode: "pin" },
    );

    expect(mockPinWorkspaceTab).toHaveBeenCalledWith(
      {
        kind: "resource",
        accountId: "acct-1",
        resourceId: "res-1",
        view: "sftp",
        pluginId: "aws",
        resourceTypeId: "ec2-instance",
      },
      "SFTP: My EC2",
    );

    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/org/$orgId/resources/$pluginId/$resourceTypeId/$resourceId",
        hash: "sftp",
      }),
    );
  });
});

describe("cost reports tab", () => {
  it("costReportsTabTarget omits reportId for the list view", () => {
    expect(costReportsTabTarget()).toEqual({ kind: "cost-reports" });
    expect(costReportsTabTarget("r1")).toEqual({ kind: "cost-reports", reportId: "r1" });
  });

  it("navigates to the list path without a report and the detail path with one", () => {
    expect(getWorkspaceNavigateArgs(costReportsTabTarget())).toEqual({
      to: "/org/$orgId/cost-reports",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs(costReportsTabTarget("r1"))).toEqual({
      to: "/org/$orgId/cost-reports/$reportId",
      params: { orgId: "test-org", reportId: "r1" },
    });
  });

  it("round-trips through the route sync", () => {
    // The URL is what records the open report on the tab, so a target that
    // does not survive this round trip loses the report on reload.
    for (const target of [costReportsTabTarget(), costReportsTabTarget("r1")]) {
      const args = getWorkspaceNavigateArgs(target);
      const path = args.to
        .replace("$orgId", args.params!["orgId"]!)
        .replace("$reportId", args.params!["reportId"] ?? "");
      expect(syncWorkspaceRouteFromPath(path)).toEqual(target);
    }
  });
});

describe("resource reports tab", () => {
  it("navigates to the list path without a report and the detail path with one", () => {
    expect(getWorkspaceNavigateArgs(resourceReportsTabTarget())).toEqual({
      to: "/org/$orgId/resource-reports",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs(resourceReportsTabTarget("r1"))).toEqual({
      to: "/org/$orgId/resource-reports/$reportId",
      params: { orgId: "test-org", reportId: "r1" },
    });
  });

  it("round-trips through the route sync", () => {
    for (const target of [resourceReportsTabTarget(), resourceReportsTabTarget("r1")]) {
      const args = getWorkspaceNavigateArgs(target);
      const path = args.to
        .replace("$orgId", args.params!["orgId"]!)
        .replace("$reportId", args.params!["reportId"] ?? "");
      expect(syncWorkspaceRouteFromPath(path)).toEqual(target);
    }
  });
});

describe("migration estimates tab", () => {
  it("navigates to the list path without an estimate and the detail path with one", () => {
    expect(getWorkspaceNavigateArgs(migrationEstimatesTabTarget())).toEqual({
      to: "/org/$orgId/migration-estimates",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs(migrationEstimatesTabTarget("e1"))).toEqual({
      to: "/org/$orgId/migration-estimates/$estimateId",
      params: { orgId: "test-org", estimateId: "e1" },
    });
  });

  it("round-trips through the route sync and stays one tab", () => {
    for (const target of [migrationEstimatesTabTarget(), migrationEstimatesTabTarget("e1")]) {
      const args = getWorkspaceNavigateArgs(target);
      const path = args.to
        .replace("$orgId", args.params!["orgId"]!)
        .replace("$estimateId", args.params!["estimateId"] ?? "");
      expect(syncWorkspaceRouteFromPath(path)).toEqual(target);
      expect(getWorkspaceTabId(target)).toBe("migration-estimates");
    }
  });
});

describe("canvases tab", () => {
  it("navigates to the list path without a canvas and the detail path with one", () => {
    expect(getWorkspaceNavigateArgs(costCanvasesTabTarget())).toEqual({
      to: "/org/$orgId/cost-canvases",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs(costCanvasesTabTarget("c1"))).toEqual({
      to: "/org/$orgId/cost-canvases/$canvasId",
      params: { orgId: "test-org", canvasId: "c1" },
    });
  });

  it("round-trips through the route sync", () => {
    for (const target of [costCanvasesTabTarget(), costCanvasesTabTarget("c1")]) {
      const args = getWorkspaceNavigateArgs(target);
      const path = args.to
        .replace("$orgId", args.params!["orgId"]!)
        .replace("$canvasId", args.params!["canvasId"] ?? "");
      expect(syncWorkspaceRouteFromPath(path)).toEqual(target);
    }
  });
});

describe("Kubernetes efficiency tab", () => {
  it("navigates to the list path without a report and the detail path with one", () => {
    expect(getWorkspaceNavigateArgs(k8sEfficiencyTabTarget())).toEqual({
      to: "/org/$orgId/k8s-efficiency",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs(k8sEfficiencyTabTarget("r1"))).toEqual({
      to: "/org/$orgId/k8s-efficiency/$reportId",
      params: { orgId: "test-org", reportId: "r1" },
    });
  });

  it("round-trips through the route sync", () => {
    for (const target of [k8sEfficiencyTabTarget(), k8sEfficiencyTabTarget("r1")]) {
      const args = getWorkspaceNavigateArgs(target);
      const path = args.to
        .replace("$orgId", args.params!["orgId"]!)
        .replace("$reportId", args.params!["reportId"] ?? "");
      expect(syncWorkspaceRouteFromPath(path)).toEqual(target);
    }
  });
});

describe("invoices tab", () => {
  it("invoicesTabTarget omits invoiceId for the list view", () => {
    expect(invoicesTabTarget()).toEqual({ kind: "invoices" });
    expect(invoicesTabTarget("i1")).toEqual({ kind: "invoices", invoiceId: "i1" });
  });

  it("navigates to the list path without an invoice and the detail path with one", () => {
    expect(getWorkspaceNavigateArgs(invoicesTabTarget())).toEqual({
      to: "/org/$orgId/invoices",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs(invoicesTabTarget("i1"))).toEqual({
      to: "/org/$orgId/invoices/$invoiceId",
      params: { orgId: "test-org", invoiceId: "i1" },
    });
  });

  it("round-trips through the route sync", () => {
    // The URL is what records the open invoice on the tab, so a target that
    // does not survive this round trip loses the invoice on reload.
    for (const target of [invoicesTabTarget(), invoicesTabTarget("i1")]) {
      const args = getWorkspaceNavigateArgs(target);
      const path = args.to
        .replace("$orgId", args.params!["orgId"]!)
        .replace("$invoiceId", args.params!["invoiceId"] ?? "");
      expect(syncWorkspaceRouteFromPath(path)).toEqual(target);
    }
  });
});

describe("workflows tab", () => {
  it("workflowsTabTarget omits workflowId for the list view", () => {
    expect(workflowsTabTarget()).toEqual({ kind: "workflows" });
    expect(workflowsTabTarget("wf-1")).toEqual({ kind: "workflows", workflowId: "wf-1" });
  });

  it("navigates to the list path without a workflow and the detail path with one", () => {
    expect(getWorkspaceNavigateArgs(workflowsTabTarget())).toEqual({
      to: "/org/$orgId/workflows",
      params: { orgId: "test-org" },
    });
    expect(getWorkspaceNavigateArgs(workflowsTabTarget("wf-1"))).toEqual({
      to: "/org/$orgId/workflows/$workflowId",
      params: { orgId: "test-org", workflowId: "wf-1" },
    });
  });

  it("round-trips through the route sync", () => {
    // The URL is what records the open workflow on the tab, so a target that
    // does not survive this round trip loses the workflow on reload, and a
    // leftover /workflows/{id} path with no matching route used to paint
    // TanStack Router's default "Not Found" under the panel.
    for (const target of [workflowsTabTarget(), workflowsTabTarget("wf-1")]) {
      const args = getWorkspaceNavigateArgs(target);
      const path = args.to
        .replace("$orgId", args.params!["orgId"]!)
        .replace("$workflowId", args.params!["workflowId"] ?? "");
      expect(syncWorkspaceRouteFromPath(path)).toEqual(target);
    }
  });
});

describe("isRouteHostedTabPanel", () => {
  const settingsTab = { target: { kind: "settings" } as const };
  const dashboardTab = { target: dashboardTabTarget("d1") };

  it("hands the Settings panel to the layout route while a settings URL is open", () => {
    // The route renders the visible settings UI and carries the tabpanel id;
    // the viewport must not render a second, hidden element with that id.
    for (const path of ["/org/myorg/settings", "/org/myorg/settings/team"]) {
      expect(isRouteHostedTabPanel(syncWorkspaceRouteFromPath(path), settingsTab)).toBe(true);
    }
  });

  it("takes the Settings panel back as soon as the URL leaves settings", () => {
    // The layout route is unmounted here but the tab is still in the strip, so
    // the viewport owes it a panel, otherwise its aria-controls dangles.
    for (const path of ["/org/myorg/dashboard/d1", "/org/myorg/costs", "/onboarding", "/"]) {
      expect(isRouteHostedTabPanel(syncWorkspaceRouteFromPath(path), settingsTab)).toBe(false);
    }
  });

  it("never hands over the panel of any other tab kind", () => {
    expect(
      isRouteHostedTabPanel(syncWorkspaceRouteFromPath("/org/myorg/settings"), dashboardTab),
    ).toBe(false);
  });
});
