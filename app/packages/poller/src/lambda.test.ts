import { afterEach, describe, expect, it, vi } from "vitest";

const { tick, own, drain, prepare } = vi.hoisted(() => ({
  tick: vi.fn(async () => {}),
  own: vi.fn(async () => {}),
  drain: vi.fn(async () => {}),
  prepare: vi.fn(async () => {}),
}));

vi.mock("@infrawrench/server-core/runtime/lambda", () => ({
  prepareLambdaProcess: prepare,
  lambdaInvocation: () => ({ run: (run: () => unknown) => run(), drain }),
}));
vi.mock("@infrawrench/server-core/plugin-loader", () => ({ loadPlugins: async () => [] }));
vi.mock("@infrawrench/server-core/runtime/account-runtime", () => ({
  parsePollScope: () => "all",
}));
vi.mock("./passes", () => ({
  passesFor: () => [
    { kind: "periodic", name: "workflows", run: tick },
    { kind: "periodic", name: "ci", ownLoopMs: 1_000, run: own },
  ],
}));

const context = { getRemainingTimeInMillis: () => 1_000 };

describe("scheduled Lambda", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("ignores queued invocations after cutover", async () => {
    vi.stubEnv("INFRAWRENCH_POLLER", "off");
    const { handler } = await import("./lambda");
    expect(await handler({}, context)).toEqual({ ticks: 0 });
    expect(tick).not.toHaveBeenCalled();
    expect(own).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
  });

  it("times shared and independent passes and the final drain once per invocation", async () => {
    vi.stubEnv("INFRAWRENCH_POLLER", undefined);
    prepare.mockImplementationOnce(async () => {
      vi.stubEnv("INFRAWRENCH_POLLER", "off");
    });
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { handler } = await import("./lambda");
    vi.useFakeTimers();
    tick.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 12_000)));
    const pending = handler({}, context);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).toHaveBeenCalledWith("[poller] still running", {
      pass: "workflows",
      elapsedMs: 10_000,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await pending).toEqual({ ticks: 1 });
    expect(drain).toHaveBeenCalledTimes(1);
    const summary = () => JSON.parse(output.mock.calls.at(-1)![1] as string);
    expect(summary()).toMatchObject({
      workflows: { runs: 1, totalMs: 12_000 },
      ci: { runs: 1 },
      drain: { runs: 1 },
    });
    await handler({}, context);
    expect(summary().workflows).toEqual({ runs: 1, totalMs: 0, maxMs: 0, threw: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
