import { describe, expect, it } from "vitest";
import {
  createCloudFetch,
  createHostingProject,
  deleteHostingProject,
  deployHostingEnvironment,
  describeHostingPlacement,
  describeHostingScaling,
  defaultHostingScaling,
  fetchHostingLocations,
  fetchHostingLogs,
  fetchHostingPlacements,
  formatHostingBytes,
  formatHostingCount,
  formatHostingDuration,
  formatHostingRelativeTime,
  formatHostingReleaseNumber,
  formatHostingUsd,
  hostingDeployStepLabel,
  hostingPlacementLabel,
  hostingReleaseDurationMs,
  hostingReleaseStatusLabel,
  hostingShapeLabel,
  listHostingReleases,
  replaceHostingRoutes,
  rollbackHostingRelease,
  staticAccessToken,
} from "../index";

interface Call {
  url: string;
  method: string;
  body: unknown;
  auth: string | null;
}

function stub(respond: (call: Call) => { status?: number; body?: unknown }) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      auth: headers.get("authorization"),
    };
    calls.push(call);
    const { status = 200, body } = respond(call);
    return new Response(status === 204 ? null : JSON.stringify(body ?? {}), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const api = createCloudFetch({
    tokens: staticAccessToken("iwk_test"),
    baseUrl: "https://cloud.test",
    fetch: fetchImpl,
  });
  return { api, calls };
}

describe("hosting api", () => {
  it("reads org-wide lists with the bearer and query", async () => {
    const { api, calls } = stub(() => ({ body: { placements: [{ key: "infrawrench" }] } }));
    const placements = await fetchHostingPlacements(api, "org 1", "london");
    expect(placements).toEqual([{ key: "infrawrench" }]);
    expect(calls[0]).toMatchObject({
      url: "https://cloud.test/api/org/org%201/hosting/placements?location=london",
      method: "GET",
      auth: "Bearer iwk_test",
    });
  });

  it("falls back to empty lists", async () => {
    const { api } = stub(() => ({ body: {} }));
    expect(await fetchHostingLocations(api, "o")).toEqual({});
    const { api: none } = stub(() => ({ status: 204 }));
    expect(await fetchHostingLocations(none, "o")).toEqual({
      metros: [],
      areas: [],
      jurisdictions: [],
    });
    expect(await fetchHostingLogs(none, "o", "p", "e", { after: "c1" })).toEqual({
      lines: [],
      cursor: "c1",
    });
  });

  it("sends bodies to the contract's paths", async () => {
    const { api, calls } = stub((call) => ({
      status: call.method === "DELETE" ? 204 : 200,
      body: call.url.endsWith("/routes") ? { routes: [] } : { id: "x" },
    }));
    await createHostingProject(api, "o", {
      name: "Shop",
      location: { kind: "metro", metro: "london", jurisdiction: null },
    });
    await replaceHostingRoutes(api, "o", "p", "e", [
      {
        path: "/*",
        targets: [{ serviceId: "s", placement: { kind: "infrawrench" }, weight: 100 }],
      },
    ]);
    await deployHostingEnvironment(api, "o", "p", "e", { planOnly: true });
    await rollbackHostingRelease(api, "o", "p", "r");
    await listHostingReleases(api, "o", "p", "e", 5);
    await deleteHostingProject(api, "o", "p");
    expect(
      calls.map((c) => `${c.method} ${c.url.replace("https://cloud.test/api/org/o", "")}`),
    ).toEqual([
      "POST /hosting/projects",
      "PUT /hosting/projects/p/environments/e/routes",
      "POST /hosting/projects/p/environments/e/deploy",
      "POST /hosting/projects/p/releases/r/rollback",
      "GET /hosting/projects/p/environments/e/releases?limit=5",
      "DELETE /hosting/projects/p",
    ]);
    expect(calls[0]?.body).toEqual({
      name: "Shop",
      location: { kind: "metro", metro: "london", jurisdiction: null },
    });
    expect(calls[2]?.body).toEqual({ planOnly: true });
  });

  it("throws on a JSON endpoint answered with no body", async () => {
    const { api } = stub(() => ({ status: 204 }));
    await expect(deployHostingEnvironment(api, "o", "p", "e")).rejects.toThrow(/no body/);
  });
});

