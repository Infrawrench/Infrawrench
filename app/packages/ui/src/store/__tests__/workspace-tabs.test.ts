import { describe, expect, it } from "vitest";
import {
  normalizeResourceId,
  getWorkspaceTabId,
  getWorkspaceTabFallbackTitle,
  workspaceTabTargetsEqual,
  type WorkspaceTabTarget,
} from "../ui.store";

describe("normalizeResourceId", () => {
  it("decodes %3A to colon", () => {
    expect(normalizeResourceId("arn%3Aaws%3Aec2")).toBe("arn:aws:ec2");
  });

  it("is idempotent on already-decoded strings", () => {
    expect(normalizeResourceId("arn:aws:ec2")).toBe("arn:aws:ec2");
  });

  it("handles empty string", () => {
    expect(normalizeResourceId("")).toBe("");
  });

  it("returns original on malformed URI encoding", () => {
    expect(normalizeResourceId("%ZZ")).toBe("%ZZ");
  });

  it("decodes multiple encoded segments", () => {
    expect(normalizeResourceId("a%20b%3Ac")).toBe("a b:c");
  });
});

describe("getWorkspaceTabId", () => {
  it("returns deterministic id for dashboard target", () => {
    expect(getWorkspaceTabId({ kind: "dashboard", dashboardId: "main" })).toBe("dashboard:main");
  });

  it("returns deterministic id for account target", () => {
    expect(getWorkspaceTabId({ kind: "account", accountId: "acc-1" })).toBe("account:acc-1");
  });

  it("returns deterministic id for resource target without view", () => {
    expect(
      getWorkspaceTabId({
        kind: "resource",
        accountId: "acc-1",
        resourceId: "res-1",
      }),
    ).toBe("resource:acc-1:res-1");
  });

  it("distinguishes ssh view", () => {
    expect(
      getWorkspaceTabId({
        kind: "resource",
        accountId: "acc-1",
        resourceId: "res-1",
        view: "ssh",
      }),
    ).toBe("resource:acc-1:res-1:ssh");
  });

  it("distinguishes sftp view", () => {
    expect(
      getWorkspaceTabId({
        kind: "resource",
        accountId: "acc-1",
        resourceId: "res-1",
        view: "sftp",
      }),
    ).toBe("resource:acc-1:res-1:sftp");
  });

  it("normalizes encoded resourceId", () => {
    expect(
      getWorkspaceTabId({
        kind: "resource",
        accountId: "acc-1",
        resourceId: "arn%3Aaws",
      }),
    ).toBe("resource:acc-1:arn:aws");
  });

  it("gives Home one tab and each product its own", () => {
    expect(getWorkspaceTabId({ kind: "home" })).toBe("home");
    expect(getWorkspaceTabId({ kind: "home", productId: "costs" })).toBe("home:costs");
  });

  it("returns the singleton id for the wallboard target", () => {
    expect(getWorkspaceTabId({ kind: "wallboard" })).toBe("wallboard");
  });

  it("returns the singleton id for the calendar target", () => {
    // Paging through months is a control on the page, not a tab per month.
    expect(getWorkspaceTabId({ kind: "calendar" })).toBe("calendar");
  });

  it("returns the singleton id for the runbooks target", () => {
    // A runbook and a run are both addressed inside the page, so following two
    // procedures at once keeps one tab.
    expect(getWorkspaceTabId({ kind: "runbooks" })).toBe("runbooks");
  });

  it("returns the singleton id for the query-monitors target", () => {
    expect(getWorkspaceTabId({ kind: "query-monitors" })).toBe("query-monitors");
  });

  it("returns the singleton id for the backups target", () => {
    expect(getWorkspaceTabId({ kind: "backups" })).toBe("backups");
  });

  it("returns the singleton id for the posture target", () => {
    expect(getWorkspaceTabId({ kind: "posture" })).toBe("posture");
  });

  it("returns the singleton id for the quantum readiness target", () => {
    expect(getWorkspaceTabId({ kind: "crypto" })).toBe("crypto");
  });

  it("returns the singleton id for the vulnerabilities target", () => {
    expect(getWorkspaceTabId({ kind: "vulnerabilities" })).toBe("vulnerabilities");
  });

  it("returns one id for the compliance target whatever the framework", () => {
    expect(getWorkspaceTabId({ kind: "compliance" })).toBe("compliance");
    expect(getWorkspaceTabId({ kind: "compliance", framework: "soc2" })).toBe("compliance");
  });

  it("returns the singleton id for the access review target", () => {
    expect(getWorkspaceTabId({ kind: "access-review" })).toBe("access-review");
    expect(getWorkspaceTabId({ kind: "jit-access" })).toBe("jit-access");
  });

  it("returns the singleton id for the iac target", () => {
    expect(getWorkspaceTabId({ kind: "iac" })).toBe("iac");
  });
});

