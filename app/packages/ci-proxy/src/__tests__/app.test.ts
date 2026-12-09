import { describe, expect, it } from "vitest";
import { handle, tick, type Deps } from "../app";
import type { ArtifactBody, ArtifactBucket } from "../artifacts";
import { Pool } from "../pool";
import { MemoryRunnerList } from "../runners";
import { MemoryStore } from "../store";
import { legacyOwnersOf, MAX_PER_SCOPE, MemoryValues, open, secretsKey } from "../values";

/** A fixed test key; 32 bytes of 7, not a real secret. */
const TEST_SECRETS_KEY = btoa(String.fromCharCode(...new Array<number>(32).fill(7)));

const PROXY_KEY = "proxy-test-key-not-a-real-secret";
const RUNNER_KEY = "runner-test-key-not-a-real-secret";

/** A runner as the proxy sees it: just enough of `iwci serve`. */
class FakeRunner {
  slotsFree: number;
  runs: Array<{ id: string; body: Record<string, unknown> }> = [];
  schedules: unknown = {
    owner: "github.com-acme",
    "repo-id": "web",
    branch: "main",
    commit: "c0ffee",
    pipelines: [
      {
        file: ".infrawrench/ci/nightly.yml",
        name: "Nightly",
        cron: ["0 3 * * *"],
        text: "name: Nightly",
      },
    ],
    problems: [],
  };
  scheduleReads: Array<Record<string, unknown>> = [];
  down = false;
  /** Answers everything as Cloudflare does for a tunnel with no connector. */
  tunnelDown = false;
  draining = false;
  cleared: string[] = [];
  /** A run's state by id; finished unless set. */
  states = new Map<string, string>();
  cancels: Array<{ id: string; body: unknown }> = [];
  resolved: Array<Record<string, unknown>> = [];
  /** Calls to a run's cloud job routes: method, path and body. */
  jobCalls: Array<{ method: string; path: string; body: string }> = [];
  /** Whether it says it can share a run (a runner from before does not). */
  split = false;
  /** Whether it says it takes `notify` (a runner from before does not). */
  notify = false;
  /** The offers to help another runner's run it took. */
  helps: Array<Record<string, unknown>> = [];
  /** Answers an offer to help with 429, as a runner helping enough does. */
  refusesHelp = false;
  /** The platforms it lists in its capacity; `null` for a runner from before the field. */
  platforms: unknown = null;
  /** The prepare requests it took. */
  prepares: Array<Record<string, unknown>> = [];

  constructor(
    readonly url: string,
    readonly slotsTotal: number,
    free: number,
  ) {
    this.slotsFree = free;
  }

