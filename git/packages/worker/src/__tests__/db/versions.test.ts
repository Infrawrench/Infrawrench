/**
 * Versions of a branch against a real Postgres: the queue consumer copying
 * them from the storage (every push delivered twice), the branch page it
 * opens, review comments carried from version to version, the diffs and
 * marks the API serves over them, pruning, and the record a merged branch
 * leaves on the default branch.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  gitBranchVersions,
  gitMergeOverrides,
  gitReviewFindings,
  gitTraceEntries,
} from "@infrawrench/server-core/db/schema";
import { db, newId } from "../../db/client";
import { VERSION_RETENTION_MS } from "../../db/review";
import type { GitPushEvent } from "../../env";
import { handlePush } from "../../events/consumer";
import { pruneVersions } from "../../review/prune";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

const ZERO = "0".repeat(40);

describe.skipIf(!configured)("versions of a branch, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person;
  let repo: string;
  let id: string;
  let count = 0;

  beforeAll(async () => {
    world = makeWorld();
    [alice, bob] = (await Promise.all(["alice", "bob"].map((name) => world.person(name)))) as [
      Person,
      Person,
    ];
  });
  afterAll(() => world?.cleanup());
  // A repository a test: what one opens and prunes is nothing to the next.
  beforeEach(async () => {
    const made = await world.repository(alice, alice.username, `versions-${++count}`);
    repo = made.path;
    id = made.id;
    await world.call("PUT", `${repo}/collaborators/${bob.username}`, {
      as: alice,
      body: { role: "write" },
    });
    world.storage.changedLines.clear();
    world.storage.lineShift = 0;
  });

  /** Move a branch in the storage, as a push does, and deliver its event twice (or not at all). */
  const push = async (
    branch: string,
    options: {
      forced?: boolean;
      delete?: boolean;
      by?: Person;
      message?: string;
      deliver?: boolean;
      at?: number;
    } = {},
  ) => {
    const at = options.at ?? Date.now();
    const newOid = options.delete ? ZERO : world.storage.nextOid();
    if (!options.delete) {
      world.storage.commits.set(newOid, {
        message: options.message ?? "A change",
        email: (options.by ?? alice).email,
      });
    }
    const oldOid =
      world.storage.moveBranch(id, branch, options.delete ? null : newOid, {
        forced: options.forced ?? false,
        at,
      }) ?? ZERO;
    const event: GitPushEvent = {
      type: "push",
      repoId: id,
      actor: { kind: "user", userId: (options.by ?? alice).id, credentialId: null },
      updates: [{ name: `refs/heads/${branch}`, oldOid, newOid, forced: options.forced ?? false }],
      at,
    };
    if (options.deliver !== false) {
      await handlePush(event, world.env, world.storage.readers);
      await handlePush(event, world.env, world.storage.readers);
    }
    return { oldOid, newOid };
  };
  const rows = (branch: string) =>
    db
      .select()
      .from(gitBranchVersions)
      .where(and(eq(gitBranchVersions.repositoryId, id), eq(gitBranchVersions.branch, branch)))
      .orderBy(gitBranchVersions.lineage, gitBranchVersions.number);
  const pullsOf = async (branch: string) =>
    (await world.call("GET", `${repo}/branch-pages?state=all&head=${branch}`, { as: alice })).body
      .items as Array<Record<string, any>>;
  const versionsOf = async (key: string, as: Person = alice) =>
    (await world.call("GET", `${pagePath(repo, key)}/versions`, { as })).body;

  it("copies each push once and opens the branch's page at the first", async () => {
    const main = world.storage.repository(id).branches.get("main")!;
    const one = await push("feature", { message: "Add rate limits\n\nWith a body." });
    const [page] = await pullsOf("feature");
    expect(page).toMatchObject({
      key: "feature",
      title: "Add rate limits",
      draft: true,
      state: "open",
      baseRef: "main",
      headRef: "feature",
      headOid: one.newOid,
      latestVersion: 1,
    });
    expect(page!["author"].username).toBe(alice.username);

    const two = await push("feature", { forced: true, by: bob });
    // A push to the default branch is no version.
    await push("main");
    expect(await pullsOf("feature")).toHaveLength(1);
    expect(await rows("main")).toEqual([]);
    expect(await rows("feature")).toHaveLength(2);

    const listed = await versionsOf(page!["key"]);
    expect(listed).toMatchObject({ branch: "feature", latest: 2, viewerReviewed: null });
    expect(listed.versions).toMatchObject([
      {
        number: 1,
        lineage: 1,
        tipOid: one.newOid,
        baseOid: main,
        previousOid: null,
        forced: false,
        rebased: false,
        pusherKind: "user",
        agent: null,
        stats: { filesChanged: 1, additions: 3, deletions: 1 },
        counts: { comments: 0, findings: 0, traceEntries: 0, answeredInstructions: 0 },
        hasTrace: false,
        reviewStatus: null,
      },
      { number: 2, tipOid: two.newOid, previousOid: one.newOid, forced: true },
    ]);
    expect(listed.versions.map((version: any) => version.pusher.username)).toEqual([
      alice.username,
      bob.username,
    ]);
    expect(
      (await world.call("GET", `${pagePath(repo, page!["key"])}/versions/latest`)).body,
    ).toMatchObject({ number: 2 });
    expect((await world.call("GET", `${pagePath(repo, page!["key"])}/versions/9`)).status).toBe(
      404,
    );
  });

  it("catches up on pushes whose event never arrived", async () => {
    const lost = await push("feature", { deliver: false });
    await push("feature", { deliver: false, forced: true });
    const seen = await push("feature", { by: bob });
    const copied = await rows("feature");
    expect(copied.map((row) => [row.number, row.forced])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ]);
    expect(copied[0]).toMatchObject({ tipOid: lost.newOid, pusherUserId: null });
    expect(copied[2]).toMatchObject({ tipOid: seen.newOid, pusherUserId: bob.id });
    // All three are the page's, which was opened at the push that was heard.
    const [page] = await pullsOf("feature");
    expect((await versionsOf(page!["key"])).versions).toHaveLength(3);
  });

  it("opens no page a second time, and opens one when a branch without a page is read", async () => {
    expect((await world.call("GET", `${repo}/review-settings`, { as: bob })).status).toBe(403);
    expect((await world.call("GET", `${repo}/review-settings`, { as: alice })).body).toEqual({
      reviewAgentsEnabled: false,
      reviewerKinds: ["general"],
      mustFixBlocksMerge: true,
      conflictsToAgent: true,
      ciFailuresToAgent: true,
      availableReviewerKinds: ["general", "security", "tests", "terraform", "intent", "crypto"],
      // Static checks are on for a repository that chose nothing, whatever review agents are.
      staticChecks: ["crypto"],
      availableStaticChecks: ["crypto"],
      staticCheckOptions: { crypto: { newClassicalSeverity: "should-fix" } },
      reviewPointOptions: { crypto: { assessInventory: true } },
    });
    const changed = await world.call("PATCH", `${repo}/review-settings`, {
      as: alice,
      body: { reviewerKinds: ["general", "security", "general"] },
    });
    expect(changed.body).toMatchObject({ reviewerKinds: ["general", "security"] });
    expect(changed.body).not.toHaveProperty("autoOpenBranchPages");

    // Closed by hand: the next push does not open another.
    await push("closed");
    const [first] = await pullsOf("closed");
    await world.call("POST", `${pagePath(repo, first!["key"])}/close`, { as: alice });
    await push("closed");
    expect(await pullsOf("closed")).toHaveLength(1);
    expect(await rows("closed")).toHaveLength(2);

    // Pushed while no event arrived (as before every branch had a page): it has none.
    await push("quiet", { deliver: false });
    await push("quiet", { deliver: false });
    expect(await pullsOf("quiet")).toEqual([]);
    // Nothing of its own: reading it opens nothing.
    world.storage
      .repository(id)
      .branches.set("level", world.storage.repository(id).branches.get("main")!);
    expect((await world.call("GET", pagePath(repo, "level"), { as: bob })).status).toBe(404);
    expect((await world.call("GET", pagePath(repo, "nowhere"), { as: bob })).status).toBe(404);
    expect((await world.call("GET", pagePath(repo, "main"), { as: bob })).status).toBe(404);
    expect(await pullsOf("level")).toEqual([]);
    // Reading a branch with commits of its own opens its page, as a draft by the reader.
    const read = await world.call("GET", pagePath(repo, "quiet"), { as: bob });
    expect(read).toMatchObject({
      status: 200,
      body: { key: "quiet", draft: true, state: "open", baseRef: "main", headRef: "quiet" },
    });
    expect(read.body.author.username).toBe(bob.username);
    expect(await pullsOf("quiet")).toHaveLength(1);
    // Read again, it is the same page; proposing it now is a 409.
    expect((await world.call("GET", pagePath(repo, "quiet"), { as: alice })).body.number).toBe(
      read.body.number,
    );
    expect(
      await world.call("POST", `${repo}/branch-pages`, { as: bob, body: { head: "quiet" } }),
    ).toMatchObject({ status: 409, body: { code: "branch_page_exists" } });
    // A branch that had a page and has none open is not opened again by reading it.
    await world.call("POST", `${pagePath(repo, "quiet")}/close`, { as: alice });
    expect((await world.call("GET", pagePath(repo, "quiet"), { as: bob })).body.state).toBe(
      "closed",
    );
    expect(await pullsOf("quiet")).toHaveLength(1);

    // Versions are recorded whether or not an event was heard, and a page opened later gets them.
    await push("by-hand", { deliver: false });
    await push("by-hand", { deliver: false });
    expect(await rows("by-hand")).toHaveLength(0);
    await push("by-hand");
    expect(await rows("by-hand")).toHaveLength(3);
    const [byHand] = await pullsOf("by-hand");
    expect(byHand).toMatchObject({ draft: true, latestVersion: 3 });
    expect((await versionsOf(byHand!["key"])).versions.map((v: any) => v.number)).toEqual([
      1, 2, 3,
    ]);
  });

  it("carries a comment to the next version, or says which version answered it", async () => {
    await push("feature");
    const [page] = await pullsOf("feature");
    const pull = `${pagePath(repo, page!["key"])}`;
    const comment = async (line: number, startLine?: number) =>
      (
        await world.call("POST", `${pull}/comments`, {
          as: bob,
          body: { body: `About line ${line}`, path: "src/a.ts", line, side: "RIGHT", startLine },
        })
      ).body.thread as Record<string, any>;
    const stands = await comment(10, 8);
    const answered = await comment(20);
    expect(stands).toMatchObject({ version: 1, answeredInVersion: null, outdated: false });
    expect(stands["comments"][0]).toMatchObject({ version: 1 });

    world.storage.changedLines.add(answered["id"]);
    world.storage.lineShift = 2;
    const two = await push("feature");
    const threads = async () =>
      Object.fromEntries(
        (
          (await world.call("GET", `${pull}/threads`, { as: bob })).body.threads as Array<
            Record<string, any>
          >
        ).map((thread) => [thread["id"], thread]),
      );
    let after = await threads();
    // Its lines stand: it is on the new version, where they are now.
    expect(after[stands["id"]]).toMatchObject({
      line: 12,
      startLine: 10,
      outdated: false,
      commitOid: two.newOid,
      version: 1,
      answeredInVersion: null,
      originalLine: 10,
    });
    // Its lines changed: version 2 answered it, and it stays where it was written.
    expect(after[answered["id"]]).toMatchObject({
      line: null,
      outdated: true,
      version: 1,
      answeredInVersion: 2,
      originalLine: 20,
    });

    // A reply is written on the version current then, in the thread's place.
    const reply = await world.call("POST", `${pull}/comments`, {
      as: alice,
      body: { body: "Fixed", inReplyTo: answered["id"] },
    });
    expect(reply.body.comment).toMatchObject({ version: 2 });

    world.storage.changedLines.clear();
    world.storage.lineShift = 0;
    const three = await push("feature");
    after = await threads();
    expect(after[stands["id"]]).toMatchObject({ line: 12, commitOid: three.newOid, version: 1 });
    expect(after[answered["id"]]).toMatchObject({ outdated: true, answeredInVersion: 2 });
    expect((await versionsOf(page!["key"])).versions.map((v: any) => v.counts.comments)).toEqual([
      2, 1, 0,
    ]);
  });

  it("serves the diffs between versions, and remembers how far each person has reviewed", async () => {
    const one = await push("feature");
    const two = await push("feature");
    const [page] = await pullsOf("feature");
    const pull = `${pagePath(repo, page!["key"])}`;
    const diff = async (version: string, from?: string, as: Person = bob) =>
      world.call(
        "GET",
        `${pull}/versions/${version}/diff${from === undefined ? "" : `?from=${from}`}`,
        { as },
      );

    expect((await diff("latest")).body).toMatchObject({
      kind: "whole",
      from: null,
      to: 2,
      headOid: two.newOid,
      rebased: false,
      exact: true,
    });
    expect((await diff("2", "previous")).body).toMatchObject({
      kind: "interdiff",
      from: 1,
      to: 2,
      baseOid: one.newOid,
      headOid: two.newOid,
    });
    // The first version has none before it: its step is the whole of it.
    expect((await diff("1", "previous")).body).toMatchObject({ kind: "whole", from: null, to: 1 });
    // Nothing reviewed yet: since they last looked is everything.
    expect((await diff("latest", "reviewed")).body).toMatchObject({ kind: "whole", to: 2 });
    expect((await diff("1", "2")).status).toBe(422);
    expect((await diff("2", "7")).status).toBe(422);
    expect((await diff("7")).status).toBe(404);

    // Bob has no part in it yet, so it is not in his inbox; alice pushed it herself.
    const inbox = async (as: Person) =>
      (await world.call("GET", "/api/review/inbox", { as })).body.items as Array<
        Record<string, any>
      >;
    const mine = (items: Array<Record<string, any>>) =>
      items.filter((item) => item["repository"].id === id);
    expect(mine(await inbox(bob))).toEqual([]);
    expect((await world.call("GET", "/api/review/inbox")).status).toBe(401);
    expect((await world.call("GET", `${pull}/branch-state`, { as: bob })).body).toMatchObject({
      state: "needs_your_review",
      latestVersion: 2,
      viewerReviewedVersion: null,
      unreviewedVersions: 2,
      agent: null,
      openInstructions: 0,
      findings: { found: 0, mustFixOpen: 0 },
      settings: { reviewAgentsEnabled: false, mustFixBlocksMerge: true },
    });
    expect((await world.call("GET", `${pull}/branch-state`, { as: alice })).body.state).toBe(
      "waiting",
    );

    const marked = await world.call("PUT", `${pull}/versions/1/reviewed`, { as: bob });
    expect(marked.body).toMatchObject({ version: 1 });
    expect((await world.call("PUT", `${pull}/versions/1/reviewed`)).status).toBe(401);
    expect((await versionsOf(page!["key"], bob)).viewerReviewed).toBe(1);
    expect((await diff("latest", "reviewed")).body).toMatchObject({
      kind: "interdiff",
      from: 1,
      to: 2,
    });
    expect(mine(await inbox(bob))).toMatchObject([
      {
        number: page!["number"],
        branch: "feature",
        draft: true,
        latestVersion: 2,
        reviewedVersion: 1,
        changes: { versions: 1, comments: 0, findings: 0 },
        mustFixOpen: 0,
        agent: null,
      },
    ]);
    expect((await world.call("GET", `${pull}/branch-state`, { as: bob })).body).toMatchObject({
      state: "needs_your_review",
      viewerReviewedVersion: 1,
      unreviewedVersions: 1,
    });

    await world.call("PUT", `${pull}/versions/latest/reviewed`, { as: bob });
    // A mark never moves back.
    expect(
      (await world.call("PUT", `${pull}/versions/1/reviewed`, { as: bob })).body,
    ).toMatchObject({ version: 2 });
    expect(mine(await inbox(bob))).toEqual([]);
    expect((await world.call("GET", `${pull}/branch-state`, { as: bob })).body).toMatchObject({
      state: "waiting",
      unreviewedVersions: 0,
    });
    // The next push puts it back, with what changed since.
    await push("feature");
    expect(mine(await inbox(bob))).toMatchObject([
      { latestVersion: 3, reviewedVersion: 2, changes: { versions: 1 } },
    ]);
  });

  it("holds a merge on an open must-fix finding until it is overridden", async () => {
    await push("feature");
    const [page] = await pullsOf("feature");
    const pull = `${pagePath(repo, page!["key"])}`;
    await world.call("PUT", `${pull}/draft`, { as: alice, body: { draft: false } });
    const blockers = async () =>
      (
        (await world.call("GET", pull, { as: alice })).body.mergeability.blockers as Array<{
          code: string;
        }>
      ).map((blocker) => blocker.code);
    expect(await blockers()).toEqual([]);

    const findingId = newId();
    const [version] = await rows("feature");
    await db.insert(gitReviewFindings).values({
      id: findingId,
      repositoryId: id,
      pullRequestId: page!["id"],
      versionId: version!.id,
      versionNumber: 1,
      lastSeenVersionNumber: 1,
      reviewerKind: "security",
      fingerprint: "security:src/a.ts:token-in-log",
      path: "src/a.ts",
      startLine: 4,
      endLine: 4,
      commitOid: version!.tipOid,
      severity: "must_fix",
      title: "A token is written to the log",
    });
    expect(await blockers()).toEqual(["must_fix_findings"]);
    const held = (await world.call("GET", pull, { as: alice })).body.mergeability;
    expect(held).toMatchObject({
      canMerge: false,
      findings: { mustFixOpen: 1, blocks: true, canOverride: true },
    });
    expect(
      await world.call("POST", `${pull}/merge`, { as: alice, body: { method: "merge" } }),
    ).toMatchObject({ status: 422, body: { code: "must_fix_findings" } });
    expect((await world.call("GET", `${pull}/branch-state`, { as: bob })).body).toMatchObject({
      state: "must_fix_open",
      findings: { found: 1, open: 1, mustFixOpen: 1, needsPerson: 1 },
    });

    await db.insert(gitMergeOverrides).values({
      id: newId(),
      repositoryId: id,
      pullRequestId: page!["id"],
      userId: alice.id,
      reason: "A false positive: the value is a placeholder",
      findingIds: [findingId],
      headOid: version!.tipOid,
    });
    expect(await blockers()).toEqual([]);
    await db.delete(gitMergeOverrides).where(eq(gitMergeOverrides.pullRequestId, page!["id"]));
    expect(await blockers()).toEqual(["must_fix_findings"]);
    // A repository that does not hold merges on findings lists it and lets the merge through.
    await world.call("PATCH", `${repo}/review-settings`, {
      as: alice,
      body: { mustFixBlocksMerge: false },
    });
    expect(await blockers()).toEqual([]);
    expect(
      (await world.call("POST", `${pull}/merge`, { as: alice, body: { method: "merge" } })).status,
    ).toBe(200);
    // Merged: its versions are due thirty days on.
    const [kept] = await rows("feature");
    expect(kept!.pruneAfter!.getTime()).toBeGreaterThan(Date.now() + VERSION_RETENTION_MS - 60_000);
  });

  it("drops a branch's version refs thirty days after it is deleted, and keeps the rows and a new lineage", async () => {
    const day = 24 * 60 * 60 * 1000;
    const start = Date.now() - 40 * day;
    await push("gone", { at: start });
    await push("gone", { at: start + 1000, forced: true });
    await push("gone", { delete: true, at: start + 2000 });
    const marked = await rows("gone");
    expect(marked.map((row) => row.pruneAfter?.getTime())).toEqual([
      start + 2000 + VERSION_RETENTION_MS,
      start + 2000 + VERSION_RETENTION_MS,
    ]);
    // Made again with other work: a new lineage, which is alive.
    await push("gone", { at: start + 3000 });
    expect((await rows("gone")).map((row) => [row.lineage, row.number, row.pruneAfter])).toEqual([
      [1, 1, expect.any(Date)],
      [1, 2, expect.any(Date)],
      [2, 1, null],
    ]);

    const options = { readers: world.storage.readers };
    // Not yet: twenty-nine days after the deletion.
    await pruneVersions(world.env, { ...options, now: new Date(start + 29 * day) });
    expect(await rows("gone")).toHaveLength(3);
    expect(world.storage.repository(id).pruned).toEqual([]);

    const when = new Date(start + 31 * day);
    expect(await pruneVersions(world.env, { ...options, now: when })).toEqual({
      pruned: 2,
      deferred: 0,
    });
    // The refs are gone from the storage; the rows are the record, marked.
    expect((await rows("gone")).map((row) => [row.lineage, row.number, row.prunedAt])).toEqual([
      [1, 1, when],
      [1, 2, when],
      [2, 1, null],
    ]);
    expect(world.storage.repository(id).pruned).toEqual(["gone 1/1", "gone 1/2"]);
    // Nothing more is due, and the storage keeps the lineage that lives.
    expect(await pruneVersions(world.env, { ...options, now: new Date(start + 32 * day) })).toEqual(
      { pruned: 0, deferred: 0 },
    );
    expect(world.storage.repository(id).pruned).toHaveLength(2);
    expect(world.storage.repository(id).versions.map((v) => `${v.lineage}/${v.number}`)).toEqual([
      "2/1",
    ]);
  });

  it("keeps a merged branch's versions, trace and findings after pruning, and shows them from the merge", async () => {
    const day = 24 * 60 * 60 * 1000;
    await world.call("POST", `${repo}/traces`, {
      as: alice,
      body: { branch: "feature", entries: [{ kind: "ask", body: "Add rate limits to the API" }] },
    });
    const one = await push("feature");
    const two = await push("feature", { forced: true });
    const [page] = await pullsOf("feature");
    const pull = `${pagePath(repo, page!["key"])}`;
    await world.call("PUT", `${pull}/draft`, { as: alice, body: { draft: false } });
    const [v1] = await rows("feature");

    const finding = (
      values: Partial<typeof gitReviewFindings.$inferInsert> & { title: string },
    ) => ({
      id: newId(),
      repositoryId: id,
      pullRequestId: page!["id"] as string,
      versionId: v1!.id,
      versionNumber: 1,
      lastSeenVersionNumber: 2,
      reviewerKind: "claude-review",
      fingerprint: values.title,
      path: "src/limits.ts",
      startLine: 4,
      endLine: 6,
      commitOid: two.newOid,
      severity: "should_fix" as const,
      ...values,
    });
    const open = finding({ title: "The limit is read once at start", severity: "must_fix" });
    const fixed = finding({
      title: "No test for the 429",
      status: "fixed",
      lastSeenVersionNumber: 1,
      fixedInVersionNumber: 2,
      commitOid: one.newOid,
    });
    const dismissed = finding({
      title: "Retry-After could be a date",
      severity: "note",
      status: "dismissed",
      dismissedByUserId: bob.id,
      dismissedAt: new Date(),
      dismissalReason: "Seconds are what clients read",
      path: "src/headers.ts",
      startLine: 2,
      endLine: 2,
    });
    await db.insert(gitReviewFindings).values([open, fixed, dismissed]);
    await db.insert(gitMergeOverrides).values({
      id: newId(),
      repositoryId: id,
      pullRequestId: page!["id"],
      userId: alice.id,
      reason: "Tracked for the next release",
      findingIds: [open.id],
      headOid: two.newOid,
    });

    const merged = await world.call("POST", `${pull}/merge`, {
      as: alice,
      body: { method: "squash", deleteBranch: true },
    });
    expect(merged.status).toBe(200);
    const mergeOid = world.storage.repository(id).branches.get("main")!;
    const diff = (query = "") =>
      world.call("GET", `${pull}/versions/latest/diff${query}`, { as: bob });
    expect((await diff()).body).toMatchObject({ kind: "whole", to: 2, source: "versions" });

    // Thirty days on the refs go. Nothing else reaches the branch's commits here.
    world.storage.repository(id).pullRefs.clear();
    await pruneVersions(world.env, {
      readers: world.storage.readers,
      now: new Date(Date.now() + 31 * day),
    });
    expect(world.storage.repository(id).pruned).toEqual(["feature 1/1", "feature 1/2"]);
    expect((await rows("feature")).map((row) => row.prunedAt)).toEqual([
      expect.any(Date),
      expect.any(Date),
    ]);

    // The strip, the trace and the findings are all still there.
    const listed = await versionsOf(page!["key"], bob);
    expect(listed.versions).toMatchObject([
      { number: 1, prunedAt: expect.any(String), counts: { traceEntries: 1, findings: 3 } },
      { number: 2, prunedAt: expect.any(String), forced: true },
    ]);
    const traces = await world.call("GET", `${repo}/traces?branch=feature`, { as: bob });
    expect(traces.body.items.map((entry: any) => [entry.body, entry.version])).toEqual([
      ["Add rate limits to the API", 1],
    ]);
    expect(
      await db.select().from(gitTraceEntries).where(eq(gitTraceEntries.versionId, v1!.id)),
    ).toHaveLength(1);
    expect((await world.call("GET", `${pull}/findings`, { as: bob })).body.findings).toHaveLength(
      3,
    );

    // The whole change is read from the squash; a step between pruned versions says it is gone.
    expect((await diff()).body).toMatchObject({
      kind: "whole",
      from: null,
      to: 2,
      headOid: mergeOid,
      source: "merge",
    });
    expect(await diff("?from=previous")).toMatchObject({
      status: 422,
      body: { code: "version_pruned" },
    });
    expect(await world.call("GET", `${pull}/versions/1/diff`, { as: bob })).toMatchObject({
      status: 422,
      body: { code: "version_pruned" },
    });

    // The merged commit carries the record.
    const review = await world.call("GET", `${repo}/commits/${mergeOid}/review`, { as: bob });
    expect(review.body.review).toMatchObject({
      page: { key: page!["key"], title: page!["title"], branch: "feature" },
      mergeCommitOid: mergeOid,
      mergeMethod: "squash",
      mergedBy: { username: alice.username },
      versions: 2,
      ask: "Add rate limits to the API",
    });
    expect(
      review.body.review.findings.map((each: any) => [each.severity, each.status, each.title]),
    ).toEqual([
      ["must_fix", "open", open.title],
      ["should_fix", "fixed", fixed.title],
      ["note", "dismissed", dismissed.title],
    ]);
    expect(review.body.review.findings).toMatchObject([
      {
        commitOid: two.newOid,
        linesAtHead: true,
        override: { by: { username: alice.username }, reason: "Tracked for the next release" },
      },
      { commitOid: one.newOid, linesAtHead: false, fixedInVersion: 2, override: null },
      {
        dismissedBy: { username: bob.username },
        dismissalReason: "Seconds are what clients read",
      },
    ]);
    // Any other commit, and a prefix of this one, name no page.
    for (const sha of [one.newOid, mergeOid.slice(0, 12)]) {
      expect((await world.call("GET", `${repo}/commits/${sha}/review`, { as: bob })).body).toEqual({
        review: null,
      });
    }

    // A file's history is the findings on its path, by page.
    const history = await world.call(
      "GET",
      `${repo}/review-history?path=${encodeURIComponent("src/limits.ts")}`,
    );
    expect(history.body).toMatchObject({ path: "src/limits.ts", more: false });
    expect(history.body.pages).toMatchObject([
      { page: { key: page!["key"] }, mergeCommitOid: mergeOid, ask: null },
    ]);
    expect(history.body.pages[0].findings.map((each: any) => each.title)).toEqual([
      open.title,
      fixed.title,
    ]);
    expect(
      (await world.call("GET", `${repo}/review-history?path=README.md`, { as: bob })).body.pages,
    ).toEqual([]);
  });

  it("answers a private repository's review record as missing to those who cannot read it", async () => {
    const hidden = await world.repository(
      alice,
      alice.username,
      `hidden-history-${count}`,
      "private",
    );
    const oid = "a".repeat(40);
    for (const path of [`commits/${oid}/review`, "review-history?path=src/a.ts"]) {
      expect((await world.call("GET", `${hidden.path}/${path}`, { as: alice })).status).toBe(200);
      expect((await world.call("GET", `${hidden.path}/${path}`, { as: bob })).status).toBe(404);
      expect((await world.call("GET", `${hidden.path}/${path}`)).status).toBe(404);
    }
  });

  it("starts work from an ask: a branch, its draft page and the agent behind it", async () => {
    const main = world.storage.repository(id).branches.get("main")!;
    const ask = "Add rate limits to the API\n\nPer token, with a 429 and `Retry-After`.";
    expect((await world.call("POST", `${repo}/work`, { body: { ask } })).status).toBe(401);
    const started = await world.call("POST", `${repo}/work`, {
      as: bob,
      body: { ask, agent: { kind: "mcp", displayName: "Claude Code" } },
    });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      branch: "work/add-rate-limits-to-the-api",
      page: {
        key: "work/add-rate-limits-to-the-api",
        title: "Add rate limits to the API",
        body: ask,
        draft: true,
        baseRef: "main",
        headRef: "work/add-rate-limits-to-the-api",
        headOid: main,
        commitCount: 0,
        latestVersion: null,
      },
      agent: { kind: "mcp", displayName: "Claude Code", externalRefs: {} },
    });
    expect(started.body.agent.connectedBy.username).toBe(bob.username);
    const { number, key } = started.body.page;
    const branch: string = started.body.branch;
    expect(world.storage.repository(id).branches.get(branch)).toBe(main);
    expect(world.storage.repository(id).pullRefs.get(number)).toBe(main);
    expect(await versionsOf(key)).toMatchObject({ versions: [], latest: null });

    // The same ask again takes the next free name; a name asked for and taken is a 409.
    const again = await world.call("POST", `${repo}/work`, { as: bob, body: { ask } });
    expect(again.body.branch).toBe("work/add-rate-limits-to-the-api-2");
    expect(
      await world.call("POST", `${repo}/work`, { as: bob, body: { ask, branch } }),
    ).toMatchObject({ status: 409, body: { code: "ref_exists" } });
    expect(
      await world.call("POST", `${repo}/work`, { as: bob, body: { ask, base: "nowhere" } }),
    ).toMatchObject({ status: 422, body: { code: "ref_not_found" } });

    // The agent's first push is version 1 of that page, and names the agent.
    await push(branch, { by: bob });
    expect(await pullsOf(branch)).toHaveLength(1);
    expect((await versionsOf(key)).versions).toMatchObject([
      {
        number: 1,
        previousOid: main,
        agent: { kind: "mcp", name: "Claude Code", sessionRef: null },
      },
    ]);
    // Pushed with bob's credential, but by the agent: it is his to review.
    expect(
      (await world.call("GET", `${pagePath(repo, key)}/branch-state`, { as: bob })).body,
    ).toMatchObject({ state: "needs_your_review", agent: { kind: "mcp" } });

    const agent = `${pagePath(repo, key)}/agent`;
    expect(
      (
        await world.call("PUT", agent, {
          as: alice,
          body: { kind: "t3", displayName: "T3 Code", t3EnvironmentId: "not-mine" },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await world.call("PUT", agent, {
          as: alice,
          body: {
            kind: "infrawrench",
            displayName: "Infrawrench",
            externalRefs: { sessionId: "session-1" },
          },
        })
      ).body.agent,
    ).toMatchObject({ kind: "infrawrench", externalRefs: { sessionId: "session-1" } });
    expect((await world.call("DELETE", agent, { as: bob })).status).toBe(200);
    expect((await world.call("GET", agent)).body).toEqual({ agent: null });
  });

  it("starts work from an issue: its title, its description and the line that closes it", async () => {
    const body = "The API has no rate limits.\n\nAdd them per token.";
    const issue = (
      await world.call("POST", `${repo}/issues`, {
        as: alice,
        body: { title: "Rate limit the API", body },
      })
    ).body;
    const started = await world.call("POST", `${repo}/work`, {
      as: bob,
      body: { issue: issue.number },
    });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      branch: "work/rate-limit-the-api",
      page: {
        title: "Rate limit the API",
        body: `${body}\n\nCloses #${issue.number}.`,
        draft: true,
      },
    });
    // The issue names the page that works on it.
    const mention = (
      await world.call("GET", `${repo}/issues/${issue.number}/timeline`, { as: bob })
    ).body.items.find((item: Record<string, any>) => item["type"] === "cross_referenced");
    expect(mention.source).toMatchObject({ number: started.body.page.number });

    // A title and an ask of the person's own replace the issue's.
    const own = await world.call("POST", `${repo}/work`, {
      as: bob,
      body: { issue: issue.number, title: "Only the reads", ask: "Limit reads first." },
    });
    expect(own.body).toMatchObject({
      branch: "work/only-the-reads",
      page: { title: "Only the reads", body: `Limit reads first.\n\nCloses #${issue.number}.` },
    });

    // Neither an ask nor an issue, a number that is a page, and a closed issue are refused,
    // and none of them leaves a branch behind.
    const branches = world.storage.repository(id).branches.size;
    expect(await world.call("POST", `${repo}/work`, { as: bob, body: {} })).toMatchObject({
      status: 400,
      body: { code: "ask_missing" },
    });
    for (const number of [started.body.page.number, 9999]) {
      expect(
        await world.call("POST", `${repo}/work`, { as: bob, body: { issue: number } }),
      ).toMatchObject({ status: 422, body: { code: "issue_not_found" } });
    }
    await world.call("PATCH", `${repo}/issues/${issue.number}`, {
      as: alice,
      body: { state: "closed" },
    });
    expect(
      await world.call("POST", `${repo}/work`, { as: bob, body: { issue: issue.number } }),
    ).toMatchObject({ status: 422, body: { code: "issue_closed" } });
    expect(world.storage.repository(id).branches.size).toBe(branches);
  });

  it("has no review mode any more, and keeps its gates first", async () => {
    // One way to read a branch: the mode a person once chose is gone from the API.
    expect((await world.call("GET", "/api/review/mode", { as: bob })).status).toBe(404);

    await push("feature");
    const [page] = await pullsOf("feature");
    const pull = `${pagePath(repo, page!["key"])}`;
    // The gates come first: only an administrator overrides, and a token never reaches T3 Code.
    expect(
      (
        await world.call("POST", `${pull}/findings/override`, {
          as: bob,
          body: { reason: "Because" },
        })
      ).status,
    ).toBe(403);
    expect(
      (await world.call("GET", "/api/t3/environments", { as: bob, scopes: ["repo:write"] })).status,
    ).toBe(403);
  });

  it("finishes a revision without a push, settling waiting traces, answered instructions, and open findings", async () => {
    const one = await push("feature", { by: bob });
    const [page] = await pullsOf("feature");
    const pull = pagePath(repo, page!["key"]);

    // Nothing waiting yet: finishing without a push is refused.
    expect(
      (await world.call("POST", `${pull}/versions/complete`, { as: bob, body: {} })).status,
    ).toBe(422);

    // An open finding from v1 should carry forward to the no-push version.
    await db.insert(gitReviewFindings).values({
      id: newId(),
      repositoryId: id,
      pullRequestId: page!["id"],
      versionId: (await rows("feature"))[0]!.id,
      versionNumber: 1,
      lastSeenVersionNumber: 1,
      reviewerKind: "general",
      fingerprint: "fp-no-push-1",
      path: "src/a.ts",
      startLine: 1,
      endLine: 1,
      commitOid: one.newOid,
      severity: "should_fix",
      title: "Check edge case",
      body: "Still applies when no code changed.",
      evidence: [],
      status: "open",
    });

    // Send an instruction, record waiting traces, mark the instruction answered without a push.
    const instruction = (
      await world.call("POST", `${pull}/instructions`, {
        as: alice,
        body: { source: "text", body: "Investigate the flaky CI failure." },
      })
    ).body;
    const asAgent = {
      principal: {
        kind: "job" as const,
        repositoryId: id,
        write: true,
        runId: `agent:${bob.id}`,
        workspaceId: null,
        ref: null,
        agentRef: "refs/heads/feature",
      },
    };

    await world.call("POST", `${repo}/traces`, {
      ...asAgent,
      body: {
        branch: "feature",
        agent: { kind: "mcp", name: "Claude Code" },
        entries: [
          {
            kind: "decision",
            body: "Not caused by this branch: SIGPIPE flake in setup script.",
          },
          {
            kind: "evidence",
            body: "956 of 957 jobs passed.",
            evidence: { command: "curl ci/runs/1", exitCode: 0, output: "SIGPIPE (141)" },
          },
        ],
      },
    });
    await world.call("PUT", `${pull}/instructions/${instruction.id}/answered`, {
      ...asAgent,
      body: {},
    });

    // Before finishing: stuck in agent_working with pending traces and unsettled instruction.
    expect((await world.call("GET", `${pull}/branch-state`, { as: alice })).body).toMatchObject({
      state: "agent_working",
      workingOnVersion: 2,
      pendingTraceEntries: 2,
      openInstructions: 1,
    });

    // Plain CI job tokens and ref tokens for another branch are refused.
    expect(
      (
        await world.call("POST", `${pull}/versions/complete`, {
          job: { repositoryId: id, write: true },
          body: {},
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await world.call("POST", `${pull}/versions/complete`, {
          job: { repositoryId: id, write: true, ref: "refs/heads/other" },
          body: {},
        })
      ).status,
    ).toBe(403);

    // Finish the revision without pushing, using the branch agent token.
    const completed = await world.call("POST", `${pull}/versions/complete`, {
      ...asAgent,
      body: { agent: { kind: "mcp", name: "Claude Code" } },
    });
    expect(completed.status).toBe(200);
    expect(completed.body).toMatchObject({
      version: {
        number: 2,
        tipOid: one.newOid,
        previousOid: one.newOid,
        forced: false,
        counts: { traceEntries: 2, answeredInstructions: 1 },
        hasTrace: true,
        agent: { kind: "mcp", name: "Claude Code" },
      },
      settledTraces: 2,
      settledInstructions: 1,
      remainingOpenInstructions: 0,
    });

    // Branch has now left agent_working, and open findings carried to v2.
    expect((await world.call("GET", `${pull}/branch-state`, { as: alice })).body).toMatchObject({
      state: "needs_your_review",
      latestVersion: 2,
      workingOnVersion: null,
      pendingTraceEntries: 0,
      openInstructions: 0,
    });
    const findingsV2 = (await world.call("GET", `${pull}/findings?version=2`, { as: alice })).body
      .findings;
    expect(findingsV2).toHaveLength(1);
    expect(findingsV2[0]).toMatchObject({ version: 1, lastSeenVersion: 2, status: "open" });

    // Calling again with nothing pending is refused.
    expect(
      (await world.call("POST", `${pull}/versions/complete`, { ...asAgent, body: {} })).status,
    ).toBe(422);

    // Works with a branch-bound ref token on a branch that has zero pushes yet.
    const started = await world.call("POST", `${repo}/work`, {
      as: bob,
      body: { title: "Check whether fixed", ask: "Verify if already resolved on main." },
    });
    const emptyBranch = started.body.branch as string;
    const emptyPull = pagePath(repo, started.body.page.key);
    const asRef = { job: { repositoryId: id, write: true, ref: `refs/heads/${emptyBranch}` } };
    await world.call("POST", `${repo}/traces`, {
      ...asRef,
      body: {
        branch: emptyBranch,
        entries: [{ kind: "decision", body: "Already fixed on main; no changes needed." }],
      },
    });
    const finishedEmpty = await world.call("POST", `${emptyPull}/versions/complete`, {
      ...asRef,
      body: {},
    });
    expect(finishedEmpty.status).toBe(200);
    expect(finishedEmpty.body).toMatchObject({
      version: { number: 1, previousOid: null, counts: { traceEntries: 1 } },
      settledTraces: 1,
      settledInstructions: 0,
      remainingOpenInstructions: 0,
    });
    expect(
      (await world.call("GET", `${emptyPull}/branch-state`, { as: alice })).body,
    ).toMatchObject({
      state: "needs_your_review",
      latestVersion: 1,
      pendingTraceEntries: 0,
    });
  });
});
