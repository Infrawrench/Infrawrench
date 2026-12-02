/**
 * A push mirror's plan over a commit graph in memory, for what a run
 * without force does: create and fast-forward, and overwrite or delete only
 * the refs it is told it may (`overwrite`, `remove`, which a linked GitHub
 * repository's run names).
 */
import type { ObjectId } from "@infrawrench/git-core";
import { describe, expect, it } from "vitest";
import { DEFAULT_MIRROR_PLAN, type MirrorPlan, type MirrorPlanOptions, planMirror } from "../plan";
import { MemoryGraph, remoteOf } from "./memory-graph";

const MAIN = "refs/heads/main";
const TOPIC = "refs/heads/topic";
const V1 = "refs/tags/v1";

const plan = (
  graph: MemoryGraph,
  ours: Record<string, ObjectId>,
  theirs: Record<string, ObjectId>,
  options: Partial<MirrorPlanOptions> = {},
): Promise<MirrorPlan> =>
  planMirror(
    { ...graph.input(ours), head: MAIN },
    { remote: remoteOf(theirs), exclude: [], force: false, ...DEFAULT_MIRROR_PLAN, ...options },
  );

/** Every update the plan pushes, as name to value. */
const pushed = (result: MirrorPlan): Record<string, ObjectId> =>
  Object.fromEntries(
    result.stages.flatMap((stage) => stage.updates.map((update) => [update.name, update.oid])),
  );
const skippedRefs = (result: MirrorPlan): string[] => result.skipped.map((entry) => entry.ref);

describe("planMirror without force", () => {
  it("creates and fast-forwards, and leaves the rest alone with a reason", async () => {
    const g = new MemoryGraph();
    const [a, b] = g.line(null, 2);
    const elsewhere = g.commit(a!);
    const result = await plan(
      g,
      { [MAIN]: b!, "refs/heads/new": a!, [TOPIC]: elsewhere, [V1]: b! },
      { [MAIN]: a!, [TOPIC]: b!, [V1]: a!, "refs/heads/only-there": a! },
    );
    expect(pushed(result)).toEqual({ [MAIN]: b, "refs/heads/new": a });
    expect(result.deletes).toEqual([]);
    expect(result.skipped).toEqual([
      { ref: "refs/heads/only-there", reason: expect.stringMatching(/does not delete/) },
      { ref: TOPIC, reason: expect.stringMatching(/does not overwrite/) },
      { ref: V1, reason: expect.stringMatching(/tag differs/) },
    ]);
  });

  it("overwrites exactly the branches and tags named in overwrite", async () => {
    const g = new MemoryGraph();
    const [a, b] = g.line(null, 2);
    const elsewhere = g.commit(a!);
    const ours = { [MAIN]: elsewhere, [TOPIC]: elsewhere, [V1]: b! };
    const theirs = { [MAIN]: b!, [TOPIC]: b!, [V1]: a! };
    const result = await plan(g, ours, theirs, { overwrite: { [MAIN]: b!, [V1]: a! } });
    expect(pushed(result)).toEqual({ [MAIN]: elsewhere, [V1]: b });
    expect(skippedRefs(result)).toEqual([TOPIC]);
    expect(result.deletes).toEqual([]);
  });

  it("overwrites a branch whose value on the target is not stored here", async () => {
    const g = new MemoryGraph();
    const [a] = g.line(null, 1);
    const theirs = { [MAIN]: "e".repeat(40) };
    expect(skippedRefs(await plan(g, { [MAIN]: a! }, theirs))).toEqual([MAIN]);
    expect(pushed(await plan(g, { [MAIN]: a! }, theirs, { overwrite: theirs }))).toEqual({
      [MAIN]: a,
    });
  });

  it("deletes exactly the refs named in remove", async () => {
    const g = new MemoryGraph();
    const [a] = g.line(null, 1);
    const result = await plan(
      g,
      { [MAIN]: a! },
      { [MAIN]: a!, [TOPIC]: a!, [V1]: a!, "refs/heads/kept": a! },
      { remove: { [V1]: a!, [TOPIC]: a!, "refs/heads/not-there": a!, [MAIN]: a! } },
    );
    expect(result.deletes).toEqual([TOPIC, V1]);
    expect(skippedRefs(result)).toEqual(["refs/heads/kept"]);
    expect(result.stages).toEqual([]);
  });

  it("leaves alone a ref the target moved since the run looked, rather than overwrite or delete it", async () => {
    const g = new MemoryGraph();
    const [a, b, c] = g.line(null, 3);
    const elsewhere = g.commit(a!);
    // The plan saw MAIN at a and TOPIC at a; the target has moved both to c since.
    const result = await plan(
      g,
      { [MAIN]: elsewhere },
      { [MAIN]: c!, [TOPIC]: c! },
      { overwrite: { [MAIN]: a! }, remove: { [TOPIC]: a! } },
    );
    expect(result.deletes).toEqual([]);
    expect(result.stages).toEqual([]);
    expect(result.skipped).toEqual([
      { ref: TOPIC, reason: expect.stringMatching(/moved on the target/) },
      { ref: MAIN, reason: expect.stringMatching(/moved on the target/) },
    ]);
    expect(b).toBeDefined();
  });

  it("never overwrites or deletes an excluded ref, whatever the lists say", async () => {
    const g = new MemoryGraph();
    const [a, b] = g.line(null, 2);
    const elsewhere = g.commit(a!);
    const result = await plan(
      g,
      { "refs/heads/bot/x": elsewhere },
      { "refs/heads/bot/x": b!, "refs/heads/bot/y": a! },
      {
        exclude: ["bot/*"],
        overwrite: { "refs/heads/bot/x": b! },
        remove: { "refs/heads/bot/y": a! },
      },
    );
    expect(result).toMatchObject({ deletes: [], stages: [], skipped: [] });
  });

  it("with force, overwrites and deletes everything that differs, lists or not", async () => {
    const g = new MemoryGraph();
    const [a, b] = g.line(null, 2);
    const elsewhere = g.commit(a!);
    const result = await plan(
      g,
      { [MAIN]: elsewhere, [V1]: b! },
      { [MAIN]: b!, [V1]: a!, [TOPIC]: a! },
      { force: true, overwrite: {}, remove: {} },
    );
    expect(pushed(result)).toEqual({ [MAIN]: elsewhere, [V1]: b });
    expect(result.deletes).toEqual([TOPIC]);
    expect(result.skipped).toEqual([]);
  });
});