describe("hosting display", () => {
  it("labels", () => {
    expect(formatHostingReleaseNumber(14)).toBe("#14");
    expect(hostingReleaseStatusLabel("live")).toBe("Live");
    expect(hostingDeployStepLabel("flip")).toBe("Switch traffic");
    expect(hostingShapeLabel("always-on")).toBe("Always on");
    expect(describeHostingScaling(defaultHostingScaling("request"))).toBe(
      "Fluid, 0-10 instances, 50 concurrent, 512 MiB, 0.5 vCPU",
    );
    expect(describeHostingScaling({ ...defaultHostingScaling("worker"), memoryMb: 2048 })).toBe(
      "Persistent, 1 instance, 50 concurrent, 2 GiB, 0.5 vCPU",
    );
  });

  it("describes placements", () => {
    expect(hostingPlacementLabel({ kind: "infrawrench" })).toBe("Infrawrench");
    expect(
      hostingPlacementLabel(
        { kind: "account", accountId: "a", pluginId: "aws", target: "lambda", region: "eu-west-2" },
        { a: "prod" },
      ),
    ).toBe("prod (lambda), eu-west-2");
    expect(
      describeHostingPlacement(
        {
          placementKey: "k",
          region: "eu-west-2",
          regionLabel: "London",
          distanceKm: 1234,
          reason: "override",
          refused: null,
        },
        "london",
      ),
    ).toBe("London (eu-west-2), 1,234 km from London, chosen by hand");
    expect(
      describeHostingPlacement({
        placementKey: "k",
        region: null,
        regionLabel: null,
        distanceKm: null,
        reason: "none",
        refused: "No region inside the UK.",
      }),
    ).toBe("Refused: No region inside the UK.");
  });

  it("formats durations, times, sizes and money", () => {
    expect(formatHostingDuration(450)).toBe("450 ms");
    expect(formatHostingDuration(12_000)).toBe("12 s");
    expect(formatHostingDuration(184_000)).toBe("3 min 4 s");
    expect(formatHostingDuration(7_500_000)).toBe("2 h 5 min");
    expect(formatHostingDuration(273_600_000)).toBe("3 d 4 h");
    const now = Date.parse("2026-12-01T12:00:00Z");
    expect(formatHostingRelativeTime("2026-12-01T11:59:50Z", now)).toBe("just now");
    expect(formatHostingRelativeTime("2026-12-01T11:55:00Z", now)).toBe("5 min ago");
    expect(formatHostingRelativeTime("2026-12-01T15:00:00Z", now)).toBe("in 3 h");
    expect(formatHostingRelativeTime("2026-11-29T12:00:00Z", now)).toBe("2 d ago");
    expect(formatHostingRelativeTime("nope", now)).toBe("unknown");
    expect(formatHostingBytes(512)).toBe("512 B");
    expect(formatHostingBytes(1_234_567_890)).toBe("1.2 GB");
    expect(formatHostingCount(12_500)).toBe("12.5K");
    expect(formatHostingUsd(1.234)).toBe("$1.23");
    expect(formatHostingUsd(0.0042)).toBe("$0.0042");
    expect(
      hostingReleaseDurationMs([
        {
          step: "build",
          status: "done",
          startedAt: "2026-12-01T00:00:00Z",
          finishedAt: "2026-12-01T00:01:00Z",
          message: null,
        },
        {
          step: "flip",
          status: "done",
          startedAt: "2026-12-01T00:02:00Z",
          finishedAt: "2026-12-01T00:02:30Z",
          message: null,
        },
      ]),
    ).toBe(150_000);
    expect(hostingReleaseDurationMs([])).toBeNull();
  });
});
