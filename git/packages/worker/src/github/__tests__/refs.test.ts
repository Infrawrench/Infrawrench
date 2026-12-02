/**
 * The three-way plan of a linked GitHub repository's branches and tags,
 * over a commit graph in memory: which side moved since both last agreed
 * decides which way a ref goes.
 */
import { type ObjectId, ZERO_OID } from "@infrawrench/git-core";
import { describe, expect, it } from "vitest";
import { MemoryGraph, UNKNOWN, refsOf, remoteOf } from "../../mirror/__tests__/memory-graph";
import { type TwoWayPlan, agreedRefs, planTwoWay, wantedFrom } from "../refs";

const MAIN = "refs/heads/main";
const TOPIC = "refs/heads/topic";
const V1 = "refs/tags/v1";

const EMPTY: TwoWayPlan = { pull: [], overwrite: {}, remove: {}, conflicts: [], missing: [] };

/** A plan of `ours` (here), `theirs` (GitHub) and `base` (what both last agreed on). */
const plan = (
  graph: MemoryGraph,
  ours: Record<string, ObjectId>,
  theirs: Record<string, ObjectId>,
  base: Record<string, ObjectId> = {},
  exclude: string[] = [],
): Promise<TwoWayPlan> =>
  planTwoWay(graph.input(ours), { remote: remoteOf(theirs), synced: base, exclude });

