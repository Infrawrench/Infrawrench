import { describe, expect, it } from "vitest";
import type { BackendCall } from "../backends";
import { callWorker } from "../backends/worker";
import { backendProblem } from "../validate";
import { HOST, MemoryBucket, backendDeps, bundle, fakeDispatcher, route, target } from "./fixtures";

const RELEASE = "p/proj1/r/r1/";
const SHARED = "p/proj1/shared/";

function call(
  path: string,
  assets: { prefix: string; spa?: boolean } | null,
  init: { method?: string; headers?: Record<string, string> } = {},
): BackendCall {
  const t = target({ kind: "worker", script: "s-r1", assets });
  const url = new URL(`https://${HOST}${path}`);
  return {
    request: new Request(url, { method: init.method ?? "GET", headers: init.headers ?? {} }),
    url,
    bundle: bundle(),
    releaseId: "r1",
    route: route("all", "/*", [t]),
    target: t,
    traceId: "0".repeat(31) + "1",
  };
}

function run(assets: MemoryBucket, c: BackendCall) {
  const { dispatcher, calls } = fakeDispatcher(["s-r1"]);
  return { calls, response: callWorker(c, backendDeps({ assets, dispatcher })) };
}

describe("a Worker's static assets", () => {
  const assets = () =>
    new MemoryBucket()
      .add(`${RELEASE}index.html`, "shell")
      .add(`${RELEASE}logo.svg`, "<svg/>")
      .add(`${SHARED}assets/app-3f9a2c1b.js`, "old build");

  it("answers a GET for a file from the release prefix without running the Worker", async () => {
    const { calls, response } = run(assets(), call("/logo.svg", { prefix: RELEASE }));
    const res = await response;
    expect(await res.text()).toBe("<svg/>");
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(calls).toHaveLength(0);
  });

  it("then the project's shared prefix", async () => {
    const { calls, response } = run(assets(), call("/assets/app-3f9a2c1b.js", { prefix: RELEASE }));
    expect(await (await response).text()).toBe("old build");
    expect(calls).toHaveLength(0);
  });

  it("answers HEAD from the store too", async () => {
    const { calls, response } = run(
      assets(),
      call("/logo.svg", { prefix: RELEASE }, { method: "HEAD" }),
    );
    const res = await response;
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(0);
  });

  it("runs the Worker for a path with no file", async () => {
    const { calls, response } = run(assets(), call("/api/users", { prefix: RELEASE }));
    expect(await (await response).text()).toBe("worker:s-r1");
    expect(calls).toHaveLength(1);
  });

  it("runs the Worker for every method but GET and HEAD, even on a file's path", async () => {
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const { calls, response } = run(assets(), call("/logo.svg", { prefix: RELEASE }, { method }));
      expect(await (await response).text()).toBe("worker:s-r1");
      expect(calls).toHaveLength(1);
    }
  });

  it("runs the Worker for a WebSocket upgrade", async () => {
    const { calls, response } = run(
      assets(),
      call("/logo.svg", { prefix: RELEASE }, { headers: { upgrade: "websocket" } }),
    );
    expect(await (await response).text()).toBe("worker:s-r1");
    expect(calls).toHaveLength(1);
  });

  it("with spa, answers a document request that names no file with the shell, and still runs the Worker for the rest", async () => {
    const spa = { prefix: RELEASE, spa: true };
    const page = run(assets(), call("/settings", spa, { headers: { accept: "text/html" } }));
    expect(await (await page.response).text()).toBe("shell");
    expect(page.calls).toHaveLength(0);
    const api = run(assets(), call("/api/users", spa, { headers: { accept: "application/json" } }));
    expect(await (await api.response).text()).toBe("worker:s-r1");
    expect(api.calls).toHaveLength(1);
  });

  it("without assets, always runs the Worker and reads nothing", async () => {
    const bucket = assets();
    const { calls, response } = run(bucket, call("/logo.svg", null));
    expect(await (await response).text()).toBe("worker:s-r1");
    expect(calls).toHaveLength(1);
    expect(bucket.gets).toEqual([]);
  });

  it("refuses a bundle whose Worker assets are outside the project", () => {
    expect(backendProblem({ kind: "worker", script: "s-r1" }, "proj1")).toBeNull();
    expect(
      backendProblem({ kind: "worker", script: "s-r1", assets: { prefix: RELEASE } }, "proj1"),
    ).toBeNull();
    expect(
      backendProblem(
        { kind: "worker", script: "s-r1", assets: { prefix: RELEASE, spa: true } },
        "proj1",
      ),
    ).toBeNull();
    expect(
      backendProblem(
        { kind: "worker", script: "s-r1", assets: { prefix: "p/other/r/r1/" } },
        "proj1",
      ),
    ).not.toBeNull();
    expect(
      backendProblem(
        { kind: "worker", script: "s-r1", assets: { prefix: RELEASE, spa: "yes" } },
        "proj1",
      ),
    ).not.toBeNull();
  });
});
