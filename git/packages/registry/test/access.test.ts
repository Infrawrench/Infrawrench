import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type RegistryEnv } from "../src/worker";

// Exercise the actual Worker and registry protocol, with a single repository
// in place of Postgres and a synthetic response from the forge.
vi.mock("@infrawrench/server-core/runtime/edge-invocation", () => ({
  withEdgeInvocation: (_env: unknown, _ctx: unknown, run: () => unknown) => run(),
}));
vi.mock("@infrawrench/server-core/db/schema", () => ({
  gitRepositories: {},
  gitNamespaces: {},
  gitContainerImages: {},
  gitContainerManifests: {},
  gitContainerTags: {},
}));
vi.mock("@infrawrench/server-core/db/client", () => {
  const query = {
    select: () => query,
    from: () => query,
    innerJoin: () => query,
    where: () => query,
    limit: () => [{ id: "r1", visibility: "public", namespaceSlug: "org", repoName: "project" }],
  };
  return { db: query };
});

const call = (path: string, auth?: string) =>
  worker.fetch(
    new Request("https://registry.ombud.io/v2/" + path, {
      method: path.endsWith("uploads/") ? "POST" : "GET",
      headers: auth ? { Authorization: auth } : {},
    }),
    {} as RegistryEnv,
    {} as Parameters<typeof worker.fetch>[2],
  );
const token = "token?scope=repository:org/project/tool:pull,push";
const upload = "org/project/tool/blobs/uploads/";
const credentials = "Basic " + btoa("ci:example");

afterEach(() => vi.unstubAllGlobals());

describe("registry access through the repository API", () => {
  it("honors viewer.canPush for the requested repository and rechecks it on upload", async () => {
    const probe = vi.fn(async () =>
      Response.json({ id: "r1", viewer: { access: "write", canPush: true } }),
    );
    vi.stubGlobal("fetch", probe);
    const issued = await call(token, credentials);
    expect(issued.status).toBe(200);
    const { token: bearer } = (await issued.json()) as { token: string };
    expect((await call(upload, "Bearer " + bearer)).status).toBe(202);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenLastCalledWith(
      "https://ombud.io/api/repos/org/project",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: credentials }) }),
    );
    probe.mockResolvedValueOnce(
      Response.json({ id: "r1", viewer: { access: "read", canPush: false } }),
    );
    expect((await call(upload, "Bearer " + bearer)).status).toBe(401);
  });

  it.each([
    { id: "r1", viewer: { access: "read", canAdminister: true, canPush: false } },
    { id: "r1", viewer: { canWrite: true } },
    { id: "r1", viewer: { canPush: "false" } },
    { id: "other", viewer: { canPush: true } },
    { id: "r1" },
  ])("denies pushes without an explicit grant for the same repository (%j)", async (repo) => {
    vi.stubGlobal("fetch", async () => Response.json(repo));
    expect((await call(token, credentials)).status).toBe(401);
    expect((await call(upload, credentials)).status).toBe(401);
  });

  it("keeps public pulls anonymous and rejects unauthenticated writes", async () => {
    const probe = vi.fn();
    vi.stubGlobal("fetch", probe);
    expect((await call("token?scope=repository:org/project/tool:pull")).status).toBe(200);
    expect((await call(token)).status).toBe(401);
    expect((await call(upload)).status).toBe(401);
    expect(probe).not.toHaveBeenCalled();
  });

  it("rejects a redirect without forwarding credentials to its destination", async () => {
    const probe = vi.fn(async () => Response.redirect("https://example.invalid/", 302));
    vi.stubGlobal("fetch", probe);
    expect((await call(token, credentials)).status).toBe(401);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(
      "https://ombud.io/api/repos/org/project",
      expect.objectContaining({ redirect: "manual" }),
    );
  });
});
