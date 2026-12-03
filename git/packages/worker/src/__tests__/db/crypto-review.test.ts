/**
 * The AI half of the forge's cryptography work against a real Postgres: the
 * `crypto` review point (asked only when a version touches cryptography, its
 * tools writing findings of its own and never a static one, a quote checked
 * against its line before a missed use is recorded), each point's options
 * decoded from the repository's settings, and the inventory's assessments
 * (queued after a scan while review agents are on, kept apart from the
 * assets, masked, carried to the next scan, never by itself for a fork).
 *
 * Nothing here reaches a model or any other service: the model is a script
 * and the scanner is client-core's, over a reader of maps.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  gitCryptoAssessmentRuns,
  gitCryptoAssessments,
  gitCryptoScans,
  gitReviewRuns,
  gitStaticRuns,
  organizations,
  workflowAiUsage,
} from "@infrawrench/server-core/db/schema";
import { db } from "../../db/client";
import type { GitPushEvent, GitReviewMessage } from "../../env";
import { handlePush } from "../../events/consumer";
import { REVIEW_AGENTS_OFF, runCryptoAssessment } from "../../review/crypto-assessment";
import type { ReviewModel } from "../../review/model";
import { STATIC_RESULT_WAIT } from "../../review/points/crypto";
import { sweepReviewRuns } from "../../review/queue";
import { SPEND_CAP_REACHED, reviewUsageSource, runReview } from "../../review/runner";
import { versionStaticCryptoHits } from "../../static-checks/crypto-results";
import { runStaticMessage } from "../../static-checks/queue";
import { runStaticRun } from "../../static-checks/runner";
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
/** A use the scanner cannot see: the algorithm comes from the environment. */
const WRAPPED =
  'import { makeSigner } from "./signer";\nexport const signer = makeSigner(process.env.SIGNING_ALGORITHM);\n';
const WRAPPED_LINE = "export const signer = makeSigner(process.env.SIGNING_ALGORITHM);";

type Files = Record<string, string>;
type Call = { readonly name: string; readonly input: Record<string, unknown> };
type Turn = readonly Call[] | "end" | Error;

/** A model that plays a script: each turn is tool calls to make, the end, or a failure. */
const scripted = (turns: readonly Turn[]) => {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  let at = 0;
  const model: ReviewModel = {
    create: async (params) => {
      requests.push(structuredClone(params));
      const turn = turns[at++] ?? "end";
      if (turn instanceof Error) throw turn;
      const calls = turn === "end" ? [] : turn;
      return {
        id: `msg_${at}`,
        type: "message",
        role: "assistant",
        model: params.model,
        content: [
          { type: "text", text: "Looking.", citations: null },
          ...calls.map((call, index) => ({
            type: "tool_use" as const,
            id: `toolu_${at}_${index}`,
            name: call.name,
            input: call.input,
          })),
        ],
        stop_reason: calls.length > 0 ? "tool_use" : "end_turn",
        stop_sequence: null,
        usage: {
          input_tokens: 1000,
          output_tokens: 200,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 500,
        },
      } as unknown as Anthropic.Message;
    },
  };
  /** What the tools answered, in order, as the model was shown them. */
  const toolResults = (): string[] =>
    (requests.at(-1)?.messages ?? []).flatMap((message) =>
      message.role === "user" && Array.isArray(message.content)
        ? message.content.flatMap((block) =>
            block.type === "tool_result" && typeof block.content === "string"
              ? [block.content]
              : [],
          )
        : [],
    );
  return { model, requests, toolResults };
};

const ASSESSMENT = {
  verdict: "real",
  protects: "session keys between services",
  lifetime: "long",
  configuration: "hard-coded",
  summary: "The curve is passed as a literal where the key agreement is set up.",
  migration_step: "Move the key agreement to a hybrid of X25519 and ML-KEM-768.",
};

