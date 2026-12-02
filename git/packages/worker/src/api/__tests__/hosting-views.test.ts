import { describe, expect, it } from "vitest";
import type { HostingDeployPlan } from "@infrawrench/client-core";
import type { BranchHostingRows } from "../../db/hosting";
import { branchDeploymentsView } from "../handlers/hosting";

const plan: HostingDeployPlan = {
  services: [
    {
      serviceId: "s1",
      name: "web",
      change: "change",
      runtime: "vm",
      placements: [],
      detail: null,
    },
  ],
  routes: [],
  variables: [{ name: "STRIPE_KEY", change: "add" }],
  domains: [],
  resources: [],
  migrations: [],
  location: null,
  issues: [],
};

const rows: BranchHostingRows = {
  projects: [
    { id: "p1", name: "Shop", slug: "shop", productionBranch: "main" },
    { id: "p2", name: "Admin", slug: "admin", productionBranch: "main" },
  ],
  environments: [
    {
      id: "e2",
      projectId: "p2",
      name: "feature/a",
      branch: "feature/a",
      kind: "preview",
      hostname: "admin--feature-a.example.app",
    },
    {
      id: "e1",
      projectId: "p1",
      name: "feature/a",
      branch: "feature/a",
      kind: "preview",
      hostname: "shop--feature-a.example.app",
    },
  ],
  releases: [
    {
      id: "r1",
      environmentId: "e1",
      number: 4,
      status: "deploying",
      commitSha: "a".repeat(40),
      commitMessage: "Add checkout",
      createdAt: new Date("2026-12-02T10:00:00Z"),
      liveAt: null,
      steps: [
        { step: "build", status: "done", startedAt: null, finishedAt: null, message: null },
        { step: "upload", status: "running", startedAt: null, finishedAt: null, message: "2 of 3" },
      ],
      plan,
    },
  ],
};

describe("branchDeploymentsView", () => {
  it("answers each environment with its URL and newest release, by project", () => {
    const view = branchDeploymentsView(rows, { showPlan: true, appUrl: null });
    expect(view.deployments.map((d) => d.projectName)).toEqual(["Admin", "Shop"]);
    const shop = view.deployments[1]!;
    expect(shop.url).toBe("https://shop--feature-a.example.app");
    expect(shop.release?.number).toBe(4);
    expect(shop.release?.statusLabel).toBe("Deploying");
    expect(shop.release?.steps.map((s) => s.label)).toEqual(["Build", "Upload new versions"]);
    expect(shop.release?.planSummary).toBe("1 service changed, 1 variable added");
    expect(shop.release?.planLines).toEqual(["Service web changed", "Variable STRIPE_KEY added"]);
    expect(view.deployments[0]?.release).toBe(null);
  });

  it("keeps the plan's lines from a caller without write, and the summary", () => {
    const view = branchDeploymentsView(rows, { showPlan: false, appUrl: null });
    const shop = view.deployments.find((d) => d.projectSlug === "shop")!;
    expect(shop.release?.planLines).toBe(null);
    expect(shop.release?.planSummary).toBe("1 service changed, 1 variable added");
    expect(shop.appUrl).toBe(null);
  });

  it("links into the app only when given a member's link", () => {
    const view = branchDeploymentsView(rows, {
      showPlan: false,
      appUrl: (id) => `https://app.example/org/o1/hosting/${id}`,
    });
    expect(view.deployments.map((d) => d.appUrl)).toEqual([
      "https://app.example/org/o1/hosting/p2",
      "https://app.example/org/o1/hosting/p1",
    ]);
  });

  it("drops an environment whose project was not read (another organisation's)", () => {
    const view = branchDeploymentsView(
      { ...rows, projects: rows.projects.filter((p) => p.id === "p1") },
      { showPlan: true, appUrl: null },
    );
    expect(view.deployments.map((d) => d.projectSlug)).toEqual(["shop"]);
  });

  it("puts production first", () => {
    const view = branchDeploymentsView(
      {
        projects: rows.projects,
        environments: [
          rows.environments[1]!,
          { ...rows.environments[0]!, kind: "production", name: "production", branch: null },
        ],
        releases: [],
      },
      { showPlan: true, appUrl: null },
    );
    expect(view.deployments.map((d) => d.environmentKind)).toEqual(["production", "preview"]);
  });
});