  async handle(path: string, init: RequestInit): Promise<Response> {
    if (this.down) throw new Error("connection refused");
    if (this.tunnelDown) {
      return new Response("<html>error code: 1033</html>", {
        status: 530,
        headers: { "Content-Type": "text/html" },
      });
    }
    const auth = new Headers(init.headers).get("Authorization");
    if (auth !== `Bearer ${RUNNER_KEY}`) return new Response("{}", { status: 401 });
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (path === "/v1/capacity") {
      return json(200, {
        draining: this.draining,
        version: "1.0.0",
        slots_total: this.slotsTotal,
        slots_free: this.slotsFree,
        runs_active: this.runs.length,
        ...(this.split ? { split: true, runs_helping: this.helps.length } : {}),
        ...(this.notify ? { notify: true } : {}),
        ...(this.platforms === null ? {} : { platforms: this.platforms }),
      });
    }
    const cancel = /^\/v1\/runs\/([0-9a-f]{32})\/cancel$/.exec(path);
    if (cancel && init.method === "POST") {
      const id = cancel[1] ?? "";
      this.cancels.push({ id, body: JSON.parse(String(init.body)) as unknown });
      if (this.states.get(id) !== "running") return json(200, { id, state: "finished" });
      return json(202, { id, state: "cancelling" });
    }
    const jobs = /^\/v1\/runs\/([0-9a-f]{32})\/jobs(\/[^/?]+)?(\/[a-z]+)?(\?.*)?$/.exec(path);
    if (jobs) {
      const body =
        init.body === undefined || init.body === null ? "" : await new Response(init.body).text();
      this.jobCalls.push({ method: init.method ?? "GET", path, body });
      const [, id = "", job = "", action = ""] = jobs;
      if (action === "/claim") {
        const base = `/v1/runs/${id}/jobs${job}`;
        return json(200, {
          run: id,
          claim: "c".repeat(32),
          env: { TOKEN: "s3cret" },
          inputs: { url: `${base}/inputs?claim=${"c".repeat(32)}`, files: 1 },
          artifacts: { url: `${base}/artifacts?claim=${"c".repeat(32)}`, paths: ["/app/out"] },
        });
      }
      if (action === "/inputs") {
        return new Response("tar bytes", { headers: { "Content-Type": "application/x-tar" } });
      }
      if (action === "/log") return json(409, { error: "it is cancelled", state: "cancelled" });
      return json(200, { run: id, state: "ok" });
    }
    if (path === "/v1/concurrency" && init.method === "POST") {
      this.resolved.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return json(200, { commit: "c0ffee", pipelines: [] });
    }
    if (path === "/v1/prepare" && init.method === "POST") {
      if (this.slotsFree === 0) return json(429, { error: "full" });
      this.prepares.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return json(202, { state: "preparing" });
    }
    if (path.startsWith("/v1/runs") && init.method === "POST") {
      const sent = JSON.parse(String(init.body)) as { split?: { of?: string } };
      if (typeof sent.split?.of === "string") {
        // Helping takes no slot and is no run of this runner's.
        if (this.refusesHelp) return json(429, { error: "helping enough" });
        this.helps.push(sent as Record<string, unknown>);
        return json(202, { id: "f".repeat(32), state: "running" });
      }
      if (this.slotsFree === 0) return json(429, { error: "full" });
      const id = (this.runs.length + 1).toString(16).padStart(32, "0");
      this.runs.push({ id, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      this.slotsFree--;
      return json(202, { id, state: "running", url: `/v1/runs/${id}` });
    }
    const logs = /^\/v1\/runs\/([0-9a-f]{32})\/logs$/.exec(path);
    if (logs) {
      return new Response("event: run-finished\ndata: {}\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    const status = /^\/v1\/runs\/([0-9a-f]{32})(\?.*)?$/.exec(path);
    if (status) {
      const id = status[1] ?? "";
      return json(200, { id, state: this.states.get(id) ?? "finished", runner: this.url });
    }
    if (path === "/v1/schedules/read") {
      this.scheduleReads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return json(200, this.schedules);
    }
    if (path.startsWith("/v1/usage/")) return json(200, { runner: this.url });
    const clear = /^\/v1\/storage\/([^/]+)\/([^/]+)$/.exec(path);
    if (clear && init.method === "DELETE") {
      this.cleared.push(`${clear[1]}/${clear[2]}`);
      return json(200, { owner: clear[1], "repo-id": clear[2], deleted_objects: 3 });
    }
    return json(404, { error: "no route" });
  }
}

async function setup(runners: FakeRunner[], now = 1_800_000_000, withKey = true) {
  const byUrl = new Map(runners.map((r) => [r.url, r]));
  const fetchFn = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const runner = byUrl.get(url.origin);
    if (!runner) throw new Error("no such host");
    return runner.handle(url.pathname + url.search, init);
  };
  const store = new MemoryStore();
  const clock = { now };
  const values = new MemoryValues();
  const deps: Deps = {
    pool: Pool.fromList(runners.map((r) => r.url).join(","), RUNNER_KEY, fetchFn),
    runnerList: new MemoryRunnerList(),
    store,
    values,
    secretsKey: withKey ? await secretsKey(TEST_SECRETS_KEY) : null,
    proxyKey: PROXY_KEY,
    now: () => clock.now,
  };
  const call = (method: string, path: string, body?: unknown, key = PROXY_KEY) =>
    handle(
      new Request(`https://proxy.example${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      deps,
    );
  return { deps, store, values, call, clock };
}

describe("proxy", () => {
  it("needs the proxy key everywhere but /healthz", async () => {
    const { call } = await setup([new FakeRunner("http://a.test", 4, 4)]);
    expect((await call("GET", "/healthz", undefined, "")).status).toBe(200);
    expect((await call("GET", "/v1/capacity", undefined, "wrong")).status).toBe(401);
    expect((await call("GET", "/v1/capacity", undefined, RUNNER_KEY)).status).toBe(401);
    expect((await call("GET", "/v1/capacity")).status).toBe(200);
  });

  it("places runs by free slots when no runner reports memory, and routes back by id", async () => {
    const a = new FakeRunner("http://a.test", 8, 1);
    const b = new FakeRunner("http://b.test", 8, 5);
    const { call } = await setup([a, b]);
    const res = await call("POST", "/v1/runs", {
      repo: "https://github.com/acme/web",
      branch: "main",
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { id: string; url: string };
    expect(b.runs.length).toBe(1);
    expect(body.id).toMatch(/^1\.[0-9a-f]{32}$/);
    expect(body.url).toBe(`/v1/runs/${body.id}`);
    const status = (await (await call("GET", `/v1/runs/${body.id}`)).json()) as {
      runner: string;
      id: string;
    };
    expect(status.runner).toBe("http://b.test");
    expect(status.id).toBe(body.id);
    const logs = await call("GET", `/v1/runs/${body.id}/logs`);
    expect(logs.headers.get("Content-Type")).toBe("text/event-stream");
    expect(await logs.text()).toContain("run-finished");
    expect((await call("GET", "/v1/runs/9.00000000000000000000000000000001")).status).toBe(404);
  });

  it("reads a finished run's report from the store when its runner is gone", async () => {
    const a = new FakeRunner("http://a.test", 4, 4);
    const { deps, call } = await setup([a]);
    const runId = "ab".repeat(16);
    const report = { id: runId, owner: "github.com-acme", state: "finished", result: { ok: 1 } };
    const reads: string[] = [];
    const bucket: ArtifactBucket = {
      async get(key) {
        reads.push(key);
        if (key !== `runs/github.com-acme/${runId}.json`) return null;
        const text = JSON.stringify(report);
        return {
          key,
          size: text.length,
          httpEtag: '"1"',
          body: new Response(text).body,
        } as ArtifactBody;
      },
      async head() {
        return null;
      },
      async list() {
        return { objects: [], truncated: false };
      },
      async delete() {},
    };
    deps.downloads = {
      bucket,
      key: null,
      sweep: { read: async () => ({ cursor: null, finishedAt: null }), write: async () => {} },
    };
    const path = `/v1/runs/0.${runId}?owner=github.com-acme`;

    // Up: the runner answers, and the store is not read.
    expect(((await (await call("GET", path)).json()) as { runner: string }).runner).toBe(
      "http://a.test",
    );
    expect(reads).toEqual([]);

    // A spot host reclaimed: the connection fails, or its tunnel has no connector.
    for (const gone of ["down", "tunnelDown"] as const) {
      a[gone] = true;
      const res = await call("GET", path);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ...report, id: `0.${runId}` });
      a[gone] = false;
    }

    // A runner taken out of the list.
    const gone = await call("GET", `/v1/runs/old-runner.${runId}?owner=github.com-acme`);
    expect(((await gone.json()) as { id: string }).id).toBe(`old-runner.${runId}`);

    // No report (still running, or never finished), no owner, a bad owner, or logs: as before.
    a.down = true;
    const other = "cd".repeat(16);
    expect((await call("GET", `/v1/runs/0.${other}?owner=github.com-acme`)).status).toBe(502);
    expect((await call("GET", `/v1/runs/0.${runId}`)).status).toBe(502);
    expect((await call("GET", `/v1/runs/0.${runId}?owner=..`)).status).toBe(502);
    expect((await call("GET", `/v1/runs/0.${runId}/logs?owner=github.com-acme`)).status).toBe(502);
    expect((await call("GET", `/v1/runs/old-runner.${runId}`)).status).toBe(404);
  });

  it("passes over full and down runners, and says 429 only when all are", async () => {
    const a = new FakeRunner("http://a.test", 2, 0);
    const b = new FakeRunner("http://b.test", 2, 1);
    const c = new FakeRunner("http://c.test", 2, 2);
    c.down = true;
    const { call } = await setup([a, b, c]);
    expect((await call("POST", "/v1/runs", { repo: "r", branch: "main" })).status).toBe(202);
    expect(b.runs.length).toBe(1);
    const res = await call("POST", "/v1/runs", { repo: "r", branch: "main" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("10");
    const cap = (await (await call("GET", "/v1/capacity")).json()) as {
      slots_total: number;
      runners: Array<{ up: boolean }>;
    };
    expect(cap.slots_total).toBe(4);
    expect(cap.runners.map((r) => r.up)).toEqual([true, true, false]);
  });

  it("forwards storage and usage to a runner that answers", async () => {
    const a = new FakeRunner("http://a.test", 2, 2);
    a.down = true;
    const b = new FakeRunner("http://b.test", 2, 2);
    const { call } = await setup([a, b]);
    const usage = (await (await call("GET", "/v1/usage/github.com-acme?month=2026-11")).json()) as {
      runner: string;
    };
    expect(usage.runner).toBe("http://b.test");
  });

  it("clears a repository's caches on a runner that answers, and checks the ids", async () => {
    const a = new FakeRunner("http://a.test", 2, 2);
    a.down = true;
    const b = new FakeRunner("http://b.test", 2, 2);
    const { call } = await setup([a, b]);
    const res = await call("DELETE", "/v1/storage/github.com-acme/web");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { deleted_objects: number }).deleted_objects).toBe(3);
    expect(b.cleared).toEqual(["github.com-acme/web"]);

    expect((await call("DELETE", "/v1/storage/github.com-acme/..")).status).toBe(404);
    expect((await call("DELETE", "/v1/storage/github.com-acme/a..b")).status).toBe(400);
    expect((await call("DELETE", "/v1/storage/github.com-acme/we%20b")).status).toBe(400);
    expect(b.cleared).toEqual(["github.com-acme/web"]);

    b.down = true;
    expect((await call("DELETE", "/v1/storage/github.com-acme/web")).status).toBe(503);
  });

  it("passes a run's no-task-cache on to the runner", async () => {
    const runner = new FakeRunner("http://a.test", 2, 2);
    const { call } = await setup([runner]);
    const res = await call("POST", "/v1/runs", {
      repo: "https://github.com/acme/web",
      branch: "main",
      "no-task-cache": true,
    });
    expect(res.status).toBe(202);
    expect(runner.runs[0]?.body["no-task-cache"]).toBe(true);
  });

  it("reads a branch's schedules for the app with its token, storing nothing", async () => {
    const runner = new FakeRunner("http://a.test", 4, 4);
    const { call, store, values } = await setup([runner]);
    await values.put("var", "github.com-acme", "", "STAGE", "prod", 1);
    await values.put("secret", "github.com-acme", "", "DEPLOY", "sealed", 1);
    const res = await call("POST", "/v1/schedules/read", {
      repo: "https://github.com/acme/web.git",
      owner: "github.com-acme",
      "repo-id": "web",
      "default-branch": "main",
      token: "ghs_installation",
      trusted: true,
    });
    expect(res.status).toBe(200);
    const read = (await res.json()) as { pipelines: Array<{ text: string }> };
    expect(read.pipelines[0]?.text).toBe("name: Nightly");
    const sent = runner.scheduleReads[0];
    // The clone token reaches the runner; secrets and `trusted` never do.
    expect(sent?.token).toBe("ghs_installation");
    expect(sent?.vars).toEqual({ STAGE: "prod" });
    expect(sent).not.toHaveProperty("secrets");
    expect(sent).not.toHaveProperty("trusted");
    // Nothing registered: the proxy's own Cron Trigger will not fire it.
    expect(await store.all()).toEqual([]);
  });

  it("registers schedules without tokens and fires each due pipeline once", async () => {
    const runner = new FakeRunner("http://a.test", 4, 4);
    const { call, deps, store, clock } = await setup([runner]);
    expect(
      (await call("PUT", "/v1/schedules", { repo: "https://github.com/acme/web", token: "x" }))
        .status,
    ).toBe(400);
    const reg = await call("PUT", "/v1/schedules", {
      repo: "https://github.com/acme/web",
      "storage-quota": 1024,
    });
    expect(reg.status).toBe(201);
    const listed = (await (await call("GET", "/v1/schedules/github.com-acme")).json()) as {
      schedules: Array<{ pipelines: Array<{ cron: string[]; text?: string }> }>;
    };
    expect(listed.schedules[0]?.pipelines[0]?.cron).toEqual(["0 3 * * *"]);
    expect(listed.schedules[0]?.pipelines[0]?.text).toBeUndefined();

    // 03:00 UTC on some day: due. Twice for the same minute fires once.
    const three = Date.UTC(2026, 10, 9, 3, 0) / 1000;
    expect((await tick(deps, three)).started).toEqual([
      "github.com-acme/web/.infrawrench/ci/nightly.yml",
    ]);
    expect((await tick(deps, three + 20)).started).toEqual([]);
    expect(runner.runs.length).toBe(1);
    expect(runner.runs[0]?.body).toMatchObject({
      event: "schedule",
      branch: "main",
      pipeline: "name: Nightly",
      "storage-quota": 1024,
    });
    // Not due a minute later.
    expect((await tick(deps, three + 60)).started).toEqual([]);

    // Full: skipped and recorded, not queued.
    runner.slotsFree = 0;
    const next = Date.UTC(2026, 10, 10, 3, 0) / 1000;
    expect((await tick(deps, next)).skipped).toHaveLength(1);
    expect([...store.fires.values()].some((f) => f.outcome === "no-capacity")).toBe(true);

    // A refresh that fails keeps the pipelines it had.
    clock.now += 3600;
    runner.down = true;
    const refreshed = await tick(deps, Date.UTC(2026, 10, 11, 4, 0) / 1000);
    expect(refreshed.refreshed).toBe(1);
    const row = (await store.all())[0];
    expect(row?.pipelines).toHaveLength(1);
    expect(row?.error).toBeTruthy();

    expect((await call("DELETE", "/v1/schedules/github.com-acme/web")).status).toBe(200);
    expect((await store.all()).length).toBe(0);
  });
});

describe("concurrency", () => {
  it("resolves a request's groups on any runner with variables but never secrets", async () => {
    const a = new FakeRunner("http://a.test", 2, 0);
    a.down = true;
    const b = new FakeRunner("http://b.test", 2, 0);
    const { call, values } = await setup([a, b]);
    await values.put("var", "github.com-acme", "", "STAGE", "prod", 1);
    await values.put("secret", "github.com-acme", "", "TOKEN", "sealed", 1);
    const res = await call("POST", "/v1/concurrency", {
      repo: "https://github.com/acme/web",
      branch: "main",
      trusted: true,
      secrets: { OWN: "x" },
      vars: { MINE: "1" },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { commit: string }).commit).toBe("c0ffee");
    const sent = b.resolved[0];
    expect(sent?.vars).toEqual({ STAGE: "prod", MINE: "1" });
    expect(sent).not.toHaveProperty("secrets");
    expect(sent).not.toHaveProperty("trusted");

    b.down = true;
    expect((await call("POST", "/v1/concurrency", { repo: "r", branch: "main" })).status).toBe(503);
  });

  it("cancels a run, or some of its pipelines, on the runner that has it", async () => {
    const a = new FakeRunner("http://a.test", 4, 1);
    const b = new FakeRunner("http://b.test", 4, 4);
    const { call } = await setup([a, b]);
    const started = (await (
      await call("POST", "/v1/runs", { repo: "https://github.com/acme/web", branch: "main" })
    ).json()) as { id: string };
    const runnerId = started.id.split(".")[1] ?? "";
    b.states.set(runnerId, "running");

    const whole = await call("POST", `/v1/runs/${started.id}/cancel`);
    expect(whole.status).toBe(202);
    expect(((await whole.json()) as { id: string }).id).toBe(started.id);
    const some = await call("POST", `/v1/runs/${started.id}/cancel`, {
      pipelines: [".infrawrench/ci/test.yml"],
    });
    expect(some.status).toBe(202);
    expect(b.cancels).toEqual([
      { id: runnerId, body: {} },
      { id: runnerId, body: { pipelines: [".infrawrench/ci/test.yml"] } },
    ]);
    expect(a.cancels).toEqual([]);

    expect((await call("POST", "/v1/runs/9.00000000000000000000000000000001/cancel")).status).toBe(
      404,
    );
    expect((await call("POST", `/v1/runs/${started.id}/stop`)).status).toBe(404);
  });

  it("cancels or waits for the group's scheduled run, and fires one of a group per minute", async () => {
    const runner = new FakeRunner("http://a.test", 8, 8);
    const pipeline = (file: string, cancel: boolean) => ({
      file,
      name: file,
      cron: ["0 * * * *"],
      text: `name: ${file}`,
      concurrency: { group: "Nightly", "cancel-in-progress": cancel },
    });
    runner.schedules = {
      owner: "github.com-acme",
      "repo-id": "web",
      branch: "main",
      commit: "c0ffee",
      pipelines: [pipeline("a.yml", false), pipeline("b.yml", false)],
      problems: [],
    };
    const { call, deps, store } = await setup([runner]);
    expect(
      (await call("PUT", "/v1/schedules", { repo: "https://github.com/acme/web" })).status,
    ).toBe(201);

    // Both due: only the last of the group fires.
    const day1 = Date.UTC(2026, 10, 9, 3, 0) / 1000;
    const first = await tick(deps, day1);
    expect(first.started).toEqual(["github.com-acme/web/b.yml"]);
    expect(first.skipped).toEqual(["github.com-acme/web/a.yml"]);
    expect(runner.runs).toHaveLength(1);

    // Still running an hour later: without cancel-in-progress the next fire waits (skipped).
    const runningId = runner.runs[0]?.id ?? "";
    runner.states.set(runningId, "running");
    const day2 = Date.UTC(2026, 10, 9, 4, 0) / 1000;
    const second = await tick(deps, day2);
    expect(second.started).toEqual([]);
    expect(second.skipped).toHaveLength(2);
    expect([...store.fires.values()].map((f) => f.outcome)).toContain(
      `concurrency: waiting for 0.${runningId} in group nightly`,
    );
    expect(runner.cancels).toEqual([]);

    // With cancel-in-progress the running one is cancelled and the new one fires.
    const row = (await store.all())[0];
    if (!row) throw new Error("no row");
    row.pipelines = [pipeline("b.yml", true)];
    await store.put(row);
    const day3 = Date.UTC(2026, 10, 9, 5, 0) / 1000;
    const third = await tick(deps, day3);
    expect(third.started).toEqual(["github.com-acme/web/b.yml"]);
    expect(runner.cancels).toEqual([{ id: runningId, body: {} }]);
  });
});

describe("secrets and variables", () => {
  const repo = "https://github.com/acme/web";

  it("seals secrets, never lists their values, and scopes by org and repo", async () => {
    const { call, values, deps } = await setup([new FakeRunner("http://a.test", 4, 4)]);
    expect(
      (await call("PUT", "/v1/orgs/github.com-acme/secrets/NPM_TOKEN", { value: "org-token" }))
        .status,
    ).toBe(200);
    expect(
      (
        await call("PUT", "/v1/orgs/github.com-acme/repos/web/secrets/NPM_TOKEN", {
          value: "repo-token",
        })
      ).status,
    ).toBe(200);
    expect(
      (await call("PUT", "/v1/orgs/github.com-acme/vars/REGION", { value: "eu" })).status,
    ).toBe(200);
    // Stored sealed, bound to its scope: the org's row will not open as the repo's.
    const row = (await values.list("secret", "github.com-acme", ""))[0];
    expect(row?.value.startsWith("v1.")).toBe(true);
    expect(row?.value).not.toContain("org-token");
    const key = deps.secretsKey;
    if (key === null) throw new Error("no key");
    expect(await open(key, "github.com-acme", "", "NPM_TOKEN", row?.value ?? "")).toBe("org-token");
    expect(await open(key, "github.com-acme", "web", "NPM_TOKEN", row?.value ?? "")).toBeNull();
    // Listing names, not values; variables do show values.
    const listed = await (await call("GET", "/v1/orgs/github.com-acme/secrets")).text();
    expect(listed).toContain("NPM_TOKEN");
    expect(listed).not.toContain("org-token");
    const vars = (await (await call("GET", "/v1/orgs/github.com-acme/vars")).json()) as {
      vars: Array<{ value: string }>;
    };
    expect(vars.vars[0]?.value).toBe("eu");
    // Bad names and bad bodies.
    expect((await call("PUT", "/v1/orgs/github.com-acme/secrets/9X", { value: "v" })).status).toBe(
      400,
    );
    expect((await call("PUT", "/v1/orgs/github.com-acme/secrets/X", { v: "v" })).status).toBe(400);
    expect((await call("PUT", "/v1/orgs/a..b/secrets/X", { value: "v" })).status).toBe(400);
    expect(
      (await call("DELETE", "/v1/orgs/github.com-acme/repos/web/secrets/NPM_TOKEN")).status,
    ).toBe(200);
    expect(
      (await call("DELETE", "/v1/orgs/github.com-acme/repos/web/secrets/NPM_TOKEN")).status,
    ).toBe(404);
  });

  it("refuses to store secrets without SECRETS_KEY", async () => {
    const { call } = await setup([new FakeRunner("http://a.test", 4, 4)], 1_800_000_000, false);
    expect((await call("PUT", "/v1/orgs/o/secrets/X", { value: "v" })).status).toBe(503);
    expect((await call("PUT", "/v1/orgs/o/vars/X", { value: "v" })).status).toBe(200);
  });

  it("hands runs the repo's values over the org's, and keeps secrets from untrusted pull requests", async () => {
    const runner = new FakeRunner("http://a.test", 8, 8);
    const { call } = await setup([runner]);
    await call("PUT", "/v1/orgs/github.com-acme/secrets/TOKEN", { value: "org" });
    await call("PUT", "/v1/orgs/github.com-acme/repos/web/secrets/TOKEN", { value: "repo" });
    await call("PUT", "/v1/orgs/github.com-acme/secrets/ONLY_ORG", { value: "o" });
    await call("PUT", "/v1/orgs/github.com-acme/vars/REGION", { value: "eu" });

    expect((await call("POST", "/v1/runs", { repo, branch: "main" })).status).toBe(202);
    expect(runner.runs[0]?.body).toMatchObject({
      secrets: { TOKEN: "repo", ONLY_ORG: "o" },
      vars: { REGION: "eu" },
    });

    await call("POST", "/v1/runs", { repo, branch: "fix", event: "pull-request" });
    expect(runner.runs[1]?.body.secrets).toBeUndefined();
    expect(runner.runs[1]?.body.vars).toEqual({ REGION: "eu" });

    await call("POST", "/v1/runs", {
      repo,
      branch: "fix",
      event: "pull-request",
      trusted: true,
      vars: { REGION: "us" },
    });
    expect(runner.runs[2]?.body).toMatchObject({
      secrets: { TOKEN: "repo" },
      vars: { REGION: "us" },
    });
    // The runner trusts a pull request only when told.
    expect(runner.runs[2]?.body.trusted).toBe(true);
    expect("trusted" in (runner.runs[0]?.body ?? {})).toBe(false);
  });

  it("puts a secret the request carries over a stored one of the same name", async () => {
    // The app mints a Terraform run's job token into the request's `secrets`
    // as IW_GIT_JOB_TOKEN. A secret someone stored under that name must not
    // take its place, or the job would present a credential of their choosing.
    const runner = new FakeRunner("http://a.test", 8, 8);
    const { call } = await setup([runner]);
    await call("PUT", "/v1/orgs/github.com-acme/secrets/IW_GIT_JOB_TOKEN", { value: "stored-org" });
    await call("PUT", "/v1/orgs/github.com-acme/repos/web/secrets/IW_GIT_JOB_TOKEN", {
      value: "stored-repo",
    });
    await call("PUT", "/v1/orgs/github.com-acme/secrets/OTHER", { value: "kept" });
    await call("POST", "/v1/runs", {
      repo,
      branch: "main",
      secrets: { IW_GIT_JOB_TOKEN: "minted-for-this-run" },
    });
    expect(runner.runs[0]?.body.secrets).toEqual({
      IW_GIT_JOB_TOKEN: "minted-for-this-run",
      OTHER: "kept",
    });
  });

  it("lends connections, keys and resources only to trusted runs", async () => {
    const runner = new FakeRunner("http://a.test", 8, 8);
    const { call } = await setup([runner]);
    const lent = { connections: { prod: { env: { KUBECONFIG: "/root/.kube/config" } } } };
    await call("POST", "/v1/runs", { repo, branch: "main", lent });
    await call("POST", "/v1/runs", { repo, branch: "fix", event: "pull-request", lent });
    await call("POST", "/v1/runs", {
      repo,
      branch: "fix",
      event: "pull-request",
      trusted: true,
      lent,
    });
    expect(runner.runs[0]?.body.lent).toEqual(lent);
    expect(runner.runs[0]?.body).not.toHaveProperty("trusted");
    expect(runner.runs[1]?.body).not.toHaveProperty("lent");
    expect(runner.runs[1]?.body).not.toHaveProperty("trusted");
    expect(runner.runs[2]?.body).toMatchObject({ lent, trusted: true });

    // Neither parsing nor warming needs them.
    await call("POST", "/v1/concurrency", { repo, branch: "main", lent, trusted: true });
    expect(runner.resolved[0]).not.toHaveProperty("lent");
    expect(runner.resolved[0]).not.toHaveProperty("trusted");
  });

  it("gives a manual run its secrets and what it is lent, and passes its file and inputs through", async () => {
    const runner = new FakeRunner("http://a.test", 4, 4);
    const { call } = await setup([runner]);
    await call("PUT", "/v1/orgs/github.com-acme/secrets/TOKEN", { value: "deploy" });
    const lent = { connections: { prod: { env: { KUBECONFIG: "/root/.kube/config" } } } };
    const inputs = { urls: "$(id)\n'x'", force: true, shards: 3 };
    expect(
      (
        await call("POST", "/v1/runs", {
          repo,
          branch: "feature/x",
          event: "manual",
          "pipeline-file": ".infrawrench/ci/purge.yml",
          inputs,
          lent,
        })
      ).status,
    ).toBe(202);
    // A branch of the repository itself, as a push: secrets and what the
    // app lent, with nothing to vouch for, and the inputs as sent.
    expect(runner.runs[0]?.body).toMatchObject({
      event: "manual",
      "pipeline-file": ".infrawrench/ci/purge.yml",
      inputs,
      secrets: { TOKEN: "deploy" },
      lent,
    });
    expect(runner.runs[0]?.body).not.toHaveProperty("trusted");
  });

  it("gives scheduled runs their secrets", async () => {
    const runner = new FakeRunner("http://a.test", 4, 4);
    const { call, deps } = await setup([runner]);
    runner.schedules = {
      owner: "github.com-acme",
      "repo-id": "web",
      branch: "main",
      commit: "c0ffee",
      pipelines: [{ file: "n.yml", name: "N", cron: ["* * * * *"], text: "name: N" }],
      problems: [],
    };
    await call("PUT", "/v1/schedules", { repo });
    await call("PUT", "/v1/orgs/github.com-acme/secrets/TOKEN", { value: "nightly" });
    await tick(deps, Date.UTC(2026, 10, 9, 3, 0) / 1000);
    expect(runner.runs[0]?.body).toMatchObject({
      event: "schedule",
      secrets: { TOKEN: "nightly" },
    });
  });

  it("reads legacy git.infrawrench.com secrets and vars for ombud.io runs, respecting scope precedence", async () => {
    const runner = new FakeRunner("http://a.test", 8, 8);
    const { call, values } = await setup([runner]);
    const ombudRepo = "https://ombud.io/Acme/web.git";

    // Stored before the domain move under git.infrawrench.com-acme.
    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/secrets/A", { value: "legacy-org" });
    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/secrets/B", { value: "legacy-org" });
    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/secrets/C", { value: "legacy-org" });
    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/repos/web/secrets/C", {
      value: "legacy-repo",
    });
    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/repos/web/secrets/D", {
      value: "legacy-repo",
    });
    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/vars/ENV", { value: "legacy-org" });
    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/repos/web/vars/ONLY_REPO", {
      value: "legacy-repo",
    });
    // A corrupted legacy row that the canonical owner overrides must not break the run.
    await values.put("secret", "git.infrawrench.com-acme", "", "CORRUPT", "v1.bad.data", 1);

    // Canonical ombud.io-acme values override legacy ones in the same scope,
    // while repo scope still overrides org scope.
    await call("PUT", "/v1/orgs/ombud.io-acme/secrets/B", { value: "current-org" });
    await call("PUT", "/v1/orgs/ombud.io-acme/secrets/CORRUPT", { value: "fixed" });
    await call("PUT", "/v1/orgs/ombud.io-acme/repos/web/secrets/D", { value: "current-repo" });
    await call("PUT", "/v1/orgs/ombud.io-acme/vars/ENV", { value: "current-org" });

    expect(
      (
        await call("POST", "/v1/runs", {
          repo: ombudRepo,
          owner: "ombud.io-acme",
          "repo-id": "web",
          branch: "main",
          event: "schedule",
        })
      ).status,
    ).toBe(202);
    expect(runner.runs[0]?.body).toMatchObject({
      secrets: {
        A: "legacy-org",
        B: "current-org",
        C: "legacy-repo",
        D: "current-repo",
        CORRUPT: "fixed",
      },
      vars: {
        ENV: "current-org",
        ONLY_REPO: "legacy-repo",
      },
    });

    // Untrusted pull requests still receive legacy vars, never legacy secrets.
    await call("POST", "/v1/runs", { repo: ombudRepo, branch: "pr", event: "pull-request" });
    expect(runner.runs[1]?.body.secrets).toBeUndefined();
    expect(runner.runs[1]?.body.vars).toEqual({ ENV: "current-org", ONLY_REPO: "legacy-repo" });

    // Concurrency and schedule reads also see legacy vars, never secrets.
    await call("POST", "/v1/concurrency", { repo: ombudRepo, branch: "main" });
    expect(runner.resolved[0]?.vars).toEqual({ ENV: "current-org", ONLY_REPO: "legacy-repo" });
    expect(runner.resolved[0]?.secrets).toBeUndefined();

    // A GitHub repository of the same name never reads forge secrets or vars.
    await call("POST", "/v1/runs", { repo: "https://github.com/acme/web", branch: "main" });
    expect(runner.runs[2]?.body.secrets).toBeUndefined();
    expect(runner.runs[2]?.body.vars).toBeUndefined();
  });

  it("merges legacy git.infrawrench.com values on GET, migrates on PUT, and removes on DELETE", async () => {
    const { call, values, deps } = await setup([new FakeRunner("http://a.test", 4, 4)]);
    const key = deps.secretsKey;
    if (key === null) throw new Error("no key");

    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/secrets/R2_ACCESS_KEY_ID", {
      value: "old-key",
    });
    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/secrets/LEGACY_ONLY", {
      value: "still-legacy",
    });
    await call("PUT", "/v1/orgs/git.infrawrench.com-acme/vars/SOCIAL_POST", { value: "1" });

    // GET under ombud.io-acme lists legacy values without exposing secret values.
    const listedSecrets = await (await call("GET", "/v1/orgs/ombud.io-acme/secrets")).text();
    expect(listedSecrets).not.toContain("old-key");
    expect(JSON.parse(listedSecrets)).toMatchObject({
      owner: "ombud.io-acme",
      secrets: [{ name: "LEGACY_ONLY" }, { name: "R2_ACCESS_KEY_ID" }],
    });
    const listedVars = (await (await call("GET", "/v1/orgs/ombud.io-acme/vars")).json()) as {
      vars: Array<{ name: string; value: string }>;
    };
    expect(listedVars.vars).toMatchObject([{ name: "SOCIAL_POST", value: "1" }]);

    // PUT under ombud.io-acme seals under the canonical owner and removes the legacy row.
    expect(
      (
        await call("PUT", "/v1/orgs/ombud.io-acme/secrets/R2_ACCESS_KEY_ID", {
          value: "new-key",
        })
      ).status,
    ).toBe(200);
    expect(
      (await values.list("secret", "git.infrawrench.com-acme", "")).map((r) => r.name),
    ).toEqual(["LEGACY_ONLY"]);
    const canonicalRow = (await values.list("secret", "ombud.io-acme", ""))[0];
    expect(canonicalRow?.name).toBe("R2_ACCESS_KEY_ID");
    expect(
      await open(key, "ombud.io-acme", "", "R2_ACCESS_KEY_ID", canonicalRow?.value ?? ""),
    ).toBe("new-key");

    // DELETE under ombud.io-acme removes legacy-only values too.
    expect((await call("DELETE", "/v1/orgs/ombud.io-acme/secrets/LEGACY_ONLY")).status).toBe(200);
    expect((await call("DELETE", "/v1/orgs/ombud.io-acme/secrets/LEGACY_ONLY")).status).toBe(404);
    expect(await values.list("secret", "git.infrawrench.com-acme", "")).toEqual([]);
  });

  it("enforces MAX_PER_SCOPE across legacy and canonical owners while allowing updates", async () => {
    const { call, values } = await setup([new FakeRunner("http://a.test", 4, 4)]);
    for (let i = 0; i < MAX_PER_SCOPE; i++) {
      await values.put("var", "git.infrawrench.com-acme", "", `V_${i}`, String(i), 1);
    }
    // Adding a brand-new variable over the combined cap is refused.
    expect(
      (await call("PUT", "/v1/orgs/ombud.io-acme/vars/ONE_TOO_MANY", { value: "x" })).status,
    ).toBe(409);
    // Updating an existing legacy variable succeeds and migrates it to ombud.io-acme.
    expect(
      (await call("PUT", "/v1/orgs/ombud.io-acme/vars/V_0", { value: "updated" })).status,
    ).toBe(200);
    expect((await values.list("var", "git.infrawrench.com-acme", "")).length).toBe(
      MAX_PER_SCOPE - 1,
    );
    expect(await values.list("var", "ombud.io-acme", "")).toMatchObject([
      { name: "V_0", value: "updated" },
    ]);
  });

  it("maps only valid ombud.io-<namespace> owners to legacy git.infrawrench.com owners", () => {
    expect(legacyOwnersOf("ombud.io-infrawrench")).toEqual(["git.infrawrench.com-infrawrench"]);
    expect(legacyOwnersOf("ombud.io-")).toEqual([]);
    expect(legacyOwnersOf("github.com-infrawrench")).toEqual([]);
    expect(legacyOwnersOf("git.infrawrench.com-infrawrench")).toEqual([]);
    // Over-long owner whose legacy form would exceed 128 chars is ignored.
    expect(legacyOwnersOf(`ombud.io-${"a".repeat(115)}`)).toEqual([]);
  });
});

describe("runners", () => {
  it("passes over draining runners and names runs after their runner", async () => {
    const a = new FakeRunner("http://a.test", 8, 8);
    a.draining = true;
    const b = new FakeRunner("http://b.test", 8, 1);
    const { call, deps } = await setup([a, b]);
    const res = await call("POST", "/v1/runs", { repo: "r", branch: "main" });
    expect(res.status).toBe(202);
    expect(a.runs.length).toBe(0);
    expect(b.runs.length).toBe(1);
    const cap = (await (await call("GET", "/v1/capacity")).json()) as {
      slots_free: number;
      runners: Array<{ name: string; draining: boolean; version: string }>;
    };
    expect(cap.runners.map((r) => [r.name, r.draining, r.version])).toEqual([
      ["0", true, "1.0.0"],
      ["1", false, "1.0.0"],
    ]);
    // b has used its only free slot; a's eight do not count while it drains.
    expect(cap.slots_free).toBe(0);
    expect(deps.pool.find("1")?.url).toBe("http://b.test");
  });

  it("stores a validated runner list", async () => {
    const { call } = await setup([new FakeRunner("http://a.test", 4, 4)]);
    const good = { runners: [{ name: "ci-1", url: "https://ci-1.example.com/" }] };
    expect((await call("PUT", "/v1/runners", good)).status).toBe(200);
    const listed = (await (await call("GET", "/v1/runners")).json()) as { runners: unknown[] };
    expect(listed.runners).toEqual([{ name: "ci-1", url: "https://ci-1.example.com" }]);
    for (const bad of [
      { runners: [{ name: "CI_1", url: "https://x.example" }] },
      { runners: [{ name: "a", url: "ftp://x.example" }] },
      { runners: [{ name: "a", url: "https://user:pw@x.example" }] },
      { runners: [{ name: "a", url: "https://x.example/path" }] },
      {
        runners: [
          { name: "a", url: "https://x.example" },
          { name: "a", url: "https://y.example" },
        ],
      },
      { nope: [] },
    ]) {
      expect((await call("PUT", "/v1/runners", bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("reads named entries from RUNNERS", async () => {
    const { parseRunnerList } = await import("../pool");
    expect(parseRunnerList("ci-1=https://a.example/, https://b.example")).toEqual([
      { name: "ci-1", url: "https://a.example" },
      { name: "1", url: "https://b.example" },
    ]);
  });
});

describe("cloud jobs", () => {
  async function started(runner: FakeRunner) {
    const ctx = await setup([runner]);
    const run = (await (
      await ctx.call("POST", "/v1/runs", { repo: "https://github.com/acme/web", branch: "main" })
    ).json()) as { id: string };
    return { ...ctx, id: run.id, runnerId: run.id.split(".")[1] ?? "" };
  }

  it("forwards an executor's calls to the run's runner and points the claim's URLs at the proxy", async () => {
    const runner = new FakeRunner("http://a.test", 4, 4);
    const { call, id, runnerId } = await started(runner);
    const job = "build%5Bapp%2Fweb%5D";

    expect((await call("GET", `/v1/runs/${id}/jobs`)).status).toBe(200);
    expect((await call("GET", `/v1/runs/${id}/jobs/${job}`)).status).toBe(200);
    const claim = await call("POST", `/v1/runs/${id}/jobs/${job}/claim`, { executor: "aws" });
    expect(claim.status).toBe(200);
    const body = (await claim.json()) as {
      run: string;
      env: Record<string, string>;
      inputs: { url: string };
      artifacts: { url: string };
    };
    expect(body.run).toBe(id);
    expect(body.env.TOKEN).toBe("s3cret");
    expect(body.inputs.url).toBe(`/v1/runs/${id}/jobs/${job}/inputs?claim=${"c".repeat(32)}`);
    expect(body.artifacts.url).toBe(`/v1/runs/${id}/jobs/${job}/artifacts?claim=${"c".repeat(32)}`);
    const log = await call("POST", `/v1/runs/${id}/jobs/${job}/log`, {
      claim: "c".repeat(32),
      text: "hello\n",
    });
    expect(log.status).toBe(409);
    expect(((await log.json()) as { state: string }).state).toBe("cancelled");
    const finish = { claim: "c".repeat(32), status: "passed", output: "digest=x" };
    expect((await call("POST", `/v1/runs/${id}/jobs/${job}/finish`, finish)).status).toBe(200);
    expect(runner.jobCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET /v1/runs/${runnerId}/jobs`,
      `GET /v1/runs/${runnerId}/jobs/${job}`,
      `POST /v1/runs/${runnerId}/jobs/${job}/claim`,
      `POST /v1/runs/${runnerId}/jobs/${job}/log`,
      `POST /v1/runs/${runnerId}/jobs/${job}/finish`,
    ]);
    expect(JSON.parse(runner.jobCalls[4]?.body ?? "")).toEqual(finish);

    // The executor's routes need the proxy key; odd shapes go nowhere.
    expect((await call("POST", `/v1/runs/${id}/jobs/${job}/claim`, {}, "wrong")).status).toBe(401);
    expect((await call("POST", `/v1/runs/${id}/jobs/${job}/start`, {})).status).toBe(404);
    expect((await call("POST", `/v1/runs/${id}/jobs/a/b/claim`, {})).status).toBe(404);
    expect((await call("POST", `/v1/runs/9.${runnerId}/jobs/${job}/claim`, {})).status).toBe(404);
    expect(runner.jobCalls.length).toBe(5);
  });

  it("lets a cloud job's machine move its artifacts with the claim's token alone", async () => {
    const runner = new FakeRunner("http://a.test", 4, 4);
    const { deps, id, runnerId } = await started(runner);
    const token = "d".repeat(32);
    const bare = (method: string, path: string, body?: string) =>
      handle(
        new Request(`https://proxy.example${path}`, {
          method,
          ...(body === undefined ? {} : { body }),
        }),
        deps,
      );

    const inputs = await bare("GET", `/v1/runs/${id}/jobs/image/inputs?claim=${token}`);
    expect(inputs.status).toBe(200);
    expect(inputs.headers.get("Content-Type")).toBe("application/x-tar");
    expect(await inputs.text()).toBe("tar bytes");
    const upload = await bare(
      "PUT",
      `/v1/runs/${id}/jobs/image/artifacts?claim=${token}`,
      "uploaded tar",
    );
    expect(upload.status).toBe(200);
    expect(runner.jobCalls).toEqual([
      { method: "GET", path: `/v1/runs/${runnerId}/jobs/image/inputs?claim=${token}`, body: "" },
      {
        method: "PUT",
        path: `/v1/runs/${runnerId}/jobs/image/artifacts?claim=${token}`,
        body: "uploaded tar",
      },
    ]);

    // Without a well-formed token it is an ordinary route, and needs the key.
    expect((await bare("GET", `/v1/runs/${id}/jobs/image/inputs`)).status).toBe(401);
    expect((await bare("GET", `/v1/runs/${id}/jobs/image/inputs?claim=zz`)).status).toBe(401);
    expect((await bare("POST", `/v1/runs/${id}/jobs/image/claim?claim=${token}`)).status).toBe(401);
    expect((await bare("PUT", `/v1/runs/${id}/jobs/image/inputs?claim=${token}`)).status).toBe(401);
    expect(runner.jobCalls.length).toBe(2);
  });
});

