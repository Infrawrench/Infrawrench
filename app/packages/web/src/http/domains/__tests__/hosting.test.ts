import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTestApi } from "@/http/testing";

// The store and the engine reach Postgres, plugins and Cloudflare; these
// tests are about the transport: permissions per endpoint, `HostingError`
// answered as its status, ids checked before the engine is asked, secrets
// kept out of answers and the audit log, and the ingest bearer.
vi.mock("@infrawrench/server-core/db/client", () => ({ db: {} }));
vi.mock("@/db/client", () => ({ db: {} }));

const store = {
  listHostingProjects: vi.fn(),
  createHostingProject: vi.fn(),
  getHostingProjectDetail: vi.fn(),
  updateHostingProject: vi.fn(),
  deleteHostingProject: vi.fn(),
  upsertHostingVariable: vi.fn(),
  getHostingEnvironment: vi.fn(),
  requireRelease: vi.fn(),
  replaceHostingRoutes: vi.fn(),
};
vi.mock("@infrawrench/server-core/hosting/store", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...Object.fromEntries(
    Object.entries(store).map(([name, fn]) => [name, (...a: unknown[]) => fn(...a)]),
  ),
}));
const engine = {
  requestDeploy: vi.fn(),
  rollbackToRelease: vi.fn(),
  setCanary: vi.fn(),
  ingestHostingBatch: vi.fn(),
  markRouterDirty: vi.fn(),
};
vi.mock("@infrawrench/server-core/hosting/engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...Object.fromEntries(
    Object.entries(engine).map(([name, fn]) => [name, (...a: unknown[]) => fn(...a)]),
  ),
}));
const mockLogAudit = vi.fn();
vi.mock("@/services/audit", () => ({ logAudit: (...a: unknown[]) => mockLogAudit(...a) }));

const { HostingError } = await import("@infrawrench/server-core/hosting/errors");
const { hostingDomain } = await import("@/http/domains/hosting/index");
const { hostingIngestDomain } = await import("@/http/domains/hosting/ingest");

const app = (permissions?: string[]) =>
  buildTestApi(hostingDomain, {
    basePath: "/api/org/org-1/hosting",
    ...(permissions ? { permissions } : {}),
  });
const ingest = () => buildTestApi(hostingIngestDomain);

const P = "11111111-1111-4111-8111-111111111111";
const E = "22222222-2222-4222-8222-222222222222";
const R = "33333333-3333-4333-8333-333333333333";
const V = "44444444-4444-4444-8444-444444444444";
const AT = "2026-12-01T00:00:00.000Z";

