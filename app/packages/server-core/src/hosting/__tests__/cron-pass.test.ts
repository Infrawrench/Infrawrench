/**
 * The `hosting-cron` pass with the database and the fleet faked: which rows
 * are cron jobs, which minute fires, that a minute's run id is the same on
 * every tick and every gateway, and that the fleet client speaks the run
 * routes. Nothing here reaches a network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const selectAnswers: unknown[][] = [];
vi.mock("../../db/client.js", () => {
  const chain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ["from", "where", "innerJoin"]) c[m] = () => c;
    c["then"] = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject);
    return c;
  };
  return { db: { select: () => chain(selectAnswers.shift() ?? []) } };
});

const { cronJobsOf, fireDueCronJobs, hostingCronJobs, runCronPass } = await import("../cron.js");
const { fleet: fleetClient } = await import("../fleet.js");
type Job = Awaited<ReturnType<typeof hostingCronJobs>>[number];

const planInput = (
  services: { id: string; name: string; shape: string; schedule: string | null }[],
) => ({
  services: [],
  variables: [],
  engine: { version: 1, desired: { services } },
});

const row = (over: Partial<Parameters<typeof cronJobsOf>[0][number]> = {}) => ({
  environmentId: "env-prod",
  releaseId: "rel-7",
  serviceId: "svc-nightly",
  handle: { service: "iw-shop-production-nightly", release: "rel-7", site: "lhr-1" },
  liveAt: new Date("2026-12-01T00:00:00Z"),
  planInput: planInput([
    { id: "svc-web", name: "web", shape: "request", schedule: null },
    { id: "svc-nightly", name: "nightly", shape: "cron", schedule: "0 3 * * *" },
  ]),
  ...over,
});

function fakeFleet() {
  const calls: { service: string; release: string; runId: string; timeoutSeconds: number }[] = [];
  const ran = new Set<string>();
  return {
    calls,
    startRun: vi.fn(
      async (
        service: string,
        release: string,
        run: { runId: string; command: string | null; timeoutSeconds: number },
      ) => {
        calls.push({ service, release, runId: run.runId, timeoutSeconds: run.timeoutSeconds });
        const fresh = !ran.has(run.runId);
        ran.add(run.runId);
        return {
          runId: run.runId,
          state: fresh ? "running" : "succeeded",
          exitCode: null,
          message: null,
          startedAt: null,
          finishedAt: null,
        };
      },
    ),
  };
}

describe("cron jobs from live releases", () => {
  it("reads the release's own services and the fleet's names", () => {
    const jobs = cronJobsOf([
      row(),
      // A service the release deployed as something else is not a job.
      row({ serviceId: "svc-web" }),
      // A handle without the fleet's names cannot be run.
      row({ serviceId: "svc-nightly", environmentId: "env-other", handle: {} }),
      // A release without an engine record has no services.
      row({ environmentId: "env-3", planInput: null }),
    ]);
    expect(jobs).toEqual([
      {
        environmentId: "env-prod",
        releaseId: "rel-7",
        serviceId: "svc-nightly",
        serviceName: "nightly",
        schedule: "0 3 * * *",
        liveAt: new Date("2026-12-01T00:00:00Z"),
        fleetService: "iw-shop-production-nightly",
        fleetRelease: "rel-7",
      },
    ]);
    // Two deployment rows for one service are one job.
    expect(cronJobsOf([row(), row()])).toHaveLength(1);
  });

  it("loads them from the database", async () => {
    selectAnswers.push([row()]);
    const jobs = await hostingCronJobs();
    expect(jobs.map((j) => j.serviceName)).toEqual(["nightly"]);
  });
});

describe("firing due runs", () => {
  const job: Job = cronJobsOf([row()])[0]!;

  it("starts the due minute once, with the same id on every tick and gateway", async () => {
    const fleet = fakeFleet();
    const now = new Date("2026-12-02T03:00:20Z");
    const first = await fireDueCronJobs({ jobs: [job], now, fleet, answered: new Map() });
    expect(first.started).toHaveLength(1);
    expect(fleet.calls[0]).toMatchObject({
      service: "iw-shop-production-nightly",
      release: "rel-7",
      timeoutSeconds: 3600,
    });
    const runId = fleet.calls[0]!.runId;
    expect(runId).toMatch(/^cron-202612020300-/);

    // A later tick of this process in the same window does not ask again.
    const answered = new Map<string, string>([["env-prod\nsvc-nightly", runId]]);
    await fireDueCronJobs({
      jobs: [job],
      now: new Date("2026-12-02T03:01:30Z"),
      fleet,
      answered,
    });
    expect(fleet.calls).toHaveLength(1);

    // Another gateway asks with the same id; the fleet answers the run it has.
    const other = await fireDueCronJobs({
      jobs: [job],
      now: new Date("2026-12-02T03:00:50Z"),
      fleet,
      answered: new Map(),
    });
    expect(fleet.calls.map((c) => c.runId)).toEqual([runId, runId]);
    expect(other.started[0]!.run.state).toBe("succeeded");
  });

  it("does nothing between due minutes, past the window, or before the release was live", async () => {
    const fleet = fakeFleet();
    for (const now of ["2026-12-02T02:59:59Z", "2026-12-02T03:02:01Z", "2026-12-02T12:00:00Z"]) {
      await fireDueCronJobs({ jobs: [job], now: new Date(now), fleet, answered: new Map() });
    }
    // The release went live after 03:00 began: that minute was the last release's.
    await fireDueCronJobs({
      jobs: [{ ...job, liveAt: new Date("2026-12-02T03:00:10Z") }],
      now: new Date("2026-12-02T03:00:30Z"),
      fleet,
      answered: new Map(),
    });
    expect(fleet.startRun).not.toHaveBeenCalled();
  });

  it("reports a fleet failure for one job and still fires the others", async () => {
    const fleet = fakeFleet();
    const failing = { ...job, serviceId: "svc-broken", fleetService: "broken" };
    fleet.startRun.mockImplementationOnce(async () => {
      throw new Error("The VM fleet answered 503");
    });
    const result = await fireDueCronJobs({
      jobs: [failing, job],
      now: new Date("2026-12-02T03:00:05Z"),
      fleet,
      answered: new Map(),
    });
    expect(result.failed.map((f) => f.error)).toEqual(["The VM fleet answered 503"]);
    expect(result.started.map((s) => s.job.serviceId)).toEqual(["svc-nightly"]);
  });
});

describe("the pass", () => {
  beforeEach(() => {
    vi.stubEnv("HOSTING_FLEET_URL", "https://fleet.example.net");
    vi.stubEnv("HOSTING_FLEET_TOKEN", "fleet-token");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("does nothing without a fleet", async () => {
    vi.stubEnv("HOSTING_FLEET_URL", "");
    const fleet = { ...fakeFleet() } as unknown as Parameters<typeof runCronPass>[1];
    selectAnswers.length = 0;
    selectAnswers.push([row()]);
    await runCronPass(new Date("2026-12-02T03:00:05Z"), fleet);
    expect(selectAnswers).toHaveLength(1);
    selectAnswers.length = 0;
  });

  it("posts the run to the fleet's run route", async () => {
    const requests: { url: string; method: string; body: unknown; auth: string | null }[] = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : null,
        auth: new Headers(init?.headers).get("authorization"),
      });
      return new Response(
        JSON.stringify({
          runId: "cron-202612020300-abc",
          state: "running",
          exitCode: null,
          message: null,
          startedAt: "2026-12-02T03:00:05.000Z",
          finishedAt: null,
        }),
        { status: 202 },
      );
    }) as typeof fetch;
    selectAnswers.push([
      row({
        releaseId: "rel-8",
        handle: { service: "iw-shop-production-nightly", release: "rel-8" },
      }),
    ]);
    await runCronPass(new Date("2026-12-02T03:00:05Z"), fleetClient(fetcher));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: "https://fleet.example.net/v1/services/iw-shop-production-nightly/releases/rel-8/runs",
      method: "POST",
      auth: "Bearer fleet-token",
      body: { command: null, timeoutSeconds: 3600 },
    });
    expect((requests[0]!.body as { runId: string }).runId).toMatch(/^cron-202612020300-/);

    // A run's status, and an unknown one.
    const status = await fleetClient(fetcher).run("iw-shop-production-nightly", "rel-8", "x");
    expect(status?.state).toBe("running");
    const missing = await fleetClient(
      (async () => new Response('{"error":"no such run"}', { status: 404 })) as typeof fetch,
    ).run("iw-shop-production-nightly", "rel-8", "x");
    expect(missing).toBeNull();
  });
});
