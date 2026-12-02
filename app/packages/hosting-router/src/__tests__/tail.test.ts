import { describe, expect, it } from "vitest";
import { hostingWorkerScriptTags } from "@infrawrench/client-core";
import { APP_LOG_PER_INVOCATION, AppLogBudget, messageOf, shipTrace, type TailItem } from "../tail";
import { NOW, fakeDataset } from "./fixtures";

const tags = hostingWorkerScriptTags({
  organizationId: "org1",
  projectId: "proj1",
  environmentId: "env1",
  releaseId: "r1",
  serviceName: "web",
});

function item(overrides: Partial<TailItem> = {}): TailItem {
  return {
    scriptTags: tags,
    cpuTime: 4,
    wallTime: 30,
    eventTimestamp: NOW,
    event: {
      request: {
        url: "https://app.example.com/",
        method: "GET",
        headers: {
          "x-iw-route": "api",
          traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        },
        getUnredacted() {
          return this;
        },
      },
    },
    logs: [{ timestamp: NOW, level: "log", message: ["hello", { a: 1 }] }],
    exceptions: [{ timestamp: NOW + 1, name: "TypeError", message: "x is undefined" }],
    ...overrides,
  } as TailItem;
}

describe("tail Worker", () => {
  it("writes a cpu point and the console lines, attributed by the script's tags", () => {
    const { dataset, points } = fakeDataset();
    expect(shipTrace(item(), dataset, new AppLogBudget(), NOW)).toBe(2);
    expect(points[0]).toEqual({
      indexes: ["env1"],
      blobs: ["cpu", "env1", "r1", "api", "infrawrench", "web"],
      doubles: [0, 30, 0, 4, 0],
    });
    expect(points[1]?.blobs).toEqual([
      "app-log",
      "env1",
      "r1",
      "api",
      "infrawrench",
      "web",
      "info",
      'hello {"a":1}',
      "console",
      "4bf92f3577b34da6a3ce929d0e0e4736",
    ]);
    expect(points[2]?.blobs?.slice(6, 9)).toEqual([
      "error",
      "TypeError: x is undefined",
      "exception",
    ]);
  });

  it("drops a trace with no environment tag", () => {
    const { dataset, points } = fakeDataset();
    expect(shipTrace(item({ scriptTags: [] }), dataset, new AppLogBudget(), NOW)).toBe(0);
    expect(points).toHaveLength(0);
  });

  it("caps lines per invocation and per environment per minute", () => {
    const many = Array.from({ length: 50 }, (_, i) => ({
      timestamp: NOW,
      level: "log",
      message: [`l${i}`],
    }));
    const { dataset } = fakeDataset();
    const budget = new AppLogBudget(30);
    expect(shipTrace(item({ logs: many, exceptions: [] }), dataset, budget, NOW)).toBe(
      APP_LOG_PER_INVOCATION,
    );
    expect(shipTrace(item({ logs: many, exceptions: [] }), dataset, budget, NOW)).toBe(10);
    expect(shipTrace(item({ logs: many, exceptions: [] }), dataset, budget, NOW + 60_000)).toBe(
      APP_LOG_PER_INVOCATION,
    );
  });

  it("joins a console call's arguments", () => {
    expect(messageOf(["a", 1, null, { b: [2] }])).toBe('a 1 null {"b":[2]}');
  });
});