describe("split runs", () => {
  const request = { repo: "https://github.com/acme/web", branch: "main" };
  const pair = () => {
    // `a` has the fewer free slots, so the run goes to `b`.
    const a = new FakeRunner("http://a.test", 8, 2);
    const b = new FakeRunner("http://b.test", 8, 6);
    a.split = true;
    b.split = true;
    return { a, b };
  };

  it("shares a run with the other runners that can help, keeping its secrets to the runner that has it", async () => {
    const { a, b } = pair();
    const { call } = await setup([a, b]);
    await call("PUT", "/v1/orgs/github.com-acme/secrets/TOKEN", { value: "not-a-real-token" });
    const lent = { "ssh-keys": { deploy: { files: [{ path: "/root/.ssh/id", content: "k" }] } } };
    const res = await call("POST", "/v1/runs", {
      ...request,
      trusted: true,
      token: "not-a-real-git-token",
      lent,
    });
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    // The caller hears of one run, on the runner that has it.
    expect(id).toBe(`1.${b.runs[0]?.id}`);
    expect(b.runs[0]?.body.split).toEqual({ runner: "1" });
    expect(b.helps).toEqual([]);
    expect(b.runs[0]?.body.secrets).toEqual({ TOKEN: "not-a-real-token" });
    expect(b.runs[0]?.body.lent).toEqual(lent);
    // The other runner gets the same request, naming that run, and with
    // nothing secret in it but the token it fetches the commit with: a
    // helper only runs jobs that are given no secret and lent nothing.
    expect(a.runs).toEqual([]);
    const { secrets: _secrets, lent: _lent, ...offered } = b.runs[0]?.body ?? {};
    expect(a.helps).toEqual([{ ...offered, split: { of: b.runs[0]?.id, runner: "0" } }]);
    expect(Object.keys(a.helps[0] ?? {}).sort()).toEqual(["branch", "repo", "split", "token"]);
    expect(JSON.stringify(a.helps)).not.toContain("not-a-real-token");
    const cap = (await (await call("GET", "/v1/capacity")).json()) as {
      runners: Array<{ name: string; split: boolean; runs_helping: number }>;
    };
    expect(cap.runners.map((r) => [r.name, r.split, r.runs_helping])).toEqual([
      ["0", true, 1],
      ["1", true, 0],
    ]);
  });

  it("sends `split` to no runner that does not say it takes it", async () => {
    // An older runner refuses a request with a field it does not know.
    for (const old of ["a", "b"] as const) {
      const { a, b } = pair();
      (old === "a" ? a : b).split = false;
      const { call } = await setup([a, b]);
      expect((await call("POST", "/v1/runs", request)).status).toBe(202);
      expect(b.runs[0]?.body).toEqual(request);
      expect(a.helps).toEqual([]);
    }
    // Nor to a runner with nobody to help it.
    const { b } = pair();
    const { call } = await setup([b]);
    expect((await call("POST", "/v1/runs", request)).status).toBe(202);
    expect(b.runs[0]?.body).toEqual(request);
  });

  it("offers no help to a draining or unreachable runner, and none for a run that is waited for", async () => {
    for (const state of ["draining", "down"] as const) {
      const { a, b } = pair();
      a[state] = true;
      const { call } = await setup([a, b]);
      expect((await call("POST", "/v1/runs", request)).status).toBe(202);
      expect(b.runs[0]?.body).toEqual(request);
      expect(a.helps).toEqual([]);
    }
    // The id of a run the caller waits for is only known once it is over.
    const { a, b } = pair();
    const { call } = await setup([a, b]);
    expect((await call("POST", "/v1/runs?wait=true", request)).status).toBe(202);
    expect(b.runs[0]?.body).toEqual(request);
    expect(a.helps).toEqual([]);
  });

  it("starts the run whatever a helper answers", async () => {
    const { a, b } = pair();
    a.refusesHelp = true;
    const { call } = await setup([a, b]);
    const res = await call("POST", "/v1/runs", request);
    expect(res.status).toBe(202);
    expect(((await res.json()) as { id: string }).id).toBe(`1.${b.runs[0]?.id}`);
    expect(a.helps).toEqual([]);
    // A helper that goes away between the capacity probe and the offer.
    const again = pair();
    const second = await setup([again.a, again.b]);
    const handle = again.a.handle.bind(again.a);
    again.a.handle = async (path, init) => {
      if (path === "/v1/runs") throw new Error("connection reset");
      return handle(path, init);
    };
    expect((await second.call("POST", "/v1/runs", request)).status).toBe(202);
    expect(again.b.runs.length).toBe(1);
  });

  it("drops a caller's own `split`, and moves on with the next runner's name when the first is full", async () => {
    const { a, b } = pair();
    const { call } = await setup([a, b]);
    // `b` is asked first and says it is full after all.
    const handle = b.handle.bind(b);
    b.handle = async (path, init) => {
      if (path === "/v1/runs" && init.method === "POST") {
        const sent = JSON.parse(String(init.body)) as { split?: { of?: string } };
        if (sent.split?.of === undefined) {
          return new Response(JSON.stringify({ error: "full" }), {
            status: 429,
            headers: { "Content-Type": "application/json" },
          });
        }
      }
      return handle(path, init);
    };
    const res = await call("POST", "/v1/runs", { ...request, split: { of: "0".repeat(32) } });
    expect(res.status).toBe(202);
    expect(a.runs[0]?.body).toEqual({ ...request, split: { runner: "0" } });
    expect(b.helps).toEqual([{ ...request, split: { of: a.runs[0]?.id, runner: "1" } }]);
  });

  it("shares a scheduled run too", async () => {
    const { a, b } = pair();
    const { call, deps } = await setup([a, b]);
    const put = await call("PUT", "/v1/schedules", {
      repo: "https://github.com/acme/web",
      branch: "main",
    });
    expect(put.status).toBe(201);
    // 03:00 UTC, when the registered pipeline is due.
    const result = await tick(deps, Date.UTC(2026, 10, 9, 3, 0) / 1000);
    expect(result.started.length).toBe(1);
    const [primary, helper] = a.runs.length === 1 ? [a, b] : [b, a];
    expect(primary.runs[0]?.body.split).toEqual({ runner: primary === a ? "0" : "1" });
    expect(helper.helps.length).toBe(1);
    expect(helper.helps[0]?.split).toEqual({
      of: primary.runs[0]?.id,
      runner: helper === a ? "0" : "1",
    });
  });
});