describe("environment diff tab kind", () => {
  it("keys one tab regardless of which pair it is showing", () => {
    expect(getWorkspaceTabId({ kind: "environment-diff" })).toBe("environment-diff");
    expect(getWorkspaceTabId({ kind: "environment-diff", a: "acc-a", b: "acc-b" })).toBe(
      "environment-diff",
    );
  });

  it("falls back to the sidebar tile's title", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "environment-diff" })).toBe("Env diff");
  });

  // The id is deliberately pair-blind so a second comparison reuses the tab;
  // this comparison is what makes the route sync notice the pair changed.
  it("compares the two accounts so the route sync retargets the tab", () => {
    expect(
      workspaceTabTargetsEqual(
        { kind: "environment-diff", a: "acc-a", b: "acc-b" },
        { kind: "environment-diff", a: "acc-a", b: "acc-b" },
      ),
    ).toBe(true);
    expect(
      workspaceTabTargetsEqual(
        { kind: "environment-diff", a: "acc-a", b: "acc-b" },
        { kind: "environment-diff", a: "acc-a", b: "acc-c" },
      ),
    ).toBe(false);
    expect(
      workspaceTabTargetsEqual({ kind: "environment-diff" }, { kind: "environment-diff" }),
    ).toBe(true);
  });
});

describe("environments tab kind", () => {
  it("is a singleton tab id", () => {
    expect(getWorkspaceTabId({ kind: "environments" })).toBe("environments");
  });

  it("falls back to the sidebar tile's title", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "environments" })).toBe("Environments");
  });

  it("compares equal to itself", () => {
    expect(workspaceTabTargetsEqual({ kind: "environments" }, { kind: "environments" })).toBe(true);
  });

  it("is not the environment diff", () => {
    expect(workspaceTabTargetsEqual({ kind: "environments" }, { kind: "environment-diff" })).toBe(
      false,
    );
  });
});

describe("env-files tab kind", () => {
  it("is a singleton tab id", () => {
    expect(getWorkspaceTabId({ kind: "env-files" })).toBe("env-files");
  });

  it("falls back to the sidebar tile's title", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "env-files" })).toBe("Environment files");
  });

  it("is not the environments tab", () => {
    expect(workspaceTabTargetsEqual({ kind: "env-files" }, { kind: "env-files" })).toBe(true);
    expect(workspaceTabTargetsEqual({ kind: "env-files" }, { kind: "environments" })).toBe(false);
  });
});

describe("probes tab kind", () => {
  it("is a singleton tab id", () => {
    expect(getWorkspaceTabId({ kind: "probes" })).toBe("probes");
    expect(getWorkspaceTabId({ kind: "heartbeats" })).toBe("heartbeats");
  });

  it("falls back to the sidebar tile's title", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "probes" })).toBe("Probes");
    expect(getWorkspaceTabFallbackTitle({ kind: "heartbeats" })).toBe("Heartbeats");
  });

  it("compares equal to itself", () => {
    expect(workspaceTabTargetsEqual({ kind: "probes" }, { kind: "probes" })).toBe(true);
  });
});

