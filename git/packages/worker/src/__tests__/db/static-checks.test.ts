/**
 * Static checks and the cryptography inventory against a real Postgres: a
 * push queueing a run with review agents off, the findings a run writes and
 * the ones the next version fixes, the severity option, a fork's page, the
 * queue's lease and sweep, the default branch's inventory with its
 * dismissals and CBOM, and that a private repository's inventory is as
 * missing as the repository to someone who cannot read it.
 *
 * No model and no other service: the scanner is client-core's, over a
 * reader of maps.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  gitCryptoAssets,
  gitCryptoBlobResults,
  gitCryptoScans,
  gitReviewRuns,
  gitStaticRuns,
} from "@infrawrench/server-core/db/schema";
import { db } from "../../db/client";
import type { Env, GitPushEvent, GitStaticMessage } from "../../env";
import { handlePush } from "../../events/consumer";
import {
  INVENTORY_LIMITS,
  defaultBranchCryptoInventory,
  runCryptoScan,
} from "../../static-checks/crypto-inventory";
import { versionStaticCryptoHits } from "../../static-checks/crypto-results";
import { settleStaticBatch, sweepStatic } from "../../static-checks/queue";
import { STATIC_LIMITS, runStaticRun } from "../../static-checks/runner";
import { claimStaticRun } from "../../static-checks/store";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

const ZERO = "0".repeat(40);

const RSA =
  'import { generateKeyPairSync } from "node:crypto";\nexport const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });\n';
const ECDH =
  'import { createECDH } from "node:crypto";\nexport const ecdh = createECDH("prime256v1");\n';
const HYBRID =
  'package main\nimport "crypto/tls"\nvar c = tls.Config{CurvePreferences: []tls.CurveID{tls.X25519MLKEM768, tls.X25519}}\n';

type Files = Record<string, string>;

describe.skipIf(!configured)("static checks, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person, carol: Person;
  let organization: { id: string; slug: string };
  let repo: string;
  let id: string;
  let count = 0;

  beforeAll(async () => {
    world = makeWorld();
    [alice, bob, carol] = (await Promise.all(
      ["alice", "bob", "carol"].map((name) => world.person(name)),
    )) as [Person, Person, Person];
    organization = await world.organization("ciphers", {
      paid: true,
      members: [[alice, "owner"]],
    });
  });
  afterAll(async () => {
    await world?.cleanup();
  });
  beforeEach(async () => {
    const made = await world.repository(alice, organization.slug, `ciphers-${++count}`);
    repo = made.path;
    id = made.id;
    // Bob writes; Carol only reads (the repository is public).
    await world.call("PUT", `${repo}/collaborators/${bob.username}`, {
      as: alice,
      body: { role: "write" },
    });
    world.storage.cryptoScans.length = 0;
  });

  /** Move a branch as a push does, with these files at its new commit, and deliver the event twice. */
  const push = async (branch: string, files: Files, options: { in?: string } = {}) => {
    const repositoryId = options.in ?? id;
    const at = Date.now();
    const newOid = world.storage.nextOid();
    world.storage.commits.set(newOid, { message: "A change", email: alice.email });
    world.storage.repository(repositoryId).filesAt.set(newOid, new Map(Object.entries(files)));
    const oldOid =
      world.storage.moveBranch(repositoryId, branch, newOid, { forced: false, at }) ?? ZERO;
    const event: GitPushEvent = {
      type: "push",
      repoId: repositoryId,
      actor: { kind: "user", userId: alice.id, credentialId: null },
      updates: [{ name: `refs/heads/${branch}`, oldOid, newOid, forced: false }],
      at,
    };
    await handlePush(event, world.env, world.storage.readers);
    await handlePush(event, world.env, world.storage.readers);
    return newOid;
  };

  /** What the default branch holds, at whatever commit it is on. */
  const base = (files: Files, repositoryId = id) => {
    const state = world.storage.repository(repositoryId);
    state.files.clear();
    for (const [path, text] of Object.entries(files)) state.files.set(path, text);
  };

  const pullOf = async (branch: string, path = repo) => {
    const [page] = (
      await world.call("GET", `${path}/branch-pages?state=all&head=${branch}`, { as: alice })
    ).body.items as Array<Record<string, any>>;
    return { id: page!["id"] as string, path: `${pagePath(path, page!["key"])}` };
  };
  const runsOf = (pullRequestId: string) =>
    db
      .select()
      .from(gitStaticRuns)
      .where(eq(gitStaticRuns.pullRequestId, pullRequestId))
      .orderBy(gitStaticRuns.versionNumber);
  const scansOf = (repositoryId = id) =>
    db
      .select()
      .from(gitCryptoScans)
      .where(eq(gitCryptoScans.repositoryId, repositoryId))
      .orderBy(gitCryptoScans.createdAt);
  const findingsOf = async (pull: string, as: Person = alice) =>
    (await world.call("GET", `${pull}/findings`, { as })).body as {
      findings: Array<Record<string, any>>;
      tally: Record<string, number>;
    };
  const check = (runId: string, options: { now?: () => number } = {}) =>
    runStaticRun(runId, { env: world.env, readers: world.storage.readers, ...options });
  const scan = (scanId: string) =>
    runCryptoScan(scanId, { env: world.env, readers: world.storage.readers });
  const settings = (body: Record<string, unknown>) =>
    world.call("PATCH", `${repo}/review-settings`, { as: alice, body });

  /** A branch page whose newest version has been checked. */
  const checked = async (branch: string, files: Files) => {
    await push(branch, files);
    const pull = await pullOf(branch);
    const run = (await runsOf(pull.id)).at(-1)!;
    expect(await check(run.id)).toBe("done");
    return { pull, run };
  };

  describe("a version's run", () => {
    it("is queued by a push with review agents off, once for a push delivered twice", async () => {
      base({ "README.md": "# ciphers\n" });
      await push("feature", { "README.md": "# ciphers\n", "src/ecdh.ts": ECDH });
      const pull = await pullOf("feature");
      const runs = await runsOf(pull.id);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ status: "queued", versionNumber: 1, checkKinds: ["crypto"] });
      // No review agents: nothing was asked of a model.
      expect(
        await db.select().from(gitReviewRuns).where(eq(gitReviewRuns.pullRequestId, pull.id)),
      ).toEqual([]);
    });

    it("writes what the version introduces as `static:crypto` findings", async () => {
      base({ "src/keys.ts": RSA });
      const { pull, run } = await checked("feature", { "src/keys.ts": RSA, "src/ecdh.ts": ECDH });
      const { findings, tally } = await findingsOf(pull.path);
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        reviewerKind: "static:crypto",
        severity: "should_fix",
        status: "open",
        title: "ECDH key agreement with node:crypto",
        path: "src/ecdh.ts",
        startLine: 2,
        version: 1,
        // A finding's run is a review run's: a static run has no model and no row there.
        runId: null,
      });
      expect(findings[0]!["evidence"]).toEqual([
        { kind: "code", text: 'createECDH("prime256v1"', url: null },
      ]);
      expect(tally).toMatchObject({ found: 1, open: 1, mustFixOpen: 0 });
      // What the run kept: the seam the AI review point reads.
      const hits = await versionStaticCryptoHits(pull.id, 1);
      expect(hits!.runId).toBe(run.id);
      expect(hits!.hits.map((hit) => hit.asset.algorithm)).toEqual(["ECDH"]);
      expect(hits!.hits[0]!.fingerprint).toMatch(/^static:crypto:ca1_/);
      // Asked again, it is finished.
      expect(await check(run.id)).toBe("ignored");
    });

    it("marks fixed what the next version no longer has, and keeps what it still has", async () => {
      base({});
      const first = await checked("feature", { "src/keys.ts": RSA, "src/ecdh.ts": ECDH });
      const before = (await findingsOf(first.pull.path)).findings;
      expect(before.map((finding) => finding["path"]).sort()).toEqual([
        "src/ecdh.ts",
        "src/keys.ts",
      ]);
      await checked("feature", { "src/keys.ts": `// Kept.\n${RSA}` });
      const after = (await findingsOf(first.pull.path)).findings;
      const byPath = new Map(after.map((finding) => [finding["path"], finding]));
      expect(byPath.get("src/ecdh.ts")).toMatchObject({ status: "fixed", fixedInVersion: 2 });
      // The same finding, though its line moved: one row, seen again.
      expect(byPath.get("src/keys.ts")).toMatchObject({
        id: before.find((finding) => finding["path"] === "src/keys.ts")!["id"],
        status: "open",
        startLine: 3,
        lastSeenVersion: 2,
      });
    });

    it("leaves a person's dismissal alone when the finding is seen again", async () => {
      base({});
      const { pull } = await checked("feature", { "src/ecdh.ts": ECDH });
      const [finding] = (await findingsOf(pull.path)).findings;
      const dismissed = await world.call("PUT", `${pull.path}/findings/${finding!["id"]}/dismiss`, {
        as: bob,
        body: { reason: "A test fixture" },
      });
      expect(dismissed.status).toBe(200);
      await checked("feature", { "src/ecdh.ts": ECDH, "README.md": "more\n" });
      expect((await findingsOf(pull.path)).findings).toMatchObject([
        { id: finding!["id"], status: "dismissed", dismissalReason: "A test fixture" },
      ]);
    });

    it("raises at the repository's severity, and a must-fix holds the merge", async () => {
      expect(
        (await settings({ staticCheckOptions: { crypto: { newClassicalSeverity: "must-fix" } } }))
          .body.staticCheckOptions,
      ).toEqual({ crypto: { newClassicalSeverity: "must-fix" } });
      base({});
      const { pull } = await checked("feature", { "src/ecdh.ts": ECDH });
      const { findings, tally } = await findingsOf(pull.path);
      expect(findings.map((finding) => finding["severity"])).toEqual(["must_fix"]);
      expect(tally["mustFixOpen"]).toBe(1);
      await world.call("PUT", `${pull.path}/draft`, { as: alice, body: { draft: false } });
      const blockers = (await world.call("GET", pull.path, { as: alice })).body.mergeability
        .blockers as Array<{ code: string }>;
      expect(blockers.map((blocker) => blocker.code)).toContain("must_fix_findings");
    });

    it("refuses options a check does not take, and a check this server does not run", async () => {
      expect(
        (await settings({ staticCheckOptions: { crypto: { newClassicalSeverity: "blocker" } } }))
          .status,
      ).toBe(400);
      expect((await settings({ staticChecks: ["licenses"] })).status).toBe(400);
      expect((await settings({ reviewPointOptions: { general: { depth: 2 } } })).status).toBe(400);
      // Only an administrator changes them.
      expect(
        (
          await world.call("PATCH", `${repo}/review-settings`, {
            as: bob,
            body: { staticChecks: [] },
          })
        ).status,
      ).toBe(403);
    });

    it("runs nothing once the repository turns the check off", async () => {
      const off = await settings({ staticChecks: [] });
      expect(off.body).toMatchObject({ staticChecks: [], availableStaticChecks: ["crypto"] });
      base({});
      await push("feature", { "src/ecdh.ts": ECDH });
      expect(await runsOf((await pullOf("feature")).id)).toEqual([]);
      await push("main", { "src/ecdh.ts": ECDH });
      expect(await scansOf()).toEqual([]);
      expect((await world.call("POST", `${repo}/crypto/scan`, { as: alice })).status).toBe(422);
      // On again, and the next push is checked.
      expect((await settings({ staticChecks: ["crypto"] })).body.staticChecks).toEqual(["crypto"]);
      await push("feature", { "src/ecdh.ts": ECDH, "src/keys.ts": RSA });
      expect(await runsOf((await pullOf("feature")).id)).toHaveLength(1);
    });

    it("is on for a repository that never chose", async () => {
      expect(
        (await world.call("GET", `${repo}/review-settings`, { as: alice })).body,
      ).toMatchObject({
        reviewAgentsEnabled: false,
        staticChecks: ["crypto"],
        staticCheckOptions: { crypto: { newClassicalSeverity: "should-fix" } },
        reviewPointOptions: { crypto: { assessInventory: true } },
      });
    });

    it("keeps `static:` names the forge's own", async () => {
      base({});
      const { pull } = await checked("feature", { "src/ecdh.ts": ECDH });
      const report = await world.call("POST", `${pull.path}/findings`, {
        as: bob,
        body: {
          reviewerKind: "static:crypto",
          complete: true,
          findings: [{ severity: "note", title: "Mine" }],
        },
      });
      expect(report.status).toBe(422);
      const asked = await world.call("POST", `${pull.path}/review-runs`, {
        as: bob,
        body: { reviewerKinds: ["static:crypto"] },
      });
      expect(asked.status).toBe(422);
      // Nothing of the static check's was marked fixed by the refused report.
      expect((await findingsOf(pull.path)).findings).toMatchObject([{ status: "open" }]);
    });

    it("checks a fork's proposed branch, by the base repository's settings", async () => {
      base({});
      await settings({ staticCheckOptions: { crypto: { newClassicalSeverity: "note" } } });
      const name = `fork-${count}`;
      const fork = await world.call("POST", `${repo}/forks`, {
        as: carol,
        body: { owner: carol.username, name },
      });
      const forkId = fork.body.id as string;
      world.storage
        .repository(forkId)
        .branches.set("main", world.storage.repository(id).branches.get("main")!);
      await push("patch", { "src/ecdh.ts": ECDH }, { in: forkId });
      const proposed = await world.call("POST", `${repo}/branch-pages`, {
        as: carol,
        body: { head: "patch", headRepository: `${carol.username}/${name}` },
      });
      expect(proposed.status).toBe(200);
      const path = pagePath(repo, proposed.body.key as string);
      // The proposal queued the run of the version the fork already had.
      const [first] = await runsOf(proposed.body.id as string);
      expect(first).toMatchObject({ repositoryId: id, versionNumber: 1, status: "queued" });
      expect(await check(first!.id)).toBe("done");
      expect((await findingsOf(path, carol)).findings).toMatchObject([
        { reviewerKind: "static:crypto", severity: "note", path: "src/ecdh.ts" },
      ]);
      // And a push to the fork's branch queues the next.
      await push("patch", { "src/ecdh.ts": ECDH, "src/keys.ts": RSA }, { in: forkId });
      const runs = await runsOf(proposed.body.id as string);
      expect(runs.map((run) => run.versionNumber)).toEqual([1, 2]);
      expect(await check(runs[1]!.id)).toBe("done");
      expect((await findingsOf(path, carol)).findings).toHaveLength(2);
      // The fork's blobs are cached under the fork, not the base.
      const cached = await db
        .select({ repositoryId: gitCryptoBlobResults.repositoryId })
        .from(gitCryptoBlobResults)
        .where(eq(gitCryptoBlobResults.repositoryId, forkId));
      expect(cached.length).toBeGreaterThan(0);
    });

    it("skips a version a newer push overtook before it started", async () => {
      base({});
      await push("feature", { "src/ecdh.ts": ECDH });
      const pull = await pullOf("feature");
      // Queued and not yet picked up: the newer version's run replaces it.
      await push("feature", { "src/ecdh.ts": ECDH, "src/keys.ts": RSA });
      const runs = await runsOf(pull.id);
      expect(runs.map((run) => run.versionNumber)).toEqual([2]);
    });
  });

  describe("the queue", () => {
    const queue = () => {
      const sent: GitStaticMessage[] = [];
      const env = {
        ...world.env,
        STATIC: { send: async (message: GitStaticMessage) => void sent.push(message) },
      } as unknown as Env;
      return { env, sent };
    };
    const batch = (body: GitStaticMessage) => {
      const settled: string[] = [];
      return {
        settled,
        batch: {
          queue: "infrawrench-git-static",
          messages: [
            {
              id: "m1",
              attempts: 1,
              body,
              ack: () => void settled.push("ack"),
              retry: (options?: { delaySeconds?: number }) =>
                void settled.push(`retry ${options?.delaySeconds ?? 0}`),
            },
          ],
        } as never,
      };
    };
    it("runs a message's row and acknowledges it", async () => {
      base({});
      await push("feature", { "src/ecdh.ts": ECDH });
      const pull = await pullOf("feature");
      const [run] = await runsOf(pull.id);
      const one = batch({ type: "static-run", runId: run!.id });
      await settleStaticBatch(one.batch, world.env, { readers: world.storage.readers });
      expect(one.settled).toEqual(["ack"]);
      expect((await runsOf(pull.id))[0]).toMatchObject({ status: "done", attempts: 1 });
      expect((await findingsOf(pull.path)).findings).toHaveLength(1);
      // Delivered again: nothing left to do, and the message is not retried.
      const again = batch({ type: "static-run", runId: run!.id });
      await settleStaticBatch(again.batch, world.env, { readers: world.storage.readers });
      expect(again.settled).toEqual(["ack"]);
    });

    it("asks again later for a row somebody holds, and takes it over once the lease has passed", async () => {
      base({});
      await push("feature", { "src/ecdh.ts": ECDH });
      const pull = await pullOf("feature");
      const [run] = await runsOf(pull.id);
      const started = Date.now();
      expect(
        await claimStaticRun(run!.id, new Date(started), STATIC_LIMITS.leaseMs),
      ).not.toBeNull();
      const held = batch({ type: "static-run", runId: run!.id });
      await settleStaticBatch(held.batch, world.env, { readers: world.storage.readers });
      expect(held.settled).toEqual(["retry 120"]);
      expect((await runsOf(pull.id))[0]!.status).toBe("running");
      // Its holder died: past the lease another delivery finishes it.
      expect(await check(run!.id, { now: () => started + STATIC_LIMITS.leaseMs + 1_000 })).toBe(
        "done",
      );
      expect((await runsOf(pull.id))[0]).toMatchObject({ status: "done", attempts: 2 });
    });

    it("gives up on a run taken more often than one that works ever is", async () => {
      base({});
      await push("feature", { "src/ecdh.ts": ECDH });
      const pull = await pullOf("feature");
      const [run] = await runsOf(pull.id);
      await db
        .update(gitStaticRuns)
        .set({ attempts: STATIC_LIMITS.maxAttempts })
        .where(eq(gitStaticRuns.id, run!.id));
      expect(await check(run!.id)).toBe("failed");
      expect((await runsOf(pull.id))[0]).toMatchObject({
        status: "failed",
        error: "The checks did not finish after several tries",
      });
    });

    it("sweeps: sends what nothing picked up, runs it where there is no queue, fails what waited hours", async () => {
      base({});
      await push("feature", { "src/ecdh.ts": ECDH });
      await push("main", { "src/keys.ts": RSA });
      const pull = await pullOf("feature");
      const [run] = await runsOf(pull.id);
      const [queued] = await scansOf();
      const later = (ms: number) => () => Date.now() + ms;

      // Too soon: the message is still on its way.
      const { env, sent } = queue();
      expect(await sweepStatic(env, { readers: world.storage.readers })).toMatchObject({
        resent: 0,
        failed: 0,
      });
      // Two minutes on, both are sent again. Other suites' rows may be swept too.
      await sweepStatic(env, { readers: world.storage.readers, now: later(3 * 60_000) });
      expect(sent).toContainEqual({ type: "static-run", runId: run!.id });
      expect(sent).toContainEqual({ type: "crypto-scan", scanId: queued!.id });

      // A held row inside its lease is left to its holder.
      const now = Date.now();
      await claimStaticRun(run!.id, new Date(now + 3 * 60_000), STATIC_LIMITS.leaseMs);
      sent.length = 0;
      await sweepStatic(env, { readers: world.storage.readers, now: later(4 * 60_000) });
      expect(sent).not.toContainEqual({ type: "static-run", runId: run!.id });
      // Past it, the row is sent for another delivery to take over.
      await sweepStatic(env, {
        readers: world.storage.readers,
        now: later(4 * 60_000 + STATIC_LIMITS.leaseMs),
      });
      expect(sent).toContainEqual({ type: "static-run", runId: run!.id });

      // Hours on, what never finished is failed.
      await sweepStatic(env, { readers: world.storage.readers, now: later(4 * 60 * 60_000) });
      expect((await runsOf(pull.id))[0]).toMatchObject({
        status: "failed",
        error: "The checks were never finished",
      });
      expect((await scansOf())[0]).toMatchObject({
        status: "failed",
        error: "The scan was never finished",
      });
    });

    it("runs what is due itself where the queue is not bound", async () => {
      // Nothing else waiting, so the two this sweep may run itself are this test's.
      await db.delete(gitStaticRuns);
      await db.delete(gitCryptoScans);
      base({});
      await push("main", { "src/keys.ts": RSA });
      const [queued] = await scansOf();
      const swept = await sweepStatic(world.env, {
        readers: world.storage.readers,
        now: () => Date.now() + 3 * 60_000,
      });
      expect(swept).toMatchObject({ resent: 0, ran: 1 });
      expect((await scansOf())[0]).toMatchObject({ id: queued!.id, status: "done" });
    });
  });

  describe("the default branch's inventory", () => {
    const inventoried = async (files: Files) => {
      await push("main", files);
      const queued = (await scansOf()).filter((row) => row.status === "queued");
      expect(queued).toHaveLength(1);
      expect(await scan(queued[0]!.id)).toBe("done");
      return queued[0]!;
    };

    it("is scanned on a push to the default branch, once for a push delivered twice", async () => {
      const row = await inventoried({
        "src/keys.ts": RSA,
        "src/ecdh.ts": ECDH,
        "edge/tls.go": HYBRID,
        "node_modules/pkg/index.js": ECDH,
        "pnpm-lock.yaml": "lockfileVersion: 9\n",
        "logo.png": "not text",
      });
      const inventory = (await world.call("GET", `${repo}/crypto`)).body;
      expect(inventory).toMatchObject({
        defaultBranch: "main",
        scan: { id: row.id, status: "done", trigger: "push", filesScanned: 3, assetsCount: 3 },
        latestScan: null,
        counts: {
          total: 3,
          byStatus: { vulnerable: 2, hybrid: 1, pq: 0, "not-affected": 0, unknown: 0 },
          byPriority: { "1": 1, "2": 1, "3": 0, "4": 1 },
        },
        dismissedCount: 0,
        viewerCanWrite: false,
        timeline: { source: { name: "NIST IR 8547" } },
      });
      expect(inventory.timeline.milestones.map((each: { year: number }) => each.year)).toEqual([
        2030, 2035,
      ]);
      // What was left out is counted by reason, never silent.
      expect(inventory.scan.skippedCounts).toMatchObject({
        "excluded-directory": 1,
        lockfile: 1,
        unsupported: 1,
      });
      expect(inventory.scan.capsHit).toEqual([]);
      const assets = (await world.call("GET", `${repo}/crypto/assets`)).body;
      expect(
        assets.items.map((each: Record<string, unknown>) => [
          each["path"],
          each["line"],
          each["algorithm"],
          each["status"],
          each["source"],
        ]),
      ).toEqual([
        ["edge/tls.go", 3, "X25519MLKEM768", "hybrid", "static"],
        ["src/ecdh.ts", 2, "ECDH", "vulnerable", "static"],
        ["src/keys.ts", 2, "RSA", "vulnerable", "static"],
      ]);
      expect(assets.nextCursor).toBeNull();
      // Filters, and pages.
      expect(
        (await world.call("GET", `${repo}/crypto/assets?status=hybrid`)).body.items,
      ).toHaveLength(1);
      expect((await world.call("GET", `${repo}/crypto/assets?path=src/`)).body.items).toHaveLength(
        2,
      );
      const page = (await world.call("GET", `${repo}/crypto/assets?limit=2`)).body;
      expect(page.items).toHaveLength(2);
      expect(
        (await world.call("GET", `${repo}/crypto/assets?limit=2&cursor=${page.nextCursor}`)).body,
      ).toMatchObject({ items: [{ path: "src/keys.ts" }], nextCursor: null });
      // The seam the AI step reads.
      const seam = await defaultBranchCryptoInventory(id);
      expect(seam!.scan.id).toBe(row.id);
      expect(seam!.assets.map((each) => each.asset.location.kind)).toEqual([
        "file",
        "file",
        "file",
      ]);
    });

    it("rescans only the blobs a push changed, and replaces the inventory whole", async () => {
      const first = await inventoried({ "src/keys.ts": RSA, "src/ecdh.ts": ECDH });
      expect([...world.storage.cryptoScans].sort()).toEqual(["src/ecdh.ts", "src/keys.ts"]);
      world.storage.cryptoScans.length = 0;
      const second = await inventoried({ "src/keys.ts": RSA, "src/tls.go": HYBRID });
      expect(world.storage.cryptoScans).toEqual(["src/tls.go"]);
      // One finished scan, with its own assets: the older one went with its rows.
      expect((await scansOf()).map((row) => row.id)).toEqual([second.id]);
      expect(
        await db.select().from(gitCryptoAssets).where(eq(gitCryptoAssets.scanId, first.id)),
      ).toEqual([]);
      expect(
        (await world.call("GET", `${repo}/crypto/assets`)).body.items.map(
          (each: Record<string, unknown>) => each["path"],
        ),
      ).toEqual(["src/keys.ts", "src/tls.go"]);
    });

    it("takes a scan over once its lease has passed, and gives up after too many", async () => {
      await push("main", { "src/keys.ts": RSA });
      const [queued] = await scansOf();
      await db
        .update(gitCryptoScans)
        .set({
          status: "running",
          attempts: 1,
          leaseExpiresAt: new Date(Date.now() + INVENTORY_LIMITS.leaseMs),
        })
        .where(eq(gitCryptoScans.id, queued!.id));
      expect(await scan(queued!.id)).toBe("busy");
      await db
        .update(gitCryptoScans)
        .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
        .where(eq(gitCryptoScans.id, queued!.id));
      expect(await scan(queued!.id)).toBe("done");

      await push("main", { "src/ecdh.ts": ECDH });
      const next = (await scansOf()).find((row) => row.status === "queued")!;
      await db
        .update(gitCryptoScans)
        .set({ attempts: INVENTORY_LIMITS.maxAttempts })
        .where(eq(gitCryptoScans.id, next.id));
      expect(await scan(next.id)).toBe("failed");
      // A failed scan is told beside the inventory, which is still the last one that finished.
      const inventory = (await world.call("GET", `${repo}/crypto`)).body;
      expect(inventory.scan.id).toBe(queued!.id);
      expect(inventory.latestScan).toMatchObject({ id: next.id, status: "failed" });
    });

    it("lets someone with write dismiss and restore, and remembers a dismissal across scans", async () => {
      await inventoried({ "src/keys.ts": RSA, "src/ecdh.ts": ECDH });
      const [ecdh] = (await world.call("GET", `${repo}/crypto/assets?path=ecdh`)).body.items;
      const dismissal = { assetKey: ecdh.key, reason: "A test fixture" };
      // Reading is not enough, and neither is being nobody.
      expect(
        (await world.call("POST", `${repo}/crypto/dismissals`, { as: carol, body: dismissal }))
          .status,
      ).toBe(403);
      expect(
        (await world.call("POST", `${repo}/crypto/dismissals`, { body: dismissal })).status,
      ).toBe(401);
      expect(
        (
          await world.call("POST", `${repo}/crypto/dismissals`, {
            as: bob,
            body: { assetKey: "ca1_nothing" },
          })
        ).status,
      ).toBe(404);
      // A token that may only read does not dismiss.
      expect(
        (
          await world.call("POST", `${repo}/crypto/dismissals`, {
            as: bob,
            scopes: ["repo:read"],
            body: dismissal,
          })
        ).status,
      ).toBe(403);
      expect(
        (await world.call("POST", `${repo}/crypto/dismissals`, { as: bob, body: dismissal }))
          .status,
      ).toBe(200);
      expect((await world.call("GET", `${repo}/crypto`, { as: bob })).body).toMatchObject({
        counts: { total: 1, byStatus: { vulnerable: 1 } },
        dismissedCount: 1,
        viewerCanWrite: true,
      });
      expect(
        (await world.call("GET", `${repo}/crypto/assets`)).body.items.map(
          (each: Record<string, unknown>) => each["path"],
        ),
      ).toEqual(["src/keys.ts"]);
      expect(
        (await world.call("GET", `${repo}/crypto/assets?view=dismissed`)).body.items,
      ).toMatchObject([
        {
          path: "src/ecdh.ts",
          dismissal: { reason: "A test fixture", by: { username: bob.username } },
        },
      ]);
      // The CBOM is of what nobody dismissed.
      const bom = (await world.call("GET", `${repo}/crypto/cbom`)).body;
      expect(bom).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.7" });
      const text = JSON.stringify(bom);
      expect(text).toContain("src/keys.ts");
      expect(text).not.toContain("src/ecdh.ts");
      // The line moved and the file was scanned again: still dismissed.
      await inventoried({ "src/keys.ts": RSA, "src/ecdh.ts": `// Moved.\n${ECDH}` });
      expect((await world.call("GET", `${repo}/crypto`)).body.dismissedCount).toBe(1);
      // Restored, it counts again.
      expect(
        (await world.call("DELETE", `${repo}/crypto/dismissals/${ecdh.key}`, { as: carol })).status,
      ).toBe(403);
      expect(
        (await world.call("DELETE", `${repo}/crypto/dismissals/${ecdh.key}`, { as: bob })).status,
      ).toBe(200);
      expect((await world.call("GET", `${repo}/crypto`)).body).toMatchObject({
        counts: { total: 2 },
        dismissedCount: 0,
      });
    });

    it("scans now for someone with write, and answers the scan already waiting", async () => {
      await push("main", { "src/keys.ts": RSA });
      const [waiting] = await scansOf();
      expect((await world.call("POST", `${repo}/crypto/scan`, { as: carol })).status).toBe(403);
      // The push's scan is still queued: asking again is asking for that one.
      expect((await world.call("POST", `${repo}/crypto/scan`, { as: bob })).body).toMatchObject({
        id: waiting!.id,
        status: "queued",
      });
      expect(await scan(waiting!.id)).toBe("done");
      const asked = await world.call("POST", `${repo}/crypto/scan`, { as: bob });
      expect(asked.body).toMatchObject({ status: "queued", trigger: "manual" });
      expect(asked.body.id).not.toBe(waiting!.id);
      expect((await world.call("GET", `${repo}/crypto`)).body.latestScan).toMatchObject({
        id: asked.body.id,
        status: "queued",
      });
      expect(await scan(asked.body.id)).toBe("done");
      expect((await world.call("GET", `${repo}/crypto`)).body).toMatchObject({
        scan: { id: asked.body.id },
        latestScan: null,
      });
    });

    it("answers a CBOM only once there is a scan", async () => {
      expect((await world.call("GET", `${repo}/crypto/cbom`)).status).toBe(422);
      expect((await world.call("GET", `${repo}/crypto`)).body).toMatchObject({
        scan: null,
        counts: { total: 0 },
      });
      expect((await world.call("GET", `${repo}/crypto/assets`)).body).toEqual({
        items: [],
        nextCursor: null,
      });
    });
  });

  describe("who can see an inventory", () => {
    it("answers a private repository's exactly as a missing one, on every route", async () => {
      const name = `sealed-${count}`;
      const made = await world.repository(alice, organization.slug, name, "private");
      id = made.id;
      repo = made.path;
      await push("main", { "src/keys.ts": RSA });
      const [queued] = await scansOf(made.id);
      expect(await scan(queued!.id)).toBe("done");
      const [asset] = (await world.call("GET", `${made.path}/crypto/assets`, { as: alice })).body
        .items;
      expect(asset.path).toBe("src/keys.ts");

      const missing = `/api/repos/${organization.slug}/no-such-${count}`;
      const routes: Array<[string, string, unknown?]> = [
        ["GET", "/crypto"],
        ["GET", "/crypto/assets"],
        ["GET", "/crypto/cbom"],
        ["POST", "/crypto/scan"],
        ["POST", "/crypto/assessments"],
        ["POST", "/crypto/dismissals", { assetKey: asset.key }],
        ["DELETE", `/crypto/dismissals/${asset.key}`],
      ];
      for (const who of [carol, undefined]) {
        for (const [method, route, body] of routes) {
          const options = { ...(who ? { as: who } : {}), ...(body ? { body } : {}) };
          const there = await world.call(method, `${made.path}${route}`, options);
          const gone = await world.call(method, `${missing}${route}`, options);
          expect([method, route, there.status]).toEqual([method, route, gone.status]);
          expect(there.status === 404 || there.status === 401).toBe(true);
          expect(JSON.stringify(there.body)).toBe(JSON.stringify(gone.body));
          expect(JSON.stringify(there.body)).not.toContain("keys.ts");
        }
      }
      // Nothing a stranger asked changed anything.
      expect((await world.call("GET", `${made.path}/crypto`, { as: alice })).body).toMatchObject({
        counts: { total: 1 },
        dismissedCount: 0,
      });
      // A CI job's token for the repository does not reach the inventory either.
      const job = await world.call("GET", `${made.path}/crypto`, {
        job: { repositoryId: made.id, write: false },
      });
      expect(job.status).not.toBe(200);
    });

    it("lists a namespace's repositories only to someone signed in, and only the ones they can read", async () => {
      const open = `open-${count}`;
      const sealed = `sealed-list-${count}`;
      const shown = await world.repository(alice, organization.slug, open);
      const hidden = await world.repository(alice, organization.slug, sealed, "private");
      for (const made of [shown, hidden]) {
        id = made.id;
        await push("main", { "src/keys.ts": RSA }, { in: made.id });
        const [queued] = await scansOf(made.id);
        expect(await scan(queued!.id)).toBe("done");
      }
      const list = `/api/namespaces/${organization.slug}/crypto?limit=100`;
      expect((await world.call("GET", list)).status).toBe(401);
      const names = async (as: Person) =>
        (await world.call("GET", list, { as })).body.items.map(
          (each: { repository: { name: string } }) => each.repository.name,
        ) as string[];
      const mine = await names(alice);
      expect(mine).toContain(open);
      expect(mine).toContain(sealed);
      const theirs = await world.call("GET", list, { as: carol });
      const seen = theirs.body.items.map(
        (each: { repository: { name: string } }) => each.repository.name,
      ) as string[];
      expect(seen).toContain(open);
      expect(seen).not.toContain(sealed);
      // Nothing about the hidden one: not its name, and no count that includes it.
      expect(JSON.stringify(theirs.body)).not.toContain(sealed);
      expect(Object.keys(theirs.body).sort()).toEqual(["items", "nextCursor"]);
      expect(
        theirs.body.items.find(
          (each: { repository: { name: string } }) => each.repository.name === open,
        ),
      ).toMatchObject({
        counts: { total: 1, byStatus: { vulnerable: 1 } },
        scan: { status: "done" },
      });
      expect(
        (await world.call("GET", `/api/namespaces/no-such-${count}/crypto`, { as: carol })).status,
      ).toBe(404);
    });
  });
});