const project = {
  id: P,
  organizationId: "org-1",
  name: "Shop",
  slug: "shop",
  repository: "acme/shop",
  productionBranch: "main",
  canvas: {},
  createdAt: AT,
  updatedAt: AT,
};
const environment = {
  id: E,
  projectId: P,
  name: "main",
  branch: "main",
  kind: "production" as const,
  location: { kind: "area" as const, area: "eu-west", jurisdiction: null },
  currentReleaseId: null,
  url: "https://shop.example.app",
  skewWindowHours: 24,
  createdAt: AT,
  updatedAt: AT,
};
const detail = {
  project,
  services: [],
  environments: [environment],
  routes: [],
  variables: [],
  databases: [],
  domains: [],
  latestReleases: [],
};
const release = {
  id: R,
  environmentId: E,
  number: 7,
  status: "building" as const,
  trigger: "manual" as const,
  commitSha: null,
  commitMessage: null,
  branch: "main",
  createdBy: "test@example.com",
  sourceReleaseId: null,
  steps: [],
  targets: [],
  plan: null,
  routeTable: null,
  variables: [],
  liveAt: null,
  retainedUntil: null,
  createdAt: AT,
  updatedAt: AT,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("hosting routes", () => {
  it("answers the locations from the shared dataset", async () => {
    const res = await app(["hosting:read"]).request("/locations");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.metros.length).toBeGreaterThan(0);
    expect(body.areas.length).toBeGreaterThan(0);
  });

  it("lists projects with hosting:read", async () => {
    store.listHostingProjects.mockResolvedValue([
      { project, serviceCount: 0, environmentCount: 1, production: null },
    ]);
    const res = await app(["hosting:read"]).request("/projects");
    expect(res.status).toBe(200);
    expect((await res.json()).projects[0].project.slug).toBe("shop");
    expect(store.listHostingProjects).toHaveBeenCalledWith("org-1");
  });

  it("creates a project with hosting:write, answering 201 and auditing it", async () => {
    store.createHostingProject.mockResolvedValue(detail);
    const res = await app(["hosting:write"]).request("/projects", {
      method: "POST",
      body: JSON.stringify({
        name: "Shop",
        repository: "acme/shop",
        location: { kind: "area", area: "eu-west", jurisdiction: null },
      }),
    });
    expect(res.status).toBe(201);
    expect(store.createHostingProject).toHaveBeenCalledWith(
      { organizationId: "org-1", userId: "user-1", displayName: "test@example.com" },
      expect.objectContaining({ name: "Shop" }),
    );
    await vi.waitFor(() =>
      expect(mockLogAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "hosting_project.create",
          entityType: "hosting_project",
          entityId: P,
        }),
      ),
    );
  });

  it("refuses configuration writes to hosting:read", async () => {
    const res = await app(["hosting:read"]).request("/projects", {
      method: "POST",
      body: JSON.stringify({
        name: "Shop",
        location: { kind: "area", area: "eu-west", jurisdiction: null },
      }),
    });
    expect(res.status).toBe(403);
    expect(store.createHostingProject).not.toHaveBeenCalled();
  });

  it("answers each HostingError as its status, in its words", async () => {
    const cases = [
      ["bad-request", 400],
      ["forbidden", 403],
      ["not-found", 404],
      ["conflict", 409],
    ] as const;
    for (const [kind, status] of cases) {
      store.createHostingProject.mockRejectedValueOnce(new HostingError(kind, `nope ${kind}`));
      const res = await app().request("/projects", {
        method: "POST",
        body: JSON.stringify({
          name: "Shop",
          location: { kind: "area", area: "eu-west", jurisdiction: null },
        }),
      });
      expect(res.status, kind).toBe(status);
      expect(await res.json()).toEqual({ error: `nope ${kind}` });
    }
  });

  it("answers anything else as a 500 with a correlation id", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    store.getHostingProjectDetail.mockRejectedValue(new Error("connection reset"));
    const res = await app().request(`/projects/${P}`);
    expect(res.status).toBe(500);
    expect((await res.json()).correlationId).toEqual(expect.any(String));
  });

  it("needs hosting:deploy to deploy, and deploys the environment's branch", async () => {
    const denied = await app(["hosting:read", "hosting:write"]).request(
      `/projects/${P}/environments/${E}/deploy`,
      { method: "POST", body: "{}" },
    );
    expect(denied.status).toBe(403);
    expect(engine.requestDeploy).not.toHaveBeenCalled();

    store.getHostingEnvironment.mockResolvedValue(environment);
    engine.requestDeploy.mockResolvedValue(release);
    const res = await app(["hosting:deploy"]).request(`/projects/${P}/environments/${E}/deploy`, {
      method: "POST",
      body: JSON.stringify({ planOnly: true }),
    });
    expect(res.status).toBe(201);
    expect(engine.requestDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-1" }),
      expect.objectContaining({
        projectId: P,
        environmentId: E,
        trigger: "manual",
        branch: "main",
        planOnly: true,
        revokePins: false,
      }),
    );
  });

  it("needs hosting:deploy to delete a project", async () => {
    expect(
      (await app(["hosting:write"]).request(`/projects/${P}`, { method: "DELETE" })).status,
    ).toBe(403);
    store.deleteHostingProject.mockResolvedValue(undefined);
    const res = await app(["hosting:deploy"]).request(`/projects/${P}`, { method: "DELETE" });
    expect(res.status).toBe(204);
  });

  it("checks a release is the project's before the engine rolls back to it", async () => {
    store.requireRelease.mockRejectedValue(new HostingError("not-found", "Release not found"));
    const res = await app().request(`/projects/${P}/releases/${R}/rollback`, { method: "POST" });
    expect(res.status).toBe(404);
    expect(engine.rollbackToRelease).not.toHaveBeenCalled();
  });

  it("refuses a canary weight outside 0 to 100 before touching anything", async () => {
    const res = await app().request(`/projects/${P}/environments/${E}/canary`, {
      method: "POST",
      body: JSON.stringify({ releaseId: R, weight: 150 }),
    });
    expect(res.status).toBe(400);
    expect(engine.setCanary).not.toHaveBeenCalled();
  });

  it("answers a route table's refusals as a 400 listing them", async () => {
    store.replaceHostingRoutes.mockRejectedValue(
      new HostingError("bad-request", "/api/*: WebSockets are not supported by lambda"),
    );
    const res = await app().request(`/projects/${P}/environments/${E}/routes`, {
      method: "PUT",
      body: JSON.stringify({ routes: [] }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("WebSockets");
  });

  it("never returns or audits a secret's value", async () => {
    const SECRET = "sk_live_do_not_echo";
    store.upsertHostingVariable.mockResolvedValue({
      id: V,
      projectId: P,
      environmentId: null,
      serviceId: null,
      name: "API_KEY",
      value: { kind: "secret", set: true },
      updatedAt: AT,
    });
    const res = await app().request(`/projects/${P}/variables`, {
      method: "POST",
      body: JSON.stringify({ name: "API_KEY", value: { kind: "secret", value: SECRET } }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text).value).toEqual({ kind: "secret", set: true });
    await vi.waitFor(() => expect(mockLogAudit).toHaveBeenCalled());
    expect(JSON.stringify(mockLogAudit.mock.calls)).not.toContain(SECRET);
  });
});

describe("hosting ingest", () => {
  const TOKEN = "ingest-token-for-tests";
  const body = JSON.stringify({ usage: [] });
  beforeEach(() => {
    vi.stubEnv("HOSTING_INGEST_TOKEN", TOKEN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("takes a batch with the bearer", async () => {
    engine.ingestHostingBatch.mockResolvedValue(undefined);
    const res = await ingest().request("/api/hosting-ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body,
    });
    expect(res.status).toBe(204);
    expect(engine.ingestHostingBatch).toHaveBeenCalledWith({ usage: [] });
  });

  it("refuses a missing or wrong bearer", async () => {
    for (const headers of [{}, { authorization: "Bearer nope" }, { authorization: TOKEN }]) {
      const res = await ingest().request("/api/hosting-ingest", { method: "POST", headers, body });
      expect(res.status).toBe(403);
    }
    expect(engine.ingestHostingBatch).not.toHaveBeenCalled();
  });

  it("refuses everything when no token is configured", async () => {
    vi.stubEnv("HOSTING_INGEST_TOKEN", "");
    const res = await ingest().request("/api/hosting-ingest", {
      method: "POST",
      headers: { authorization: "Bearer " },
      body,
    });
    expect(res.status).toBe(403);
    expect(engine.ingestHostingBatch).not.toHaveBeenCalled();
  });
});