describe("planTwoWay", () => {
  it("does nothing where both sides agree", async () => {
    const g = new MemoryGraph();
    const [a, b] = g.line(null, 2);
    const refs = { [MAIN]: b!, [TOPIC]: a!, [V1]: g.tag("v1", a!) };
    expect(await plan(g, refs, refs, refs)).toEqual(EMPTY);
    // Agreeing now is enough, whatever the base said.
    expect(await plan(g, refs, refs, { [MAIN]: a! })).toEqual(EMPTY);
  });

  describe("only GitHub moved", () => {
    it("brings a creation here", async () => {
      const g = new MemoryGraph();
      const [a] = g.line(null, 1);
      expect(await plan(g, {}, { [MAIN]: a! })).toEqual({
        ...EMPTY,
        pull: [{ name: MAIN, oldOid: ZERO_OID, newOid: a }],
      });
    });

    it("brings a fast-forward here", async () => {
      const g = new MemoryGraph();
      const [a, b] = g.line(null, 2);
      expect(await plan(g, { [MAIN]: a! }, { [MAIN]: b! }, { [MAIN]: a! })).toEqual({
        ...EMPTY,
        pull: [{ name: MAIN, oldOid: a, newOid: b }],
      });
    });

    it("brings a force-move here", async () => {
      const g = new MemoryGraph();
      const [a, b] = g.line(null, 2);
      const elsewhere = g.commit(a!);
      expect(await plan(g, { [MAIN]: b! }, { [MAIN]: elsewhere }, { [MAIN]: b! })).toEqual({
        ...EMPTY,
        pull: [{ name: MAIN, oldOid: b, newOid: elsewhere }],
      });
    });

    it("brings a deletion here", async () => {
      const g = new MemoryGraph();
      const [a] = g.line(null, 1);
      expect(
        await plan(g, { [MAIN]: a!, [TOPIC]: a! }, { [MAIN]: a! }, { [MAIN]: a!, [TOPIC]: a! }),
      ).toEqual({ ...EMPTY, pull: [{ name: TOPIC, oldOid: a, newOid: ZERO_OID }] });
    });

    it("brings a moved tag here", async () => {
      const g = new MemoryGraph();
      const [a, b] = g.line(null, 2);
      const old = g.tag("v1", a!);
      const moved = g.tag("v1", b!);
      expect(await plan(g, { [V1]: old }, { [V1]: moved }, { [V1]: old })).toEqual({
        ...EMPTY,
        pull: [{ name: V1, oldOid: old, newOid: moved }],
      });
    });
  });

  describe("only this repository moved", () => {
    it("names nothing for a creation or a fast-forward, which the mirror makes on its own", async () => {
      const g = new MemoryGraph();
      const [a, b] = g.line(null, 2);
      expect(await plan(g, { [MAIN]: a!, [TOPIC]: a! }, { [MAIN]: a! }, { [MAIN]: a! })).toEqual(
        EMPTY,
      );
      expect(await plan(g, { [MAIN]: b! }, { [MAIN]: a! }, { [MAIN]: a! })).toEqual(EMPTY);
    });

    it("names a branch that moved other than forward as an overwrite", async () => {
      const g = new MemoryGraph();
      const [a, b] = g.line(null, 2);
      const elsewhere = g.commit(a!);
      expect(await plan(g, { [MAIN]: elsewhere }, { [MAIN]: b! }, { [MAIN]: b! })).toEqual({
        ...EMPTY,
        overwrite: { [MAIN]: b! },
      });
      // Back to an ancestor is not forward either.
      expect(await plan(g, { [MAIN]: a! }, { [MAIN]: b! }, { [MAIN]: b! })).toEqual({
        ...EMPTY,
        overwrite: { [MAIN]: b! },
      });
    });

    it("names a moved tag as an overwrite, even when it moved to a descendant", async () => {
      const g = new MemoryGraph();
      const [a, b] = g.line(null, 2);
      expect(await plan(g, { [V1]: b! }, { [V1]: a! }, { [V1]: a! })).toEqual({
        ...EMPTY,
        overwrite: { [V1]: a! },
      });
    });

    it("names a deletion as a removal", async () => {
      const g = new MemoryGraph();
      const [a] = g.line(null, 1);
      const tag = g.tag("v1", a!);
      expect(
        await plan(
          g,
          { [MAIN]: a! },
          { [MAIN]: a!, [TOPIC]: a!, [V1]: tag },
          { [MAIN]: a!, [TOPIC]: a!, [V1]: tag },
        ),
      ).toEqual({ ...EMPTY, remove: { [V1]: tag, [TOPIC]: a! } });
    });
  });

  describe("both moved", () => {
    it("fast-forwards this repository when GitHub's contains ours", async () => {
      const g = new MemoryGraph();
      const [a, b, c] = g.line(null, 3);
      expect(await plan(g, { [MAIN]: b! }, { [MAIN]: c! }, { [MAIN]: a! })).toEqual({
        ...EMPTY,
        pull: [{ name: MAIN, oldOid: b, newOid: c }],
      });
    });

    it("leaves GitHub's to the mirror's fast-forward when ours contains GitHub's", async () => {
      const g = new MemoryGraph();
      const [a, b, c] = g.line(null, 3);
      expect(await plan(g, { [MAIN]: c! }, { [MAIN]: b! }, { [MAIN]: a! })).toEqual(EMPTY);
    });

    it("makes a conflict of histories that diverged", async () => {
      const g = new MemoryGraph();
      const [a] = g.line(null, 1);
      const ours = g.commit(a!);
      const theirs = g.commit(a!);
      const result = await plan(g, { [MAIN]: ours }, { [MAIN]: theirs }, { [MAIN]: a! });
      expect(result).toEqual({
        ...EMPTY,
        conflicts: [{ ref: MAIN, reason: expect.stringMatching(/changed here and on GitHub/) }],
      });
    });

    it("makes a conflict of a ref deleted on one side and moved on the other", async () => {
      const g = new MemoryGraph();
      const [a, b] = g.line(null, 2);
      const deletedHere = await plan(g, {}, { [MAIN]: b! }, { [MAIN]: a! });
      const deletedThere = await plan(g, { [MAIN]: b! }, {}, { [MAIN]: a! });
      for (const result of [deletedHere, deletedThere]) {
        expect(result).toEqual({
          ...EMPTY,
          conflicts: [{ ref: MAIN, reason: expect.stringMatching(/deleted on one side/) }],
        });
      }
    });

    it("makes a conflict of a tag that points somewhere else on each side", async () => {
      const g = new MemoryGraph();
      const [a, b, c] = g.line(null, 3);
      // A tag is never fast-forwarded, even when one value contains the other.
      expect(await plan(g, { [V1]: b! }, { [V1]: c! }, { [V1]: a! })).toEqual({
        ...EMPTY,
        conflicts: [{ ref: V1, reason: expect.stringMatching(/tag points somewhere else/) }],
      });
      expect(await plan(g, { [V1]: g.tag("v1", b!) }, { [V1]: g.tag("v1", c!) })).toEqual({
        ...EMPTY,
        conflicts: [{ ref: V1, reason: expect.stringMatching(/tag points somewhere else/) }],
      });
    });
  });

  it("makes a conflict of GitHub's commit that is not here, and says it is missing", async () => {
    const g = new MemoryGraph();
    const [a] = g.line(null, 1);
    const notFetched = { ref: MAIN, reason: expect.stringMatching(/not here yet/) };
    // Only GitHub moved.
    expect(await plan(g, { [MAIN]: a! }, { [MAIN]: UNKNOWN }, { [MAIN]: a! })).toEqual({
      ...EMPTY,
      conflicts: [notFetched],
      missing: [UNKNOWN],
    });
    // Both moved (nothing agreed yet).
    expect(await plan(g, { [MAIN]: a! }, { [MAIN]: UNKNOWN })).toEqual({
      ...EMPTY,
      conflicts: [notFetched],
      missing: [UNKNOWN],
    });
    // A creation on GitHub.
    expect(await plan(g, {}, { [MAIN]: UNKNOWN, [TOPIC]: UNKNOWN })).toEqual({
      ...EMPTY,
      conflicts: [notFetched, { ...notFetched, ref: TOPIC }],
      missing: [UNKNOWN],
    });
  });

  it("leaves excluded refs and refs outside branches and tags alone on both sides", async () => {
    const g = new MemoryGraph();
    const [a, b] = g.line(null, 2);
    const elsewhere = g.commit(a!);
    const result = await plan(
      g,
      { [MAIN]: a!, "refs/heads/dependabot/npm/x": elsewhere, "refs/tags/v0.1": a! },
      {
        [MAIN]: b!,
        "refs/heads/dependabot/npm/x": b!,
        "refs/heads/plugingen/aws": b!,
        "refs/pull/1/head": b!,
        "refs/tags/v0.1": b!,
      },
      { [MAIN]: a!, "refs/heads/plugingen/aws": a! },
      ["dependabot/**", "refs/heads/plugingen/*", "v0.*"],
    );
    expect(result).toEqual({ ...EMPTY, pull: [{ name: MAIN, oldOid: a, newOid: b }] });
  });

  it("with nothing agreed yet, takes whichever side is ahead and creates what is only on one", async () => {
    const g = new MemoryGraph();
    const [a, b] = g.line(null, 2);
    const result = await plan(
      g,
      { [MAIN]: b!, "refs/heads/ours-only": a!, [TOPIC]: a! },
      { [MAIN]: a!, "refs/heads/theirs-only": b!, [TOPIC]: b! },
    );
    expect(result).toEqual({
      ...EMPTY,
      pull: [
        { name: "refs/heads/theirs-only", oldOid: ZERO_OID, newOid: b },
        { name: TOPIC, oldOid: a, newOid: b },
      ],
    });
  });
});

