/**
 * The `crypto` review point without a database: when it is asked, what it
 * is handed, and that each of its tools checks what it is given before a
 * finding is written. The findings' rows, and a static finding staying as
 * it was, are `__tests__/db/crypto-review.test.ts`.
 */
import type { CryptoAsset } from "@infrawrench/client-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The modules import the database client at load; what is under test is pure.
vi.mock("../../db/client", () => ({ db: {}, newId: () => "id" }));

const hits = vi.fn();
vi.mock("../../static-checks/crypto-results", () => ({
  versionStaticCryptoHits: (...args: unknown[]) => hits(...args),
}));
const inventory = vi.fn();
vi.mock("../../static-checks/crypto-inventory", () => ({
  defaultBranchCryptoInventory: (...args: unknown[]) => inventory(...args),
}));
const staticChecks = vi.fn(async () => ({ staticChecks: null }));
vi.mock("../../db/review", async (original) => ({
  ...(await original<typeof import("../../db/review")>()),
  getReviewSettings: () => staticChecks(),
}));
const recorded = vi.fn();
vi.mock("../findings", async (original) => ({
  ...(await original<typeof import("../findings")>()),
  recordFindings: (...args: unknown[]) => recorded(...args),
}));

const { REVIEW_POINTS, acceptsReviewPointOptions, allReviewPointOptions, reviewPointOptionsOf } =
  await import("../points");
const { CRYPTO_REVIEW_TOOLS, STATIC_RESULT_WAIT, crypto } = await import("../points/crypto");
const { SHARED_REVIEW_TOOLS, reviewToolsOf, runTool } = await import("../tools");
type ReviewerContext = import("../tools").ReviewerContext;
type PointContext = import("../points").PointContext;

const ECDH_LINE = 'export const ecdh = createECDH("prime256v1");';
const FILES: Record<string, string> = {
  "src/ecdh.ts": `import { createECDH } from "node:crypto";\n${ECDH_LINE}\n`,
  "src/signing.ts":
    'import { makeSigner } from "./signer";\nexport const signer = makeSigner(process.env.SIGNING_ALGORITHM);\n',
};

const asset = (path: string, line: number, extra: Partial<CryptoAsset> = {}): CryptoAsset => ({
  source: "static",
  location: { kind: "file", path, line, column: 1 },
  algorithm: "ECDH",
  // An algorithm sized by its key has no curve.
  ...(extra.keySize === undefined ? { curve: "P-256" } : {}),
  usage: "key-exchange",
  status: "vulnerable",
  priority: 1,
  confidence: "confirmed",
  ruleId: "node.crypto.ecdh",
  detail: { match: 'createECDH("prime256v1"' },
  ...extra,
});

const FINGERPRINT = "static:crypto:ca1_one";
const found = (assets: Array<{ asset: CryptoAsset; fingerprint: string }>, filesChanged = 1) => ({
  runId: "static-run",
  summary: {
    scannerVersion: "1+tf.000000000000",
    filesChanged,
    filesScanned: filesChanged,
    introduced: assets.map((each) => each.asset),
    introducedTruncated: false,
    skippedCounts: {},
    capsHit: [],
  },
  hits: assets,
});

/** A reviewer's context over a map of files: every file in `changed` is one the version changes. */
const context = (changed: readonly string[] = Object.keys(FILES)) => {
  const cryptoChanges = vi.fn(async () => ({
    files: changed.map((path) => ({ path, oid: "b".repeat(40), before: null })),
    skippedCounts: {},
    truncated: false,
  }));
  const reader = {
    blob: async ({ path }: { path: string }) => ({
      binary: false,
      text: FILES[path] ?? null,
      size: FILES[path]?.length ?? 0,
    }),
    versionDiff: async (_input: unknown, options: { path?: string }) => ({
      diff: {
        files: changed.includes(options.path ?? "") ? [{ path: options.path }] : [],
      },
    }),
    cryptoChanges,
  };
  const cx = {
    kind: "crypto",
    tools: reviewToolsOf(crypto.tools, crypto.withoutShared),
    base: { repository: { id: "repo", defaultBranch: "main" } },
    found: { pull: { repositoryId: "repo", issueId: "pull" }, thread: { number: 7 } },
    version: { id: "v1", number: 1, tipOid: "b".repeat(40), baseOid: "a".repeat(40) },
    previous: null,
    reader,
    fork: false,
    runId: "run",
    limits: { toolResultChars: 24_000, maxFindingsPerReviewer: 30 },
  } as unknown as ReviewerContext;
  return { cx, cryptoChanges };
};

