import { describe, expect, it } from "vitest";
import { minuteToReport } from "../cron";
import {
  APP_LOG_PER_MINUTE,
  REQUEST_LOG_PER_MINUTE,
  RequestLogSampler,
  reportMinute,
  shapeIngestBatch,
  usageQueries,
} from "../usage";
import { fakeFetch } from "./fixtures";

const MINUTE = Date.UTC(2026, 11, 2, 10, 15);
const E = "6f1c2a3b-0000-4000-8000-000000000001";
const R = "6f1c2a3b-0000-4000-8000-000000000002";

describe("usage queries", () => {
  it("reads one minute, weighted by the sample interval", () => {
    const q = usageQueries(MINUTE);
    expect(q.requests).toContain("timestamp >= toDateTime('2026-12-02 10:15:00')");
    expect(q.requests).toContain("timestamp < toDateTime('2026-12-02 10:16:00')");
    expect(q.requests).toContain("SUM(_sample_interval) AS requests");
    expect(q.requests).toContain("quantileExactWeighted(0.95)(double2, _sample_interval)");
    expect(q.cpu).toContain("blob1 = 'cpu'");
    expect(q.egress).toContain("blob1 = 'egress'");
    // What Workers fetch, refused requests left out.
    expect(q.outbound).toContain("blob1 = 'outbound' AND double5 = 0");
    expect(q.outbound).toContain("SUM(_sample_interval * double3) AS outboundBytes");
    expect(() => usageQueries(MINUTE, "x; DROP")).toThrow();
  });

  it("reports the minute two minutes back", () => {
    expect(minuteToReport(MINUTE + 2 * 60_000 + 1_234)).toBe(MINUTE);
  });
});

describe("shaping the ingest batch", () => {
  it("merges requests, streamed egress and CPU per environment, release, route and placement", () => {
    const key = { environmentId: E, releaseId: R, routeId: "api", placementKey: "infrawrench" };
    const batch = shapeIngestBatch(MINUTE, {
      requests: [
        {
          ...key,
          requests: "12",
          errors: 1,
          durationMsTotal: 240,
          p50Ms: 15,
          p95Ms: 60,
          egressBytes: "1000",
        },
      ],
      egress: [{ ...key, egressBytes: 500 }],
      outbound: [
        {
          environmentId: E,
          releaseId: R,
          routeId: "",
          placementKey: "infrawrench",
          outboundBytes: "700",
        },
      ],
      cpu: [
        { ...key, cpuMs: 33.5 },
        { environmentId: E, releaseId: R, routeId: "", placementKey: "infrawrench", cpuMs: 2 },
      ],
      requestLogs: [],
      appLogs: [],
    });
    expect(batch.usage).toEqual([
      {
        environmentId: E,
        releaseId: R,
        routeId: "api",
        placementKey: "infrawrench",
        minute: "2026-12-02T10:15:00.000Z",
        requests: 12,
        errors: 1,
        durationMsTotal: 240,
        p50Ms: 15,
        p95Ms: 60,
        cpuMs: 33.5,
        egressBytes: 1500,
        outboundBytes: 0,
      },
      {
        environmentId: E,
        releaseId: R,
        routeId: null,
        placementKey: "infrawrench",
        minute: "2026-12-02T10:15:00.000Z",
        requests: 0,
        errors: 0,
        durationMsTotal: 0,
        p50Ms: null,
        p95Ms: null,
        cpuMs: 2,
        egressBytes: 0,
        outboundBytes: 700,
      },
    ]);
  });

  it("keeps every 5xx line but only a few others per environment", () => {
    const line = (status: number) => ({
      timestamp: "2026-12-02 10:15:03",
      environmentId: E,
      releaseId: R,
      placementKey: "infrawrench",
      serviceName: "web",
      method: "GET",
      path: "/",
      traceId: "abc",
      status,
      durationMs: 12,
    });
    const rows = [
      ...Array.from({ length: REQUEST_LOG_PER_MINUTE + 5 }, () => line(200)),
      ...Array.from({ length: 7 }, () => line(502)),
    ];
    const batch = shapeIngestBatch(MINUTE, {
      requests: [],
      cpu: [],
      requestLogs: rows,
      appLogs: [],
    });
    const statuses = batch.logs.map((l) => l.line.request?.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(REQUEST_LOG_PER_MINUTE);
    expect(statuses.filter((s) => s === 502)).toHaveLength(7);
    const first = batch.logs.find((l) => l.line.request?.status === 502)?.line;
    expect(first).toMatchObject({
      at: "2026-12-02T10:15:03.000Z",
      level: "error",
      source: "request",
      message: "GET / 502 12ms",
    });
  });

  it("caps app log lines per environment and keeps their level", () => {
    const rows = Array.from({ length: APP_LOG_PER_MINUTE + 10 }, (_, i) => ({
      timestamp: "2026-12-02 10:15:04",
      environmentId: E,
      releaseId: R,
      placementKey: "infrawrench",
      serviceName: "web",
      level: i === 0 ? "warn" : "shout",
      message: `line ${i}`,
      at: MINUTE + 4_000,
    }));
    const batch = shapeIngestBatch(MINUTE, {
      requests: [],
      cpu: [],
      requestLogs: [],
      appLogs: rows,
    });
    expect(batch.logs).toHaveLength(APP_LOG_PER_MINUTE);
    expect(batch.logs[0]?.line).toMatchObject({ level: "warn", source: "app", message: "line 0" });
    expect(batch.logs[1]?.line.level).toBe("info");
  });

  it("drops rows without an environment", () => {
    const batch = shapeIngestBatch(MINUTE, {
      requests: [{ environmentId: "", requests: 1 }],
      cpu: [],
      requestLogs: [],
      appLogs: [],
    });
    expect(batch.usage).toEqual([]);
  });
});

describe("reporting a minute", () => {
  it("posts the batch to the control plane with the ingest bearer", async () => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status: 204 }));
    const result = await reportMinute({
      minuteStart: MINUTE,
      query: async (sql) =>
        sql.includes("blob1 = 'request'") && !sql.includes("blob7")
          ? [
              {
                environmentId: E,
                releaseId: R,
                routeId: "api",
                placementKey: "infrawrench",
                requests: 3,
              },
            ]
          : [],
      fetcher: fetch,
      ingestUrl: "https://platform.example/",
      ingestToken: "ingest-token-for-tests",
    });
    expect(result).toEqual({ usage: 1, logs: 0 });
    expect(calls[0]?.url).toBe("https://platform.example/api/hosting-ingest");
    expect(calls[0]?.request.headers.get("authorization")).toBe("Bearer ingest-token-for-tests");
    const body = (await calls[0]?.request.json()) as { usage: { requests: number }[] };
    expect(body.usage[0]?.requests).toBe(3);
  });

  it("posts nothing for a quiet minute", async () => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status: 204 }));
    await reportMinute({
      minuteStart: MINUTE,
      query: async () => [],
      fetcher: fetch,
      ingestUrl: "https://p.example",
      ingestToken: "t",
    });
    expect(calls).toHaveLength(0);
  });
});

describe("request log sampling in an isolate", () => {
  it("takes every 5xx and a few others per environment per minute", () => {
    const sampler = new RequestLogSampler(2);
    expect([200, 200, 200].map((s) => sampler.take("e", s, MINUTE))).toEqual([true, true, false]);
    expect(sampler.take("e", 500, MINUTE)).toBe(true);
    expect(sampler.take("other", 200, MINUTE)).toBe(true);
    expect(sampler.take("e", 200, MINUTE + 60_000)).toBe(true);
  });
});