describe("wantedFrom", () => {
  it("wants GitHub's values that differ from ours, once each, for carried refs only", () => {
    const ours = refsOf({ [MAIN]: "1".repeat(40), [TOPIC]: "2".repeat(40) });
    const remote = remoteOf({
      [MAIN]: "1".repeat(40),
      [TOPIC]: "3".repeat(40),
      "refs/heads/new": "3".repeat(40),
      [V1]: "4".repeat(40),
      "refs/heads/dependabot/x": "5".repeat(40),
      "refs/pull/7/head": "6".repeat(40),
    });
    expect(wantedFrom(ours, remote, ["dependabot/**"])).toEqual(["3".repeat(40), "4".repeat(40)]);
    expect(wantedFrom(ours, remoteOf({ [MAIN]: "1".repeat(40) }), [])).toEqual([]);
  });
});

describe("agreedRefs", () => {
  const one = "1".repeat(40);
  const two = "2".repeat(40);
  const three = "3".repeat(40);

  it("records every carried ref that is the same on both sides", () => {
    expect(
      agreedRefs(
        refsOf({ [MAIN]: one, [V1]: two, "refs/heads/skip/me": one, "refs/notes/x": one }),
        remoteOf({ [MAIN]: one, [V1]: two, "refs/heads/skip/me": one, "refs/notes/x": one }),
        {},
        ["skip/**"],
      ),
    ).toEqual({ [MAIN]: one, [V1]: two });
  });

  it("keeps the previous base for a ref that still differs, so a conflict stays one", () => {
    expect(
      agreedRefs(
        refsOf({ [MAIN]: two, [TOPIC]: one }),
        remoteOf({ [MAIN]: three }),
        { [MAIN]: one, [TOPIC]: one },
        [],
      ),
    ).toEqual({ [MAIN]: one, [TOPIC]: one });
  });

  it("records nothing for a ref that differs with no base, and drops one gone on both sides", () => {
    expect(
      agreedRefs(
        refsOf({ [MAIN]: one, [TOPIC]: two, "refs/heads/excluded": two }),
        remoteOf({ [MAIN]: one, [TOPIC]: three, "refs/heads/excluded": three }),
        { "refs/heads/gone": one, "refs/heads/excluded": one },
        ["excluded"],
      ),
    ).toEqual({ [MAIN]: one });
  });
});