describe.skipIf(!configured)("AI cryptography analysis, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person, carol: Person;
  let organization: { id: string; slug: string };
  let repo: string;
  let id: string;
  let count = 0;
  const waited = { ...STATIC_RESULT_WAIT };

  beforeAll(async () => {
    // Enough for the forge to say Claude is configured. Nothing calls it: the model is a script.
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "test-account");
    vi.stubEnv("AI_GATEWAY_ID", "test-gateway");
    vi.stubEnv("AI_GATEWAY_TOKEN", "test-gateway-token");
    // A static run that is not there is not waited for.
    STATIC_RESULT_WAIT.tries = 0;
    world = makeWorld();
    [alice, bob, carol] = (await Promise.all(
      ["alice", "bob", "carol"].map((name) => world.person(name)),
    )) as [Person, Person, Person];
    organization = await world.organization("quantum", {
      paid: true,
      members: [[alice, "owner"]],
    });
  });
  afterAll(async () => {
    Object.assign(STATIC_RESULT_WAIT, waited);
    vi.unstubAllEnvs();
    await world?.cleanup();
  });
  beforeEach(async () => {
    const made = await world.repository(alice, organization.slug, `quantum-${++count}`);
    repo = made.path;
    id = made.id;
    // Bob writes; Carol only reads (the repository is public).
    await world.call("PUT", `${repo}/collaborators/${bob.username}`, {
      as: alice,
      body: { role: "write" },
    });
    await db
      .update(organizations)
      .set({ chatMonthlyCapMicros: null })
      .where(eq(organizations.id, organization.id));
  });

  const settings = (body: Record<string, unknown>, path = repo) =>
    world.call("PATCH", `${path}/review-settings`, { as: alice, body });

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
  const findingsOf = async (pull: string) =>
    (await world.call("GET", `${pull}/findings`, { as: alice })).body.findings as Array<
      Record<string, any>
    >;
  const reviewRunsOf = (pullRequestId: string) =>
    db
      .select()
      .from(gitReviewRuns)
      .where(eq(gitReviewRuns.pullRequestId, pullRequestId))
      .orderBy(gitReviewRuns.createdAt);
  const review = (runId: string, model: ReviewModel) =>
    runReview(runId, {
      env: world.env,
      readers: world.storage.readers,
      model: () => model,
      configured: true,
    });

  /**
   * A branch page with the `crypto` reviewer on, its newest version's static
   * check run (unless the check is off), and the review run its push queued.
   */
  const proposed = async (files: Files, options: { check?: boolean } = {}) => {
    await settings({ reviewAgentsEnabled: true, reviewerKinds: ["crypto"] });
    await push("feature", files);
    const pull = await pullOf("feature");
    await world.call("PUT", `${pull.path}/draft`, { as: alice, body: { draft: false } });
    if (options.check !== false) {
      const [staticRun] = await db
        .select()
        .from(gitStaticRuns)
        .where(eq(gitStaticRuns.pullRequestId, pull.id));
      expect(
        await runStaticRun(staticRun!.id, { env: world.env, readers: world.storage.readers }),
      ).toBe("done");
    }
    const [run] = await reviewRunsOf(pull.id);
    return { pull, run: run! };
  };

  describe("the crypto review point", () => {
    it("assesses the static hits and records missed uses, as findings of its own beside the static ones", async () => {
      base({ "README.md": "# quantum\n" });
      const { pull, run } = await proposed({
        "README.md": "# quantum\n",
        "src/ecdh.ts": ECDH,
        "src/signing.ts": WRAPPED,
      });
      const [staticBefore] = await findingsOf(pull.path);
      expect(staticBefore).toMatchObject({ reviewerKind: "static:crypto", status: "open" });
      const hits = await versionStaticCryptoHits(pull.id, 1);
      const fingerprint = hits!.hits[0]!.fingerprint;

      const script = scripted([
        [
          { name: "read_static_results", input: {} },
          { name: "read_crypto_inventory", input: {} },
        ],
        [
          {
            name: "assess_static_hit",
            input: { fingerprint, severity: "should_fix", ...ASSESSMENT },
          },
          // Not one of this version's hits.
          {
            name: "assess_static_hit",
            input: { fingerprint: "static:crypto:ca1_nothere", severity: "note", ...ASSESSMENT },
          },
          // The shared tool this point is not given.
          {
            name: "report_finding",
            input: { severity: "must_fix", title: "Unchecked", body: "Anything." },
          },
        ],
        [
          // The text is not on that line: nothing is recorded.
          {
            name: "report_missed_use",
            input: {
              path: "src/signing.ts",
              line: 1,
              quote: WRAPPED_LINE,
              algorithm: "RSA",
              usage: "signature",
              severity: "should_fix",
              title: "Signing algorithm read from the environment",
            },
          },
          {
            name: "report_missed_use",
            input: {
              path: "src/signing.ts",
              line: 2,
              quote: "makeSigner(process.env.SIGNING_ALGORITHM)",
              algorithm: "RSA",
              usage: "signature",
              severity: "should_fix",
              title: "Signing algorithm read from the environment",
              body: "The signer takes whatever the environment names.",
              migration_step: "Refuse a classical algorithm once ML-DSA is offered.",
            },
          },
          // A file this version does not change.
          {
            name: "report_missed_use",
            input: {
              path: "README.md",
              line: 1,
              quote: "# quantum",
              algorithm: "RSA",
              usage: "signature",
              severity: "note",
              title: "Not in the change",
            },
          },
          // A line the static check already has.
          {
            name: "report_missed_use",
            input: {
              path: "src/ecdh.ts",
              line: 2,
              quote: 'createECDH("prime256v1")',
              algorithm: "ECDH",
              usage: "key-exchange",
              severity: "note",
              title: "Already found",
            },
          },
        ],
        "end",
      ]);
      expect(await review(run.id, script.model)).toBe("done");

      // What the model was handed: the crypto point's tools, and no way to write an unchecked finding.
      const names = script.requests[0]!.tools!.map((tool) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "read_static_results",
          "read_crypto_inventory",
          "assess_static_hit",
          "report_missed_use",
          "recheck_finding",
        ]),
      );
      expect(names).not.toContain("report_finding");
      expect(script.requests[0]!.system).toMatchObject([
        { text: expect.stringContaining("Your part: the public-key cryptography") },
      ]);

      const results = script.toolResults();
      expect(results[0]).toContain(fingerprint);
      expect(results[0]).toContain("src/ecdh.ts, ECDH");
      expect(results[1]).toContain("no cryptography inventory yet");
      expect(results[2]).toMatch(/^Recorded as /);
      expect(results[3]).toContain("not the fingerprint of one of this version's static hits");
      expect(results[4]).toBe("There is no tool called report_finding");
      expect(results[5]).toContain("is not on line 1 of src/signing.ts");
      expect(results[5]).toContain("Nothing was recorded");
      expect(results[6]).toMatch(/^Recorded as /);
      expect(results[7]).toContain("does not change that file");
      expect(results[8]).toContain(`already has that line as ${fingerprint}`);

      const findings = await findingsOf(pull.path);
      const own = findings.filter((finding) => finding["reviewerKind"] === "crypto");
      expect(own).toHaveLength(2);
      const assessment = own.find((finding) => finding["path"] === "src/ecdh.ts")!;
      expect(assessment).toMatchObject({
        severity: "should_fix",
        status: "open",
        startLine: 2,
        title: "ECDH P-256 key exchange: in use",
        runId: run.id,
      });
      expect(assessment["body"]).toContain("Protects: session keys between services");
      expect(assessment["body"]).toContain("**Migration:** Move the key agreement");
      expect(assessment["body"]).toContain(`\`${fingerprint}\``);
      // It cites the static finding by its fingerprint, and is not filed under it.
      expect(assessment["evidence"]).toEqual([
        { kind: "reference", text: `Static finding ${fingerprint}`, url: null },
        { kind: "code", text: 'createECDH("prime256v1"', url: null },
      ]);
      const missed = own.find((finding) => finding["path"] === "src/signing.ts")!;
      expect(missed).toMatchObject({ severity: "should_fix", startLine: 2 });
      expect(missed["body"]).toContain("Confidence: possible");
      expect(missed["body"]).toContain("found by a model");
      expect(missed["evidence"]).toEqual([
        { kind: "code", text: "makeSigner(process.env.SIGNING_ALGORITHM)", url: null },
      ]);

      // The static finding is exactly what it was.
      const staticAfter = findings.filter((finding) => finding["reviewerKind"] === "static:crypto");
      expect(staticAfter).toEqual([staticBefore]);
    });

    it("records an assessment of a test fixture as a note, and cannot fix or dismiss a static finding", async () => {
      base({});
      const { pull, run } = await proposed({ "test/fixtures/ecdh.ts": ECDH });
      const [staticBefore] = await findingsOf(pull.path);
      const fingerprint = (await versionStaticCryptoHits(pull.id, 1))!.hits[0]!.fingerprint;
      const script = scripted([
        [
          {
            name: "assess_static_hit",
            input: {
              fingerprint,
              // Asked for more than a fixture is worth.
              severity: "must_fix",
              ...ASSESSMENT,
              verdict: "test",
              // What a model might copy out of the file it read.
              summary: 'A fixture. The test sets API_TOKEN="hunter2-value" beside it.',
              migration_step: "",
            },
          },
          // A static finding is not this reviewer's to recheck.
          {
            name: "recheck_finding",
            input: { finding_id: staticBefore!["id"], verdict: "fixed" },
          },
          { name: "assess_static_hit", input: { fingerprint, severity: "note", verdict: "fine" } },
        ],
        "end",
      ]);
      expect(await review(run.id, script.model)).toBe("done");
      const results = script.toolResults();
      expect(results[0]).toMatch(/^Recorded as /);
      expect(results[1]).toBe("That is not one of your findings on this branch");
      expect(results[2]).toContain("`verdict` must be one of real, test, doc, vendored, unclear");

      const findings = await findingsOf(pull.path);
      const own = findings.filter((finding) => finding["reviewerKind"] === "crypto");
      expect(own).toHaveLength(1);
      expect(own[0]).toMatchObject({
        severity: "note",
        title: "ECDH P-256 key exchange: test fixture",
      });
      // Masked on its way in.
      expect(JSON.stringify(own)).not.toContain("hunter2-value");
      // "Test fixture" is said beside the static finding, which is still there and still open.
      expect(findings.filter((finding) => finding["reviewerKind"] === "static:crypto")).toEqual([
        staticBefore,
      ]);
    });

    it("is not asked about a version that touches nothing the scanner reads", async () => {
      base({});
      const { pull, run } = await proposed({ "logo.png": "not text" });
      const script = scripted([[{ name: "read_static_results", input: {} }], "end"]);
      expect(await review(run.id, script.model)).toBe("done");
      expect(script.requests).toEqual([]);
      expect(await findingsOf(pull.path)).toEqual([]);
      const [row] = await reviewRunsOf(pull.id);
      expect(row).toMatchObject({ status: "done", error: null, costMicros: 0 });
    });

    it("is asked about a changed file the scanner reads even when the static check found nothing or is off", async () => {
      base({});
      // The check ran and found nothing, but the version changes a file it reads.
      const first = await proposed({ "src/signing.ts": WRAPPED });
      const none = scripted([[{ name: "read_static_results", input: {} }], "end"]);
      expect(await review(first.run.id, none.model)).toBe("done");
      expect(none.requests.length).toBe(2);
      expect(none.toolResults()[0]).toContain("found no cryptography that this version introduces");

      // The check off: no static run to read, so the storage is asked what changed.
      await settings({ staticChecks: [] });
      await push("feature", { "src/signing.ts": WRAPPED, "src/ecdh.ts": ECDH });
      const second = (await reviewRunsOf(first.pull.id)).at(-1)!;
      const off = scripted([
        [
          { name: "read_static_results", input: {} },
          {
            name: "report_missed_use",
            input: {
              path: "src/ecdh.ts",
              line: 2,
              quote: 'createECDH("prime256v1")',
              algorithm: "ECDH",
              usage: "key-exchange",
              severity: "should_fix",
              title: "ECDH key agreement",
            },
          },
        ],
        "end",
      ]);
      expect(await review(second.id, off.model)).toBe("done");
      expect(off.toolResults()[0]).toContain("has not reported on this version");
      expect(off.toolResults()[1]).toMatch(/^Recorded as /);
      // Under its own name, with no static finding written for it.
      expect((await findingsOf(first.pull.path)).map((finding) => finding["reviewerKind"])).toEqual(
        ["crypto"],
      );
    });

    it("is never queued by a push to a fork's branch", async () => {
      base({});
      await settings({ reviewAgentsEnabled: true, reviewerKinds: ["crypto"] });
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
      const page = await world.call("POST", `${repo}/branch-pages`, {
        as: carol,
        body: { head: "patch", headRepository: `${carol.username}/${name}` },
      });
      expect(page.status).toBe(200);
      await push("patch", { "src/ecdh.ts": ECDH, "src/keys.ts": RSA }, { in: forkId });
      // The static check is queued for the fork's page; no model is.
      expect(
        (
          await db
            .select()
            .from(gitStaticRuns)
            .where(eq(gitStaticRuns.pullRequestId, page.body.id as string))
        ).length,
      ).toBeGreaterThan(0);
      expect(await reviewRunsOf(page.body.id as string)).toEqual([]);
    });
  });

  describe("a review point's options", () => {
    it("are decoded with the point's Schema over its defaults, and refused when it does not take them", async () => {
      const fresh = await world.call("GET", `${repo}/review-settings`, { as: alice });
      expect(fresh.body.availableReviewerKinds).toContain("crypto");
      // Only a point that takes options has any.
      expect(fresh.body.reviewPointOptions).toEqual({ crypto: { assessInventory: true } });
      const off = await settings({ reviewPointOptions: { crypto: { assessInventory: false } } });
      expect(off.status).toBe(200);
      expect(off.body.reviewPointOptions).toEqual({ crypto: { assessInventory: false } });
      // `{}` is the defaults again.
      expect(
        (await settings({ reviewPointOptions: { crypto: {} } })).body.reviewPointOptions,
      ).toEqual({ crypto: { assessInventory: true } });
      for (const refused of [
        { crypto: { assessInventory: "no" } },
        { crypto: [] },
        { general: { depth: 2 } },
        { "static:crypto": {} },
      ]) {
        expect((await settings({ reviewPointOptions: refused })).status).toBe(400);
      }
    });
  });

  describe("the inventory's assessments", () => {
    const assessmentRunsOf = (repositoryId = id) =>
      db
        .select()
        .from(gitCryptoAssessmentRuns)
        .where(eq(gitCryptoAssessmentRuns.repositoryId, repositoryId))
        .orderBy(gitCryptoAssessmentRuns.createdAt);
    const assess = (runId: string, model: ReviewModel, options: Record<string, unknown> = {}) =>
      runCryptoAssessment(runId, {
        env: world.env,
        readers: world.storage.readers,
        model: () => model,
        configured: true,
        ...options,
      });
    /** Push to the default branch and run the scan the push queued, as the static queue does. */
    const inventoried = async (files: Files, options: { in?: string } = {}) => {
      const repositoryId = options.in ?? id;
      await push("main", files, options);
      const [queued] = (
        await db.select().from(gitCryptoScans).where(eq(gitCryptoScans.repositoryId, repositoryId))
      ).filter((row) => row.status === "queued");
      expect(
        await runStaticMessage(
          world.env,
          { type: "crypto-scan", scanId: queued!.id },
          {
            readers: world.storage.readers,
          },
        ),
      ).toBe("done");
      return queued!;
    };
    const record = (group: string, extra: Record<string, unknown> = {}): Call => ({
      name: "record_assessment",
      input: { group, ...ASSESSMENT, ...extra },
    });
    const assetsOf = async (path = repo) =>
      (await world.call("GET", `${path}/crypto/assets?view=all`, { as: alice })).body
        .items as Array<Record<string, any>>;

    it("follow a finished scan while review agents are on, beside the assets and never in their place", async () => {
      await settings({ reviewAgentsEnabled: true });
      const sent: GitReviewMessage[] = [];
      const env = {
        ...world.env,
        REVIEWS: { send: async (m: GitReviewMessage) => void sent.push(m) },
      };
      await push("main", { "src/keys.ts": RSA, "src/ecdh.ts": ECDH, "edge/tls.go": HYBRID });
      const [scan] = await db
        .select()
        .from(gitCryptoScans)
        .where(eq(gitCryptoScans.repositoryId, id));
      expect(
        await runStaticMessage(
          env as never,
          { type: "crypto-scan", scanId: scan!.id },
          {
            readers: world.storage.readers,
          },
        ),
      ).toBe("done");
      const [run] = await assessmentRunsOf();
      expect(run).toMatchObject({ status: "queued", trigger: "scan", requestedByUserId: null });
      // On the review queue, where a model is waited for; never the static one.
      expect(sent).toEqual([{ type: "crypto-assessment", runId: run!.id }]);

      const script = scripted([
        [
          { name: "read_file", input: { path: "src/ecdh.ts" } },
          record("g1"),
          record("g9"),
          record("g2", { verdict: "nonsense" }),
        ],
        [
          record("g2", {
            verdict: "test",
            summary: 'A fixture, loaded beside API_TOKEN="hunter2-value" in the test setup.',
            migration_step: "",
          }),
        ],
        "end",
      ]);
      expect(await assess(run!.id, script.model)).toBe("done");

      // The model was shown the two groups worth migrating, most urgent first, and not the hybrid.
      const brief = script.requests[0]!.messages[0]!.content as string;
      expect(brief).toContain("g1: src/ecdh.ts, ECDH P-256, key-exchange");
      expect(brief).toContain("g2: src/keys.ts, RSA-2048");
      expect(brief).not.toContain("edge/tls.go");
      // Three tools: two that read, one that records an assessment. None touches an asset.
      expect(script.requests[0]!.tools!.map((tool) => tool.name)).toEqual([
        "read_file",
        "list_directory",
        "record_assessment",
      ]);
      const results = script.toolResults();
      expect(results[0]).toContain("createECDH");
      expect(results[1]).toBe("Recorded for 1 hit in src/ecdh.ts.");
      expect(results[2]).toContain("There is no group `g9`");
      expect(results[3]).toContain("`verdict` must be one of");
      expect(results[4]).toBe("Recorded for 1 hit in src/keys.ts.");

      const inventory = (await world.call("GET", `${repo}/crypto`, { as: bob })).body;
      expect(inventory.assessment).toMatchObject({
        available: true,
        unavailableReason: null,
        assessedCount: 2,
        latestRun: {
          id: run!.id,
          status: "done",
          trigger: "scan",
          groupsCount: 2,
          assessedCount: 2,
          groupsLeft: 0,
          model: "claude-opus-5-5",
          error: null,
        },
      });
      expect(inventory.assessment.latestRun.costMicros).toBeGreaterThan(0);
      // A use a model calls a test fixture is still counted, still listed and still in the CBOM.
      expect(inventory.counts).toMatchObject({
        total: 3,
        byStatus: { vulnerable: 2, hybrid: 1 },
      });
      const assets = await assetsOf();
      const byPath = new Map(assets.map((asset) => [asset["path"], asset]));
      expect(byPath.get("src/ecdh.ts")).toMatchObject({
        source: "static",
        status: "vulnerable",
        assessment: {
          source: "ai",
          verdict: "real",
          group: "src/ecdh.ts (ECDH P-256, key-exchange)",
          model: "claude-opus-5-5",
          migrationStep: ASSESSMENT.migration_step,
        },
      });
      expect(byPath.get("src/ecdh.ts")!["assessment"]["summary"]).toContain(
        "Protects: session keys between services. Needed for: years. Algorithm: written into the code.",
      );
      expect(byPath.get("src/keys.ts")).toMatchObject({
        source: "static",
        status: "vulnerable",
        dismissal: null,
        assessment: { source: "ai", verdict: "test", migrationStep: null },
      });
      expect(byPath.get("edge/tls.go")).toMatchObject({ status: "hybrid", assessment: null });
      const cbom = (await world.call("GET", `${repo}/crypto/cbom`, { as: alice })).body;
      expect(JSON.stringify(cbom)).toContain("src/keys.ts");
      // Masked on its way in.
      const stored = await db
        .select()
        .from(gitCryptoAssessments)
        .where(eq(gitCryptoAssessments.repositoryId, id));
      expect(stored).toHaveLength(2);
      expect(JSON.stringify(stored)).not.toContain("hunter2-value");
      // Billed to the organisation's pool, under the repository's review source.
      const usage = await db
        .select()
        .from(workflowAiUsage)
        .where(eq(workflowAiUsage.runId, run!.id));
      expect(usage).toMatchObject([
        { organizationId: organization.id, workflowId: reviewUsageSource(id) },
      ]);
      // Delivered again, it is finished.
      expect(await assess(run!.id, script.model)).toBe("ignored");
    });

    it("are carried to the next scan, which asks only about what is new", async () => {
      await settings({ reviewAgentsEnabled: true });
      await inventoried({ "src/ecdh.ts": ECDH });
      const [first] = await assessmentRunsOf();
      expect(await assess(first!.id, scripted([[record("g1")], "end"]).model)).toBe("done");

      // A push that changes nothing about the asset: its assessment comes with it, and no model is asked.
      await inventoried({ "src/ecdh.ts": ECDH, "docs/notes.md": "# Notes\n" });
      expect(await assessmentRunsOf()).toHaveLength(1);
      expect((await assetsOf())[0]).toMatchObject({
        path: "src/ecdh.ts",
        assessment: { source: "ai", verdict: "real" },
      });

      // A push that adds a use: one run, shown only the new group.
      await inventoried({ "src/ecdh.ts": ECDH, "src/keys.ts": RSA });
      const runs = await assessmentRunsOf();
      expect(runs).toHaveLength(2);
      const script = scripted([[record("g1", { verdict: "vendored" })], "end"]);
      expect(await assess(runs[1]!.id, script.model)).toBe("done");
      const brief = script.requests[0]!.messages[0]!.content as string;
      expect(brief).toContain("src/keys.ts");
      expect(brief).not.toContain("src/ecdh.ts");
      const byPath = new Map((await assetsOf()).map((asset) => [asset["path"], asset]));
      expect(byPath.get("src/ecdh.ts")!["assessment"]).toMatchObject({ verdict: "real" });
      expect(byPath.get("src/keys.ts")!["assessment"]).toMatchObject({ verdict: "vendored" });
      expect((await world.call("GET", `${repo}/crypto`)).body.assessment.assessedCount).toBe(2);
    });

    it("are not queued with review agents off or the option off, and a person with write asks", async () => {
      // Review agents off: nothing after a scan, and nothing when asked.
      await inventoried({ "src/ecdh.ts": ECDH });
      expect(await assessmentRunsOf()).toEqual([]);
      expect((await world.call("GET", `${repo}/crypto`, { as: bob })).body.assessment).toEqual({
        available: false,
        unavailableReason: REVIEW_AGENTS_OFF,
        assessedCount: 0,
        latestRun: null,
      });
      const refused = await world.call("POST", `${repo}/crypto/assessments`, { as: bob });
      expect(refused.status).toBe(422);
      expect(refused.body).toMatchObject({ code: "review_agents_off" });

      // On, with the option off: still nothing after a scan.
      await settings({
        reviewAgentsEnabled: true,
        reviewPointOptions: { crypto: { assessInventory: false } },
      });
      await inventoried({ "src/ecdh.ts": ECDH, "src/keys.ts": RSA });
      expect(await assessmentRunsOf()).toEqual([]);

      // Asking takes `write`, and a person or an API key.
      expect((await world.call("POST", `${repo}/crypto/assessments`, { as: carol })).status).toBe(
        403,
      );
      expect((await world.call("POST", `${repo}/crypto/assessments`)).status).toBe(401);
      expect(
        (
          await world.call("POST", `${repo}/crypto/assessments`, {
            job: { repositoryId: id, write: true },
          })
        ).status,
      ).not.toBe(200);
      const asked = await world.call("POST", `${repo}/crypto/assessments`, { as: bob });
      expect(asked.status).toBe(200);
      expect(asked.body).toMatchObject({ status: "queued", trigger: "manual" });
      // Asked again, the run already waiting is the answer.
      const again = await world.call("POST", `${repo}/crypto/assessments`, { as: alice });
      expect(again.body.id).toBe(asked.body.id);
      expect(await assessmentRunsOf()).toHaveLength(1);

      // The model gets through one of the two groups.
      const script = scripted([[record("g1")], "end"]);
      expect(await assess(asked.body.id as string, script.model)).toBe("done");
      expect(script.requests[0]!.messages[0]!.content as string).toContain("There are 2 groups");
      expect((await assetsOf()).map((asset) => asset["assessment"]?.["source"] ?? null)).toEqual([
        "ai",
        null,
      ]);

      // Asked again, a person gets what has no assessment yet, so a large inventory is worked through.
      const second = await world.call("POST", `${repo}/crypto/assessments`, { as: bob });
      expect(second.body.id).not.toBe(asked.body.id);
      const rest = scripted([[record("g1", { verdict: "vendored" })], "end"]);
      expect(await assess(second.body.id as string, rest.model)).toBe("done");
      const brief = rest.requests[0]!.messages[0]!.content as string;
      expect(brief).toContain("There is 1 group to assess.");
      expect(brief).toContain("src/keys.ts");
      expect(brief).not.toContain("src/ecdh.ts");
      expect((await assetsOf()).map((asset) => asset["assessment"]?.["verdict"])).toEqual([
        "real",
        "vendored",
      ]);

      // Asked for once every asset has an assessment, a person gets them all made again.
      const third = await world.call("POST", `${repo}/crypto/assessments`, { as: bob });
      const redo = scripted([[record("g1", { verdict: "unclear" })], "end"]);
      expect(await assess(third.body.id as string, redo.model)).toBe("done");
      expect(redo.requests[0]!.messages[0]!.content as string).toContain("There are 2 groups");
      expect((await assessmentRunsOf()).at(-1)).toMatchObject({ groupsCount: 2, assessedCount: 1 });
      expect((await assetsOf()).map((asset) => asset["assessment"]?.["verdict"])).toEqual([
        "unclear",
        "vendored",
      ]);
    });

    it("are never queued by a push to a fork, though a person can ask for one there", async () => {
      base({});
      const name = `forked-${count}`;
      const fork = await world.call("POST", `${repo}/forks`, {
        as: alice,
        body: { owner: organization.slug, name },
      });
      expect(fork.status).toBe(200);
      const forkId = fork.body.id as string;
      const forkPath = `/api/repos/${organization.slug}/${name}`;
      world.storage
        .repository(forkId)
        .branches.set("main", world.storage.repository(id).branches.get("main")!);
      await settings({ reviewAgentsEnabled: true }, forkPath);
      await inventoried({ "src/ecdh.ts": ECDH }, { in: forkId });
      // Scanned, with no model: the static inventory does not depend on any of this.
      expect((await world.call("GET", `${forkPath}/crypto`, { as: alice })).body).toMatchObject({
        counts: { total: 1 },
        assessment: { available: true, latestRun: null },
      });
      expect(await assessmentRunsOf(forkId)).toEqual([]);
      const asked = await world.call("POST", `${forkPath}/crypto/assessments`, { as: alice });
      expect(asked.body).toMatchObject({ status: "queued", trigger: "manual" });
      expect(await assess(asked.body.id as string, scripted([[record("g1")], "end"]).model)).toBe(
        "done",
      );
    });

    it("stop at the organisation's spend cap, keep a failure as its class, and are swept when lost", async () => {
      await settings({ reviewAgentsEnabled: true });
      await inventoried({ "src/ecdh.ts": ECDH });
      const [capped] = await assessmentRunsOf();
      await db
        .update(organizations)
        .set({ chatMonthlyCapMicros: 1 })
        .where(eq(organizations.id, organization.id));
      const unasked = scripted([[record("g1")], "end"]);
      expect(await assess(capped!.id, unasked.model)).toBe("failed");
      expect(unasked.requests).toEqual([]);
      expect((await assessmentRunsOf())[0]).toMatchObject({
        status: "failed",
        error: SPEND_CAP_REACHED,
        costMicros: 0,
      });
      await db
        .update(organizations)
        .set({ chatMonthlyCapMicros: null })
        .where(eq(organizations.id, organization.id));

      // A model that cannot be asked: what is kept is that it failed, never what was sent or said.
      const asked = await world.call("POST", `${repo}/crypto/assessments`, { as: bob });
      const failing = scripted([new Error('the request quoted createECDH("prime256v1")')]);
      expect(await assess(asked.body.id as string, failing.model)).toBe("failed");
      const failed = (await assessmentRunsOf()).at(-1)!;
      expect(failed).toMatchObject({
        status: "failed",
        error: "The assessment failed: the model call failed.",
      });
      expect(JSON.stringify(failed)).not.toContain("createECDH");
      expect((await assetsOf())[0]!["assessment"]).toBeNull();

      // A run nothing picked up is sent again by the hourly sweep, and failed once it has waited hours.
      const lost = await world.call("POST", `${repo}/crypto/assessments`, { as: bob });
      const sent: GitReviewMessage[] = [];
      const queue = { REVIEWS: { send: async (m: GitReviewMessage) => void sent.push(m) } };
      await sweepReviewRuns(queue as never, { now: new Date(Date.now() + 10 * 60_000) });
      expect(sent).toContainEqual({ type: "crypto-assessment", runId: lost.body.id });
      await sweepReviewRuns(queue as never, { now: new Date(Date.now() + 4 * 60 * 60_000) });
      expect((await assessmentRunsOf()).at(-1)).toMatchObject({
        id: lost.body.id,
        status: "failed",
        error: "The assessment was never started",
      });
      // A delivery past its attempts fails the run instead of trying again.
      const tired = await world.call("POST", `${repo}/crypto/assessments`, { as: bob });
      expect(await assess(tired.body.id as string, unasked.model, { attempt: 9 })).toBe("failed");
    });
  });
});