describe("notify", () => {
  const request = { repo: "https://github.com/acme/web", branch: "main" };
  const notify = { url: "https://app.example/api/ci-notify/runs/r1", token: "not-a-real-token" };

  it("sends `notify` to the runner that has the run when it takes the field, and never to a helper", async () => {
    const a = new FakeRunner("http://a.test", 8, 2);
    const b = new FakeRunner("http://b.test", 8, 6);
    a.split = true;
    b.split = true;
    b.notify = true;
    a.notify = true;
    const { call } = await setup([a, b]);
    expect((await call("POST", "/v1/runs", { ...request, notify })).status).toBe(202);
    expect(b.runs[0]?.body).toEqual({ ...request, split: { runner: "1" }, notify });
    expect(a.helps).toEqual([{ ...request, split: { of: b.runs[0]?.id, runner: "0" } }]);
    const cap = (await (await call("GET", "/v1/capacity")).json()) as {
      runners: Array<{ name: string; notify: boolean }>;
    };
    expect(cap.runners.map((r) => [r.name, r.notify])).toEqual([
      ["0", true],
      ["1", true],
    ]);
  });

  it("leaves `notify` out for a runner that does not take it, which is then followed by polling", async () => {
    const runner = new FakeRunner("http://a.test", 8, 8);
    const { call } = await setup([runner]);
    expect((await call("POST", "/v1/runs", { ...request, notify })).status).toBe(202);
    expect(runner.runs[0]?.body).toEqual(request);
  });

  it("sends `notify` with no prepare or concurrency read", async () => {
    const runner = new FakeRunner("http://a.test", 8, 8);
    runner.notify = true;
    const { call } = await setup([runner]);
    expect((await call("POST", "/v1/prepare", { ...request, notify })).status).toBe(202);
    expect(runner.prepares).toEqual([request]);
    expect((await call("POST", "/v1/concurrency", { ...request, notify })).status).toBe(200);
    expect(runner.resolved[0]).not.toHaveProperty("notify");
  });

  it("refuses a `notify` that is not an https URL and a token", async () => {
    const runner = new FakeRunner("http://a.test", 8, 8);
    runner.notify = true;
    const { call } = await setup([runner]);
    for (const bad of [
      "https://app.example/x",
      { url: "http://app.example/x", token: "t" },
      { url: "https://app.example/x", token: "" },
      { url: "https://app.example/x", token: "t".repeat(513) },
      { url: "https://app.example/x", token: "t", extra: 1 },
      { url: "https://app.example/x" },
    ]) {
      expect((await call("POST", "/v1/runs", { ...request, notify: bad })).status).toBe(400);
    }
    expect(runner.runs).toEqual([]);
  });
});