describe("status pages tab kind", () => {
  it("is a singleton tab with the expected title", () => {
    expect(getWorkspaceTabId({ kind: "status-pages" })).toBe("status-pages");
    expect(getWorkspaceTabFallbackTitle({ kind: "status-pages" })).toBe("Status pages");
    expect(workspaceTabTargetsEqual({ kind: "status-pages" }, { kind: "status-pages" })).toBe(true);
  });
});

describe("incidents tab kind", () => {
  it("is a singleton tab id regardless of which incident is open", () => {
    expect(getWorkspaceTabId({ kind: "incidents" })).toBe("incidents");
    expect(getWorkspaceTabId({ kind: "incidents", incidentId: "inc-1" })).toBe("incidents");
  });

  it("falls back to the sidebar tile's title", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "incidents" })).toBe("Incidents");
  });

  it("compares by incident, so reactivation restores the one that was open", () => {
    expect(workspaceTabTargetsEqual({ kind: "incidents" }, { kind: "incidents" })).toBe(true);
    expect(
      workspaceTabTargetsEqual(
        { kind: "incidents", incidentId: "inc-1" },
        { kind: "incidents", incidentId: "inc-1" },
      ),
    ).toBe(true);
    expect(
      workspaceTabTargetsEqual(
        { kind: "incidents", incidentId: "inc-1" },
        { kind: "incidents", incidentId: "inc-2" },
      ),
    ).toBe(false);
    expect(
      workspaceTabTargetsEqual({ kind: "incidents" }, { kind: "incidents", incidentId: "inc-1" }),
    ).toBe(false);
  });
});

describe("offboarding tab kind", () => {
  it("is a singleton tab id regardless of which checklist is open", () => {
    expect(getWorkspaceTabId({ kind: "offboarding" })).toBe("offboarding");
    expect(getWorkspaceTabId({ kind: "offboarding", offboardingId: "off-1" })).toBe("offboarding");
  });

  it("falls back to the sidebar tile's title", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "offboarding" })).toBe("Offboarding");
  });

  it("compares by checklist, so reactivation restores the one that was open", () => {
    expect(
      workspaceTabTargetsEqual(
        { kind: "offboarding", offboardingId: "off-1" },
        { kind: "offboarding", offboardingId: "off-1" },
      ),
    ).toBe(true);
    expect(
      workspaceTabTargetsEqual(
        { kind: "offboarding", offboardingId: "off-1" },
        { kind: "offboarding", offboardingId: "off-2" },
      ),
    ).toBe(false);
    expect(
      workspaceTabTargetsEqual(
        { kind: "offboarding" },
        { kind: "offboarding", offboardingId: "off-1" },
      ),
    ).toBe(false);
  });
});

describe("slos tab kind", () => {
  it("is a singleton tab id regardless of which SLO is open", () => {
    expect(getWorkspaceTabId({ kind: "slos" })).toBe("slos");
    expect(getWorkspaceTabId({ kind: "slos", sloId: "slo-1" })).toBe("slos");
  });

  it("falls back to the sidebar tile's title", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "slos" })).toBe("SLOs");
  });

  it("compares by SLO, so reactivation restores the one that was open", () => {
    expect(workspaceTabTargetsEqual({ kind: "slos" }, { kind: "slos" })).toBe(true);
    expect(
      workspaceTabTargetsEqual({ kind: "slos", sloId: "a" }, { kind: "slos", sloId: "a" }),
    ).toBe(true);
    expect(
      workspaceTabTargetsEqual({ kind: "slos", sloId: "a" }, { kind: "slos", sloId: "b" }),
    ).toBe(false);
    expect(workspaceTabTargetsEqual({ kind: "slos" }, { kind: "slos", sloId: "a" })).toBe(false);
  });
});