const call = (cx: ReviewerContext, name: string, input: Record<string, unknown>) =>
  runTool(cx, { raised: 0, written: [] }, name, input);

const ASSESSMENT = {
  verdict: "real",
  protects: "session keys",
  lifetime: "long",
  configuration: "hard-coded",
  summary: "The curve is a literal.",
  migration_step: "Use a hybrid key agreement.",
};

beforeEach(() => {
  hits.mockReset();
  inventory.mockReset();
  recorded.mockReset();
  recorded.mockImplementation(async (_target: unknown, kind: string, inputs: unknown[]) =>
    inputs.map(() => ({
      row: { id: `finding-of-${kind}`, dismissalReason: null },
      outcome: "raised",
    })),
  );
  STATIC_RESULT_WAIT.tries = 0;
});

describe("when the crypto review point is asked", () => {
  const point = (cx: ReviewerContext): PointContext => cx as unknown as PointContext;

  it("is when the version's static result has a hit", async () => {
    const { cx, cryptoChanges } = context();
    hits.mockResolvedValue(found([{ asset: asset("src/ecdh.ts", 2), fingerprint: FINGERPRINT }]));
    expect(await crypto.applies(point(cx), false)).toBe(true);
    expect(hits).toHaveBeenCalledWith("pull", 1);
    expect(cryptoChanges).not.toHaveBeenCalled();
  });

  it("is when the version changes a file the scanner reads, though nothing was found in it", async () => {
    const { cx } = context();
    hits.mockResolvedValue(found([], 2));
    expect(await crypto.applies(point(cx), false)).toBe(true);
  });

  it("is not when the static check read the change and it touches nothing the scanner reads", async () => {
    const { cx, cryptoChanges } = context();
    hits.mockResolvedValue(found([], 0));
    expect(await crypto.applies(point(cx), false)).toBe(false);
    expect(cryptoChanges).not.toHaveBeenCalled();
  });

  it("asks the storage what changed when there is no static result to read", async () => {
    hits.mockResolvedValue(null);
    const touching = context(["src/signing.ts"]);
    expect(await crypto.applies(point(touching.cx), false)).toBe(true);
    expect(touching.cryptoChanges).toHaveBeenCalledWith({
      baseOid: "a".repeat(40),
      headOid: "b".repeat(40),
    });
    // `cryptoChanges` lists only files `shouldScanPath` accepts: none of them, nothing to ask about.
    expect(await crypto.applies(point(context([]).cx), false)).toBe(false);
  });
});