describe("platforms", () => {
  const request = { repo: "https://github.com/acme/web", branch: "main" };
  // `a` has the fewer free slots, so a run that needs nothing goes to `b`.
  const pair = () => ({
    a: new FakeRunner("http://a.test", 8, 2),
    b: new FakeRunner("http://b.test", 8, 6),
  });

  it("passes each runner's platforms on in /v1/capacity, `wasm` alone from an older one", async () => {
    const { a, b } = pair();
    a.platforms = ["wasm", "linux", 7, "windows", "linux"];
    const { call } = await setup([a, b]);
    const body = (await (await call("GET", "/v1/capacity")).json()) as {
      runners: Array<{ name: string; platforms: string[] }>;
    };
    expect(body.runners.map((r) => [r.name, r.platforms])).toEqual([
      ["0", ["wasm", "linux", "windows"]],
      ["1", ["wasm"]],
    ]);
  });

  it("places a run on a runner with every platform it needs over a better placed one, and sends no runner `platforms`", async () => {
    const { a, b } = pair();
    a.platforms = ["wasm", "linux"];
    a.split = true;
    b.split = true;
    const { call } = await setup([a, b]);
    const res = await call("POST", "/v1/runs", { ...request, platforms: ["linux"] });
    expect(res.status).toBe(202);
    expect(b.runs).toEqual([]);
    expect(a.runs.length).toBe(1);
    expect(a.runs[0]?.body).toEqual({ ...request, split: { runner: "0" } });
    // The other runner is still offered it as a helper, without the field.
    expect(b.helps).toEqual([{ ...request, split: { of: a.runs[0]?.id, runner: "1" } }]);
  });

  it("needs every platform named, not one of them", async () => {
    const { a, b } = pair();
    a.platforms = ["wasm", "linux"];
    b.platforms = ["wasm", "linux", "windows"];
    a.slotsFree = 8;
    const { call } = await setup([a, b]);
    expect(
      (await call("POST", "/v1/runs", { ...request, platforms: ["windows", "linux"] })).status,
    ).toBe(202);
    expect(a.runs).toEqual([]);
    expect(b.runs.map((r) => r.body)).toEqual([request]);
  });

  it("places as usual when no runner that is up and not draining has them", async () => {
    for (const absent of ["none", "draining", "down"] as const) {
      const { a, b } = pair();
      if (absent !== "none") a.platforms = ["wasm", "windows"];
      if (absent === "draining") a.draining = true;
      if (absent === "down") a.down = true;
      const { call } = await setup([a, b]);
      const res = await call("POST", "/v1/runs", { ...request, platforms: ["windows"] });
      expect(res.status).toBe(202);
      expect(a.runs).toEqual([]);
      // The runner fails the VM jobs itself; the rest of the run goes on.
      expect(b.runs.map((r) => r.body)).toEqual([request]);
    }
  });

  it("waits for a full runner that has them rather than place the run where its VM jobs would fail", async () => {
    const { a, b } = pair();
    a.platforms = ["wasm", "linux"];
    a.slotsFree = 0;
    const { call } = await setup([a, b]);
    expect((await call("POST", "/v1/runs", { ...request, platforms: ["linux"] })).status).toBe(429);
    expect(b.runs).toEqual([]);
  });

  it("places a registered schedule on a runner with the platforms its pipeline needs", async () => {
    const { a, b } = pair();
    a.platforms = ["wasm", "linux"];
    const read = b.schedules as { pipelines: Array<Record<string, unknown>> };
    read.pipelines[0] = { ...read.pipelines[0], platforms: ["linux", 4, "wasm", "linux"] };
    a.schedules = b.schedules;
    const { call, deps } = await setup([a, b]);
    expect((await call("PUT", "/v1/schedules", request)).status).toBe(201);
    const result = await tick(deps, Date.UTC(2026, 10, 9, 3, 0) / 1000);
    expect(result.started.length).toBe(1);
    expect(b.runs).toEqual([]);
    expect(a.runs.length).toBe(1);
    expect(a.runs[0]?.body).not.toHaveProperty("platforms");
  });

  it("places a prepare the same way, without the field", async () => {
    const { a, b } = pair();
    a.platforms = ["wasm", "linux"];
    const { call } = await setup([a, b]);
    const res = await call("POST", "/v1/prepare", { ...request, platforms: ["linux"] });
    expect(res.status).toBe(202);
    expect(a.prepares).toEqual([request]);
    expect(b.prepares).toEqual([]);
  });

  it("keeps the field from a runner's concurrency request too", async () => {
    const { a } = pair();
    const { call } = await setup([a]);
    await call("POST", "/v1/concurrency", { ...request, platforms: ["linux"] });
    expect(a.resolved).toEqual([request]);
  });

  it("refuses anything but a short list of short names", async () => {
    const { a } = pair();
    const { call } = await setup([a]);
    for (const platforms of [
      "linux",
      { linux: true },
      [3],
      [""],
      ["x".repeat(33)],
      Array.from({ length: 9 }, (_, i) => `p${i}`),
    ]) {
      for (const path of ["/v1/runs", "/v1/prepare"]) {
        const res = await call("POST", path, { ...request, platforms });
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toContain("`platforms`");
      }
    }
    expect(a.runs).toEqual([]);
    // An empty list, or one of a platform no runner has heard of, is fine.
    expect((await call("POST", "/v1/runs", { ...request, platforms: [] })).status).toBe(202);
    expect((await call("POST", "/v1/runs", { ...request, platforms: ["plan9"] })).status).toBe(202);
    expect(a.runs.map((r) => r.body)).toEqual([request, request]);
  });
});