describe("services tab kind", () => {
  it("is a singleton tab id whatever service or view is open", () => {
    expect(getWorkspaceTabId({ kind: "services" })).toBe("services");
    expect(getWorkspaceTabId({ kind: "services", serviceId: "svc-1" })).toBe("services");
    expect(getWorkspaceTabId({ kind: "services", view: "scorecards" })).toBe("services");
  });

  it("falls back to the sidebar tile's title", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "services" })).toBe("Services");
  });

  it("compares by service and view, so reactivation restores where the tab was", () => {
    expect(workspaceTabTargetsEqual({ kind: "services" }, { kind: "services" })).toBe(true);
    expect(
      workspaceTabTargetsEqual(
        { kind: "services", serviceId: "a" },
        { kind: "services", serviceId: "a" },
      ),
    ).toBe(true);
    expect(
      workspaceTabTargetsEqual(
        { kind: "services", serviceId: "a" },
        { kind: "services", serviceId: "b" },
      ),
    ).toBe(false);
    expect(
      workspaceTabTargetsEqual({ kind: "services" }, { kind: "services", view: "scorecards" }),
    ).toBe(false);
  });
});

describe("delivery tab kind", () => {
  it("is a singleton with the sidebar tile's title", () => {
    expect(getWorkspaceTabId({ kind: "delivery" })).toBe("delivery");
    expect(getWorkspaceTabFallbackTitle({ kind: "delivery" })).toBe("Delivery");
    expect(workspaceTabTargetsEqual({ kind: "delivery" }, { kind: "delivery" })).toBe(true);
  });
});

describe("workflows tab kind", () => {
  it("is a singleton tab id regardless of which workflow is open", () => {
    expect(getWorkspaceTabId({ kind: "workflows" })).toBe("workflows");
    expect(getWorkspaceTabId({ kind: "workflows", workflowId: "wf-1" })).toBe("workflows");
  });

  it("falls back to the sidebar tile's title", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "workflows" })).toBe("Workflows");
  });

  it("compares by workflow, so reactivation restores the one that was open", () => {
    expect(workspaceTabTargetsEqual({ kind: "workflows" }, { kind: "workflows" })).toBe(true);
    expect(
      workspaceTabTargetsEqual(
        { kind: "workflows", workflowId: "wf-1" },
        { kind: "workflows", workflowId: "wf-1" },
      ),
    ).toBe(true);
    expect(
      workspaceTabTargetsEqual(
        { kind: "workflows", workflowId: "wf-1" },
        { kind: "workflows", workflowId: "wf-2" },
      ),
    ).toBe(false);
    expect(
      workspaceTabTargetsEqual({ kind: "workflows" }, { kind: "workflows", workflowId: "wf-1" }),
    ).toBe(false);
  });
});

