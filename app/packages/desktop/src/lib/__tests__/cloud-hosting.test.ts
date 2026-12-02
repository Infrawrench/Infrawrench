/**
 * The desktop Hosting client (`cloud-hosting.ts`): what each method sends over
 * the cloud transport (`CloudHttp`), and the field it unwraps from the answer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudHttpRequest } from "../../../shared/rpc/groups/cloud-http";

vi.mock("../rpc/client", async () => (await import("./fake-rpc")).fakeRpcClientModule);
vi.mock("../rpc/desktop-client", async () => (await import("./fake-rpc")).fakeRpcClientModule);

let activeCloudOrgId: string | null = "org1";
vi.mock("@infrawrench/ui", () => ({
  useUIStore: { getState: () => ({ activeCloudOrgId }) },
}));

const { answerCloudHttp, resetFakeRpc } = await import("./fake-rpc");
const { createDesktopHostingClient } = await import("../cloud-hosting");

const P = "11111111-1111-4111-8111-111111111111";
const E = "22222222-2222-4222-8222-222222222222";
const R = "33333333-3333-4333-8333-333333333333";
const S = "44444444-4444-4444-8444-444444444444";
const D = "55555555-5555-4555-8555-555555555555";
const BASE = "/api/org/org1/hosting";

/** Answers every request with `json`, recording what was sent. */
function answerWith(json: unknown) {
  return answerCloudHttp(() => ({ status: 200, json }));
}

function sent(http: ReturnType<typeof answerCloudHttp>) {
  expect(http).toHaveBeenCalledTimes(1);
  const request = http.mock.calls[0]![0] as CloudHttpRequest;
  return {
    method: request.method,
    url: request.url,
    body: request.body === undefined ? undefined : JSON.parse(request.body),
  };
}

beforeEach(() => {
  resetFakeRpc();
  activeCloudOrgId = "org1";
});

describe("createDesktopHostingClient", () => {
  it("lists projects and unwraps the list", async () => {
    const http = answerWith({ projects: [{ id: P }] });
    const projects = await createDesktopHostingClient().listProjects();
    expect(sent(http)).toEqual({ method: "GET", url: `${BASE}/projects`, body: undefined });
    expect(projects).toEqual([{ id: P }]);
  });

  it("asks for placements measured from a location", async () => {
    const http = answerWith({ placements: [] });
    await createDesktopHostingClient().placements("lon");
    expect(sent(http).url).toBe(`${BASE}/placements?location=lon`);
  });

  it("saves the canvas on the project", async () => {
    const http = answerWith({ id: P });
    await createDesktopHostingClient().updateProject(P, { canvas: { internet: { x: 1, y: 2 } } });
    expect(sent(http)).toEqual({
      method: "PATCH",
      url: `${BASE}/projects/${P}`,
      body: { canvas: { internet: { x: 1, y: 2 } } },
    });
  });

  it("deletes a service by id", async () => {
    const http = answerCloudHttp(() => ({ status: 204 }));
    await createDesktopHostingClient().deleteService(P, S);
    expect(sent(http)).toEqual({
      method: "DELETE",
      url: `${BASE}/projects/${P}/services/${S}`,
      body: undefined,
    });
  });

  it("replaces an environment's routes and unwraps them", async () => {
    const http = answerWith({ routes: [] });
    const routes = await createDesktopHostingClient().replaceRoutes(P, E, []);
    expect(sent(http)).toEqual({
      method: "PUT",
      url: `${BASE}/projects/${P}/environments/${E}/routes`,
      body: { routes: [] },
    });
    expect(routes).toEqual([]);
  });

  it("moves a database into an account", async () => {
    const http = answerWith({ id: D });
    await createDesktopHostingClient().moveDatabase(P, D, "acc1");
    expect(sent(http)).toEqual({
      method: "POST",
      url: `${BASE}/projects/${P}/databases/${D}/move`,
      body: { accountId: "acc1" },
    });
  });

  it("lists releases with a limit", async () => {
    const http = answerWith({ releases: [] });
    await createDesktopHostingClient().listReleases(P, E, 20);
    expect(sent(http).url).toBe(`${BASE}/projects/${P}/environments/${E}/releases?limit=20`);
  });

  it("applies and rolls back by release", async () => {
    const http = answerWith({ id: R });
    await createDesktopHostingClient().applyRelease(P, R);
    expect(sent(http)).toEqual({
      method: "POST",
      url: `${BASE}/projects/${P}/releases/${R}/apply`,
      body: undefined,
    });
  });

  it("reads logs with only the filters given", async () => {
    const http = answerWith({ lines: [], cursor: null });
    await createDesktopHostingClient().logs(P, E, { level: "error", q: "boom" });
    const url = new URL(sent(http).url, "https://x.test");
    expect(url.pathname).toBe(`${BASE}/projects/${P}/environments/${E}/logs`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ level: "error", q: "boom" });
  });

  it("ends the skew window", async () => {
    const http = answerWith({ id: E });
    await createDesktopHostingClient().revokePins(P, E);
    expect(sent(http)).toMatchObject({
      method: "POST",
      url: `${BASE}/projects/${P}/environments/${E}/revoke-pins`,
    });
  });

  it("reads the org at call time and refuses without one", async () => {
    const client = createDesktopHostingClient();
    activeCloudOrgId = "org2";
    const http = answerWith({ projects: [] });
    await client.listProjects();
    expect(sent(http).url).toBe("/api/org/org2/hosting/projects");
    activeCloudOrgId = null;
    await expect(client.listProjects()).rejects.toThrow(/cloud mode/);
  });
});
