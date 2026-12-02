/**
 * The release state machine with an in-memory store and fake step handlers:
 * steps run in order, a retried step finds what its first run did, a
 * failure leaves the release inspectable, a lost claim writes nothing.
 */
import { describe, expect, it } from "vitest";
import { initialHostingSteps, type HostingDeployStep } from "@infrawrench/client-core";
import { HostingUpstreamError } from "../http.js";
import {
  advanceRelease,
  backoffMs,
  MAX_ATTEMPTS,
  type ReleasePatch,
  type ReleaseStore,
  type StepHandlers,
  type StepOutcome,
} from "../steps.js";
import type { HostingReleaseRow } from "../store-shared.js";

const T0 = new Date("2026-12-01T10:00:00.000Z");

function release(over: Partial<HostingReleaseRow> = {}): HostingReleaseRow {
  return {
    id: "r1",
    environmentId: "e1",
    projectId: "p1",
    organizationId: "o1",
    number: 1,
    status: "building",
    trigger: "manual",
    commitSha: "a".repeat(40),
    commitMessage: null,
    branch: "main",
    createdByUserId: null,
    createdBy: null,
    sourceReleaseId: null,
    planOnly: false,
    revokePins: false,
    steps: initialHostingSteps(),
    targets: [],
    plan: null,
    planInput: null,
    routeTable: null,
    variables: [],
    artifacts: [],
    buildRunId: null,
    error: null,
    liveAt: null,
    liveEndedAt: null,
    retainedUntil: null,
    nextStepAt: T0,
    claimedUntil: T0,
    attempts: 0,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
}

class MemoryStore implements ReleaseStore {
  rows = new Map<string, HostingReleaseRow>();
  claims = new Map<string, string>();
  writes: ReleasePatch[] = [];
  constructor(row: HostingReleaseRow, claim = "claim-1") {
    this.rows.set(row.id, row);
    this.claims.set(row.id, claim);
  }
  async load(id: string) {
    const row = this.rows.get(id);
    return row ? structuredClone(row) : null;
  }
  async save(id: string, claim: string, patch: ReleasePatch) {
    const row = this.rows.get(id);
    if (!row || this.claims.get(id) !== claim) return false;
    this.writes.push(patch);
    Object.assign(row, patch);
    if (patch.claimedUntil === null) this.claims.set(id, "released");
    return true;
  }
  get row() {
    return this.rows.get("r1")!;
  }
}

/** Handlers that each finish at once, recording the order they ran in. */
function handlers(over: Partial<StepHandlers> = {}, ran: HostingDeployStep[] = []): StepHandlers {
  const done = (step: HostingDeployStep) => async (): Promise<StepOutcome> => {
    ran.push(step);
    return { kind: "done" };
  };
  return {
    build: done("build"),
    plan: done("plan"),
    provision: done("provision"),
    expand: done("expand"),
    upload: done("upload"),
    flip: done("flip"),
    retain: done("retain"),
    ...over,
  };
}

const clock = () => T0;

describe("advanceRelease", () => {
  it("runs every step in order and finishes, releasing the claim", async () => {
    const store = new MemoryStore(release());
    const ran: HostingDeployStep[] = [];
    // Seven steps fit one claim; the eighth iteration finds nothing left.
    const first = await advanceRelease("r1", "claim-1", store, handlers({}, ran), clock);
    expect(ran).toEqual(["build", "plan", "provision", "expand", "upload", "flip", "retain"]);
    expect(first).toBe("yielded");
    store.claims.set("r1", "claim-2");
    expect(await advanceRelease("r1", "claim-2", store, handlers(), clock)).toBe("finished");
    expect(store.row.steps.every((s) => s.status === "done")).toBe(true);
    expect(store.row.nextStepAt).toBeNull();
    expect(store.row.claimedUntil).toBeNull();
  });

  it("shows building for build and plan and deploying from provision", async () => {
    const statuses: string[] = [];
    const store = new MemoryStore(release());
    const seen =
      (step: HostingDeployStep) =>
      async ({ release: r }: { release: HostingReleaseRow }): Promise<StepOutcome> => {
        statuses.push(`${step}:${r.status}`);
        return step === "provision" ? { kind: "wait", afterMs: 1000 } : { kind: "done" };
      };
    await advanceRelease(
      "r1",
      "claim-1",
      store,
      handlers({ build: seen("build"), plan: seen("plan"), provision: seen("provision") }),
      clock,
    );
    expect(statuses).toEqual(["build:building", "plan:building", "provision:deploying"]);
  });

  it("waits without failing and resumes the same step, which finds its own earlier work", async () => {
    const store = new MemoryStore(release());
    let started = 0;
    let polls = 0;
    const build = async (): Promise<StepOutcome> => {
      // Idempotent: the run is started once, then followed.
      if (started === 0) started++;
      polls++;
      return polls < 3 ? { kind: "wait", afterMs: 15_000, message: "Building" } : { kind: "done" };
    };
    const h = handlers({ build, plan: async () => ({ kind: "wait", afterMs: 1 }) });
    expect(await advanceRelease("r1", "claim-1", store, h, clock)).toBe("waiting");
    expect(store.row.nextStepAt?.getTime()).toBe(T0.getTime() + 15_000);
    expect(store.row.steps.find((s) => s.step === "build")?.message).toBe("Building");
    for (const claim of ["c2", "c3"]) {
      store.claims.set("r1", claim);
      await advanceRelease("r1", claim, store, h, clock);
    }
    expect(started).toBe(1);
    expect(polls).toBe(3);
    expect(store.row.steps.find((s) => s.step === "build")?.status).toBe("done");
  });

  it("retries a step that throws a retryable error with backoff, then fails it after the last attempt", async () => {
    const store = new MemoryStore(release());
    const upstreamDown = async (): Promise<StepOutcome> => {
      throw new HostingUpstreamError("router", 503, "unavailable");
    };
    const h = handlers({ build: upstreamDown });
    expect(await advanceRelease("r1", "claim-1", store, h, clock)).toBe("retrying");
    expect(store.row.attempts).toBe(1);
    expect(store.row.nextStepAt?.getTime()).toBe(T0.getTime() + backoffMs(1));
    expect(store.row.status).toBe("building");
    for (let i = 2; i <= MAX_ATTEMPTS; i++) {
      store.claims.set("r1", `c${i}`);
      await advanceRelease("r1", `c${i}`, store, h, clock);
    }
    expect(store.row.status).toBe("failed");
    expect(store.row.error).toMatch(/503|unavailable/);
    const build = store.row.steps.find((s) => s.step === "build");
    expect(build?.status).toBe("failed");
  });

  it("fails at once on an error that cannot get better, keeping what earlier steps recorded", async () => {
    const store = new MemoryStore(release({ plan: { refused: false } as never }));
    const h = handlers({
      provision: async () => {
        throw new HostingUpstreamError("cloudflare", 400, "bad request");
      },
    });
    expect(await advanceRelease("r1", "claim-1", store, h, clock)).toBe("failed");
    expect(store.row.status).toBe("failed");
    expect(store.row.plan).toEqual({ refused: false });
    expect(store.row.steps.filter((s) => s.status === "done").map((s) => s.step)).toEqual([
      "build",
      "plan",
    ]);
  });

  it("stops at planned for a plan-only release", async () => {
    const store = new MemoryStore(release({ planOnly: true }));
    const h = handlers({ plan: async () => ({ kind: "planned", message: "1 to add" }) });
    expect(await advanceRelease("r1", "claim-1", store, h, clock)).toBe("planned");
    expect(store.row.status).toBe("planned");
    expect(store.row.nextStepAt).toBeNull();
    // A planned release is not one the machine moves.
    store.claims.set("r1", "c2");
    expect(await advanceRelease("r1", "c2", store, h, clock)).toBe("settled");
  });

  it("keeps a live release live when the step after the flip fails", async () => {
    const steps = initialHostingSteps().map((s) =>
      s.step === "retain" ? s : { ...s, status: "done" as const },
    );
    const store = new MemoryStore(release({ status: "live", steps }));
    const h = handlers({ retain: async () => ({ kind: "fail", message: "prune failed" }) });
    expect(await advanceRelease("r1", "claim-1", store, h, clock)).toBe("failed");
    expect(store.row.status).toBe("live");
  });

  it("writes nothing once the claim is lost (cancelled or claimed by another worker)", async () => {
    const store = new MemoryStore(release(), "someone-else");
    expect(await advanceRelease("r1", "claim-1", store, handlers(), clock)).toBe("lost-claim");
    expect(store.writes).toEqual([]);
  });

  it("leaves a cancelled release alone", async () => {
    const store = new MemoryStore(release({ status: "cancelled" }));
    expect(await advanceRelease("r1", "claim-1", store, handlers(), clock)).toBe("settled");
    expect(store.writes).toEqual([]);
  });
});