describe("getWorkspaceTabFallbackTitle", () => {
  it("returns 'Dashboard' for dashboard target", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "dashboard", dashboardId: "x" })).toBe("Dashboard");
  });

  it("returns 'Account' for account target", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "account", accountId: "x" })).toBe("Account");
  });

  it("returns 'Resource' for resource target without view", () => {
    expect(
      getWorkspaceTabFallbackTitle({
        kind: "resource",
        accountId: "a",
        resourceId: "r",
      }),
    ).toBe("Resource");
  });

  it("returns 'SSH' for resource target with ssh view", () => {
    expect(
      getWorkspaceTabFallbackTitle({
        kind: "resource",
        accountId: "a",
        resourceId: "r",
        view: "ssh",
      }),
    ).toBe("SSH");
  });

  it("returns 'SFTP' for resource target with sftp view", () => {
    expect(
      getWorkspaceTabFallbackTitle({
        kind: "resource",
        accountId: "a",
        resourceId: "r",
        view: "sftp",
      }),
    ).toBe("SFTP");
  });

  it("titles a home tab Home, and a product tab with the product's name", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "home" })).toBe("Home");
    expect(getWorkspaceTabFallbackTitle({ kind: "home", productId: "costs" })).toBe("Costs");
    expect(getWorkspaceTabFallbackTitle({ kind: "home", productId: "gone" })).toBe("Home");
  });

  it("returns 'Wallboard' for the wallboard target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "wallboard" })).toBe("Wallboard");
  });

  it("returns 'Calendar' for the calendar target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "calendar" })).toBe("Calendar");
  });

  it("returns 'Runbooks' for the runbooks target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "runbooks" })).toBe("Runbooks");
  });

  it("returns 'Query monitors' for the query-monitors target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "query-monitors" })).toBe("Query monitors");
  });

  it("returns 'Backups' for the backups target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "backups" })).toBe("Backups");
  });

  it("returns 'Posture' for the posture target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "posture" })).toBe("Posture");
  });

  it("returns 'Quantum readiness' for the crypto target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "crypto" })).toBe("Quantum readiness");
  });

  it("returns 'Vulnerabilities' for the vulnerabilities target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "vulnerabilities" })).toBe("Vulnerabilities");
  });

  it("returns 'Compliance' for the compliance target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "compliance", framework: "soc2" })).toBe(
      "Compliance",
    );
  });

  it("returns 'Access review' for the access review target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "access-review" })).toBe("Access review");
    expect(getWorkspaceTabFallbackTitle({ kind: "jit-access" })).toBe("Just-in-time access");
  });

  it("returns 'IaC' for the iac target, matching the sidebar tile", () => {
    expect(getWorkspaceTabFallbackTitle({ kind: "iac" })).toBe("IaC");
  });
});