describe("what the crypto review point is handed", () => {
  it("is every shared tool but report_finding, and four of its own", () => {
    const names = reviewToolsOf(crypto.tools, crypto.withoutShared).map((tool) => tool.name);
    expect(names).toEqual([
      ...SHARED_REVIEW_TOOLS.map((tool) => tool.name).filter((name) => name !== "report_finding"),
      "read_static_results",
      "read_crypto_inventory",
      "assess_static_hit",
      "report_missed_use",
    ]);
    expect(CRYPTO_REVIEW_TOOLS).toHaveLength(4);
  });

  it("has no tool that changes, downgrades or dismisses a finding of the static check", () => {
    // What a tool could change is named in what it takes. None takes a status, a dismissal
    // or another finding's severity, and the one that names a static finding only cites it.
    for (const tool of CRYPTO_REVIEW_TOOLS) {
      const properties = Object.keys(
        (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {},
      );
      for (const forbidden of ["status", "dismiss", "dismissal", "finding_id", "fixed", "reason"]) {
        expect(properties, tool.name).not.toContain(forbidden);
      }
      expect(tool.name).not.toMatch(/dismiss|downgrade|fix|delete|update|edit/);
    }
    expect(crypto.focus).toContain("You cannot change, downgrade or dismiss one");
    expect(crypto.focus.startsWith("Your part: ")).toBe(true);
    expect(crypto.focus).not.toContain(String.fromCharCode(0x2014));
  });

  it("refuses the shared report_finding, which it was not given", async () => {
    const { cx } = context();
    expect(
      await call(cx, "report_finding", { severity: "must_fix", title: "Anything", body: "x" }),
    ).toEqual({ content: "There is no tool called report_finding", isError: true });
    expect(recorded).not.toHaveBeenCalled();
  });
});

describe("read_static_results and read_crypto_inventory", () => {
  it("show the version's hits in groups with their fingerprints, and never a private key's text", async () => {
    const { cx } = context();
    hits.mockResolvedValue(
      found([
        { asset: asset("src/ecdh.ts", 2), fingerprint: FINGERPRINT },
        {
          asset: asset("deploy/key.pem", 1, {
            algorithm: "RSA",
            keySize: 2048,
            usage: "stored-key",
            priority: 2,
            ruleId: "pem.private-key",
            detail: { match: "-----BEGIN RSA PRIVATE KEY-----", leakedPrivateKey: true },
          }),
          fingerprint: "static:crypto:ca1_two",
        },
      ]),
    );
    const answer = await call(cx, "read_static_results", {});
    expect(answer.isError).toBe(false);
    expect(answer.content).toContain("g1: src/ecdh.ts, ECDH P-256, key-exchange, 1 hit");
    expect(answer.content).toContain(`finding ${FINGERPRINT}`);
    expect(answer.content).toContain('matched `createECDH("prime256v1"`');
    expect(answer.content).toContain("g2: deploy/key.pem, RSA-2048, stored-key");
    expect(answer.content).toContain("a private key is committed here");
    expect(answer.content).not.toContain("BEGIN RSA PRIVATE KEY");
  });

  it("say so when the static check has not reported, or found nothing", async () => {
    const { cx } = context();
    hits.mockResolvedValue(null);
    expect((await call(cx, "read_static_results", {})).content).toContain(
      "has not reported on this version",
    );
    hits.mockResolvedValue(found([]));
    expect((await call(cx, "read_static_results", {})).content).toContain(
      "found no cryptography that this version introduces",
    );
  });

  it("wait a little for a static run on its way, and not at all when the check is off", async () => {
    const { cx } = context();
    STATIC_RESULT_WAIT.tries = 2;
    STATIC_RESULT_WAIT.delayMs = 1;
    hits
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(found([{ asset: asset("src/ecdh.ts", 2), fingerprint: FINGERPRINT }]));
    expect((await call(cx, "read_static_results", {})).content).toContain(FINGERPRINT);
    expect(hits).toHaveBeenCalledTimes(2);

    hits.mockReset();
    hits.mockResolvedValue(null);
    staticChecks.mockResolvedValueOnce({ staticChecks: [] as never });
    expect((await call(cx, "read_static_results", {})).content).toContain("has not reported");
    expect(hits).toHaveBeenCalledTimes(1);
  });

  it("read the default branch's inventory, with what a person dismissed marked", async () => {
    const { cx } = context();
    inventory.mockResolvedValue(null);
    expect((await call(cx, "read_crypto_inventory", {})).content).toContain(
      "no cryptography inventory yet",
    );
    inventory.mockResolvedValue({
      scan: { commitOid: "c".repeat(40) },
      assets: [
        { asset: asset("src/ecdh.ts", 2), key: "ca1_a", dismissed: false },
        { asset: asset("test/ecdh.test.ts", 9), key: "ca1_b", dismissed: true },
      ],
    });
    const all = (await call(cx, "read_crypto_inventory", {})).content;
    expect(inventory).toHaveBeenLastCalledWith("repo");
    expect(all).toContain("src/ecdh.ts:2\tECDH P-256\tkey exchange\tvulnerable");
    expect(all).toContain(
      "test/ecdh.test.ts:9\tECDH P-256\tkey exchange\tvulnerable\tdismissed by a person",
    );
    const some = (await call(cx, "read_crypto_inventory", { path: "test/" })).content;
    expect(some).not.toContain("src/ecdh.ts");
  });
});

describe("assess_static_hit", () => {
  it("records a finding of its own that cites the static finding, and is not filed under it", async () => {
    const { cx } = context();
    hits.mockResolvedValue(found([{ asset: asset("src/ecdh.ts", 2), fingerprint: FINGERPRINT }]));
    const answer = await call(cx, "assess_static_hit", {
      fingerprint: FINGERPRINT,
      severity: "must_fix",
      ...ASSESSMENT,
    });
    expect(answer).toEqual({ content: "Recorded as finding-of-crypto.", isError: false });
    expect(recorded).toHaveBeenCalledTimes(1);
    const [target, kind, [finding]] = recorded.mock.calls[0] as [
      Record<string, unknown>,
      string,
      Array<Record<string, any>>,
    ];
    expect(target).toMatchObject({ repositoryId: "repo", pullRequestId: "pull", runId: "run" });
    // Its own name: never `static:crypto`.
    expect(kind).toBe("crypto");
    expect(finding).toMatchObject({
      severity: "must_fix",
      title: "ECDH P-256 key exchange: in use",
      path: "src/ecdh.ts",
      startLine: 2,
      evidence: [
        { kind: "reference", text: `Static finding ${FINGERPRINT}` },
        { kind: "code", text: 'createECDH("prime256v1"' },
      ],
    });
    expect(finding!["fingerprint"]).toMatch(/^crypto:[0-9a-f]{32}$/);
    expect(finding!["fingerprint"]).not.toBe(FINGERPRINT);
    expect(finding!["body"]).toContain("**Migration:** Use a hybrid key agreement.");
    expect(finding!["body"]).toContain("which stays as it is");
  });

  it("is a note for a test or a document whatever severity was asked for", async () => {
    const { cx } = context();
    hits.mockResolvedValue(found([{ asset: asset("src/ecdh.ts", 2), fingerprint: FINGERPRINT }]));
    for (const verdict of ["test", "doc"]) {
      await call(cx, "assess_static_hit", {
        fingerprint: FINGERPRINT,
        severity: "must_fix",
        ...ASSESSMENT,
        verdict,
      });
    }
    expect(
      recorded.mock.calls.map((each) => (each[2] as Array<{ severity: string }>)[0]!.severity),
    ).toEqual(["note", "note"]);
  });

  it("refuses a fingerprint that is not one of this version's hits, and an assessment that is not one", async () => {
    const { cx } = context();
    hits.mockResolvedValue(found([{ asset: asset("src/ecdh.ts", 2), fingerprint: FINGERPRINT }]));
    const other = await call(cx, "assess_static_hit", {
      fingerprint: "static:crypto:ca1_other",
      severity: "note",
      ...ASSESSMENT,
    });
    expect(other.isError).toBe(true);
    expect(other.content).toContain("not the fingerprint of one of this version's static hits");
    const bad = await call(cx, "assess_static_hit", {
      fingerprint: FINGERPRINT,
      severity: "note",
      ...ASSESSMENT,
      lifetime: "forever",
    });
    expect(bad).toEqual({
      content: "`lifetime` must be one of ephemeral, short, long, unknown",
      isError: true,
    });
    expect(recorded).not.toHaveBeenCalled();
  });

  it("quotes nothing of a committed private key", async () => {
    const { cx } = context();
    hits.mockResolvedValue(
      found([
        {
          asset: asset("deploy/key.pem", 1, {
            detail: { match: "-----BEGIN EC PRIVATE KEY-----", leakedPrivateKey: true },
          }),
          fingerprint: FINGERPRINT,
        },
      ]),
    );
    await call(cx, "assess_static_hit", {
      fingerprint: FINGERPRINT,
      severity: "note",
      ...ASSESSMENT,
    });
    const [finding] = recorded.mock.calls[0]![2] as Array<Record<string, any>>;
    expect(finding!["evidence"]).toEqual([
      { kind: "reference", text: `Static finding ${FINGERPRINT}` },
    ]);
    expect(JSON.stringify(finding)).not.toContain("PRIVATE KEY");
  });
});

describe("report_missed_use", () => {
  const missed = {
    path: "src/signing.ts",
    line: 2,
    quote: "makeSigner(process.env.SIGNING_ALGORITHM)",
    algorithm: "RSA",
    usage: "signature",
    severity: "should_fix",
    title: "Signing algorithm read from the environment",
  };

  beforeEach(() => {
    hits.mockResolvedValue(found([{ asset: asset("src/ecdh.ts", 2), fingerprint: FINGERPRINT }]));
  });

  it("records a use whose quoted text is on that line of the version's file, at `possible`", async () => {
    const { cx } = context();
    expect(await call(cx, "report_missed_use", missed)).toEqual({
      content: "Recorded as finding-of-crypto.",
      isError: false,
    });
    const [, kind, [finding]] = recorded.mock.calls[0] as [
      unknown,
      string,
      Array<Record<string, any>>,
    ];
    expect(kind).toBe("crypto");
    expect(finding).toMatchObject({
      severity: "should_fix",
      title: missed.title,
      path: "src/signing.ts",
      startLine: 2,
      evidence: [{ kind: "code", text: missed.quote }],
    });
    expect(finding!["body"]).toContain("- Confidence: possible");
    expect(finding!["body"]).toContain("found by a model");
    // The same quote on another line of a later version is the same finding.
    const again = { ...missed, quote: `  ${missed.quote}  ` };
    await call(cx, "report_missed_use", again);
    expect((recorded.mock.calls[1]![2] as Array<Record<string, any>>)[0]!["fingerprint"]).toBe(
      finding!["fingerprint"],
    );
  });

  it("records nothing when the quoted text is not on that line", async () => {
    const { cx } = context();
    for (const wrong of [
      { ...missed, line: 1 },
      { ...missed, line: 40 },
      { ...missed, quote: "makeSigner(process.env.JWT_ALGORITHM)" },
      // Too short to prove anything, and more than one line.
      { ...missed, quote: "make" },
      { ...missed, quote: 'import { makeSigner } from "./signer";\nexport const signer' },
    ]) {
      const answer = await call(cx, "report_missed_use", wrong);
      expect(answer.isError).toBe(true);
      expect(answer.content).toContain("Nothing was recorded");
    }
    expect(recorded).not.toHaveBeenCalled();
  });

  it("refuses a file the version does not change, a line the static check has, and more than should_fix", async () => {
    const unchanged = context(["src/ecdh.ts"]);
    const elsewhere = await call(unchanged.cx, "report_missed_use", missed);
    expect(elsewhere.isError).toBe(true);
    expect(elsewhere.content).toContain("does not change that file");

    const { cx } = context();
    const known = await call(cx, "report_missed_use", {
      ...missed,
      path: "src/ecdh.ts",
      quote: 'createECDH("prime256v1")',
    });
    expect(known.content).toContain(`already has that line as ${FINGERPRINT}`);
    const blocking = await call(cx, "report_missed_use", { ...missed, severity: "must_fix" });
    expect(blocking).toEqual({
      content: "`severity` must be one of should_fix, note",
      isError: true,
    });
    const outside = await call(cx, "report_missed_use", { ...missed, path: "../etc/passwd" });
    expect(outside.content).toBe("A path cannot contain `..`");
    expect(recorded).not.toHaveBeenCalled();
  });

  it("stops at the most findings one review records", async () => {
    const { cx } = context();
    const full = { raised: 30, written: [] };
    expect(await runTool(cx, full, "report_missed_use", missed)).toMatchObject({ isError: true });
    expect(
      await runTool(cx, full, "assess_static_hit", {
        fingerprint: FINGERPRINT,
        severity: "note",
        ...ASSESSMENT,
      }),
    ).toMatchObject({ isError: true });
    expect(recorded).not.toHaveBeenCalled();
  });
});

describe("a review point's options", () => {
  it("are decoded with its Schema over its defaults, for the points that take any", () => {
    expect(reviewPointOptionsOf("general", { general: { depth: 2 } })).toBeUndefined();
    expect(reviewPointOptionsOf("crypto", {})).toEqual({ assessInventory: true });
    expect(reviewPointOptionsOf("crypto", { crypto: {} })).toEqual({ assessInventory: true });
    expect(reviewPointOptionsOf("crypto", { crypto: { assessInventory: false } })).toEqual({
      assessInventory: false,
    });
    // Stored options the Schema no longer takes are the defaults, never a failed run.
    expect(reviewPointOptionsOf("crypto", { crypto: { assessInventory: "no" } })).toEqual({
      assessInventory: true,
    });
    expect(allReviewPointOptions({ crypto: { assessInventory: false }, general: {} })).toEqual({
      crypto: { assessInventory: false },
    });
  });

  it("are accepted only by a point that has a Schema for them", () => {
    expect(acceptsReviewPointOptions("crypto", { assessInventory: false })).toBe(true);
    expect(acceptsReviewPointOptions("crypto", {})).toBe(true);
    expect(acceptsReviewPointOptions("crypto", { assessInventory: 1 })).toBe(false);
    expect(acceptsReviewPointOptions("crypto", null)).toBe(false);
    expect(acceptsReviewPointOptions("crypto", [])).toBe(false);
    expect(acceptsReviewPointOptions("general", {})).toBe(false);
    expect(acceptsReviewPointOptions("static:crypto", {})).toBe(false);
    expect(acceptsReviewPointOptions("toString", {})).toBe(false);
    // Every point with options says what a repository that chose nothing gets.
    for (const point of Object.values(REVIEW_POINTS)) {
      expect(point.options === undefined).toBe(point.defaults === undefined);
    }
  });
});