describe("workspaceTabTargetsEqual", () => {
  it("returns true for equal dashboard targets", () => {
    const a: WorkspaceTabTarget = { kind: "dashboard", dashboardId: "d1" };
    const b: WorkspaceTabTarget = { kind: "dashboard", dashboardId: "d1" };
    expect(workspaceTabTargetsEqual(a, b)).toBe(true);
  });

  it("returns false for different dashboard ids", () => {
    const a: WorkspaceTabTarget = { kind: "dashboard", dashboardId: "d1" };
    const b: WorkspaceTabTarget = { kind: "dashboard", dashboardId: "d2" };
    expect(workspaceTabTargetsEqual(a, b)).toBe(false);
  });

  it("returns false for different kinds", () => {
    const a: WorkspaceTabTarget = { kind: "dashboard", dashboardId: "d1" };
    const b: WorkspaceTabTarget = { kind: "account", accountId: "d1" };
    expect(workspaceTabTargetsEqual(a, b)).toBe(false);
  });

  it("returns true for equal account targets", () => {
    const a: WorkspaceTabTarget = { kind: "account", accountId: "a1" };
    const b: WorkspaceTabTarget = { kind: "account", accountId: "a1" };
    expect(workspaceTabTargetsEqual(a, b)).toBe(true);
  });

  it("returns true for equal resource targets with same view", () => {
    const a: WorkspaceTabTarget = {
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "ssh",
    };
    const b: WorkspaceTabTarget = {
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "ssh",
    };
    expect(workspaceTabTargetsEqual(a, b)).toBe(true);
  });

  it("returns false for resource targets with different views", () => {
    const a: WorkspaceTabTarget = {
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "ssh",
    };
    const b: WorkspaceTabTarget = {
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "sftp",
    };
    expect(workspaceTabTargetsEqual(a, b)).toBe(false);
  });

  it("treats undefined view as 'details'", () => {
    const a: WorkspaceTabTarget = {
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
    };
    const b: WorkspaceTabTarget = {
      kind: "resource",
      accountId: "a1",
      resourceId: "r1",
      view: "details",
    };
    expect(workspaceTabTargetsEqual(a, b)).toBe(true);
  });

  it("normalizes encoded resource ids for comparison", () => {
    const a: WorkspaceTabTarget = {
      kind: "resource",
      accountId: "a1",
      resourceId: "arn%3Aaws",
      view: "details",
    };
    const b: WorkspaceTabTarget = {
      kind: "resource",
      accountId: "a1",
      resourceId: "arn:aws",
      view: "details",
    };
    expect(workspaceTabTargetsEqual(a, b)).toBe(true);
  });

  it("tells Home and the product pages apart", () => {
    expect(workspaceTabTargetsEqual({ kind: "home" }, { kind: "home" })).toBe(true);
    expect(workspaceTabTargetsEqual({ kind: "home" }, { kind: "home", productId: "costs" })).toBe(
      false,
    );
  });

  it("treats two wallboard targets as equal (singleton tab)", () => {
    expect(workspaceTabTargetsEqual({ kind: "wallboard" }, { kind: "wallboard" })).toBe(true);
  });

  it("treats two calendar targets as equal (singleton tab)", () => {
    expect(workspaceTabTargetsEqual({ kind: "calendar" }, { kind: "calendar" })).toBe(true);
  });

  it("treats two runbooks targets as equal (singleton tab)", () => {
    expect(workspaceTabTargetsEqual({ kind: "runbooks" }, { kind: "runbooks" })).toBe(true);
  });

  it("treats two query-monitors targets as equal (singleton tab)", () => {
    expect(workspaceTabTargetsEqual({ kind: "query-monitors" }, { kind: "query-monitors" })).toBe(
      true,
    );
  });

  it("treats two backups targets as equal (singleton tab)", () => {
    expect(workspaceTabTargetsEqual({ kind: "backups" }, { kind: "backups" })).toBe(true);
  });

  it("treats two posture targets as equal (singleton tab)", () => {
    expect(workspaceTabTargetsEqual({ kind: "posture" }, { kind: "posture" })).toBe(true);
  });

  it("treats two quantum readiness targets as equal and never as posture", () => {
    expect(workspaceTabTargetsEqual({ kind: "crypto" }, { kind: "crypto" })).toBe(true);
    expect(workspaceTabTargetsEqual({ kind: "crypto" }, { kind: "posture" })).toBe(false);
  });

  it("treats two vulnerabilities targets as equal and never as posture", () => {
    expect(workspaceTabTargetsEqual({ kind: "vulnerabilities" }, { kind: "vulnerabilities" })).toBe(
      true,
    );
    expect(workspaceTabTargetsEqual({ kind: "vulnerabilities" }, { kind: "posture" })).toBe(false);
  });

  it("compares the compliance framework so the route sync records it", () => {
    expect(
      workspaceTabTargetsEqual(
        { kind: "compliance", framework: "soc2" },
        { kind: "compliance", framework: "soc2" },
      ),
    ).toBe(true);
    expect(
      workspaceTabTargetsEqual(
        { kind: "compliance", framework: "soc2" },
        { kind: "compliance", framework: "iso27001" },
      ),
    ).toBe(false);
    expect(workspaceTabTargetsEqual({ kind: "compliance" }, { kind: "vulnerabilities" })).toBe(
      false,
    );
  });

  it("treats two access review targets as equal (singleton tab)", () => {
    expect(workspaceTabTargetsEqual({ kind: "access-review" }, { kind: "access-review" })).toBe(
      true,
    );
  });

  // Different kinds must never collapse: Posture and Access review sit next to
  // each other in the sidebar and answer different questions.
  it("never equates the access review with posture", () => {
    expect(workspaceTabTargetsEqual({ kind: "access-review" }, { kind: "posture" })).toBe(false);
    expect(workspaceTabTargetsEqual({ kind: "jit-access" }, { kind: "jit-access" })).toBe(true);
    expect(workspaceTabTargetsEqual({ kind: "jit-access" }, { kind: "access-review" })).toBe(false);
  });

  it("treats two iac targets as equal (singleton tab)", () => {
    expect(workspaceTabTargetsEqual({ kind: "iac" }, { kind: "iac" })).toBe(true);
  });
});
