/**
 * The `crypto` static check over a reader of maps: what a version
 * introduces, at which severity, what is left unread, and what the blob
 * cache spares. No database: findings are what `run` answers.
 */
import { SCANNER_VERSION, scanCryptoFile } from "@infrawrench/client-core";
import {
  TERRAFORM_CRYPTO_ATTRIBUTES,
  TERRAFORM_CRYPTO_ATTRIBUTES_DIGEST,
} from "@infrawrench/server-core/crypto/terraform-attributes";
import { STATIC_CHECK_KINDS } from "@infrawrench/git-contract";
import { describe, expect, it } from "vitest";
import { fakeStorage } from "../../__tests__/helpers/fake-reader";
import type { Env } from "../../env";
import { crypto, cryptoFindingFingerprint } from "../crypto";
import { memoryBlobResults, scanBlobsThrough } from "../crypto-cache";
import {
  DEFAULT_STATIC_CHECKS,
  STATIC_CHECKS,
  acceptsStaticCheckOptions,
  enabledStaticChecks,
  staticCheckOptionsOf,
} from "../index";
import { FORGE_SCANNER_VERSION, FORGE_SCAN_OPTIONS } from "../scanner";
import { type CryptoCheckSummary, blobKey } from "../types";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const NEXT = "c".repeat(40);

const RSA =
  'import { generateKeyPairSync } from "node:crypto";\nexport const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });\n';
const ECDH =
  'import { createECDH } from "node:crypto";\nexport const ecdh = createECDH("prime256v1");\n';
const HYBRID =
  'package main\nimport "crypto/tls"\nvar c = tls.Config{CurvePreferences: []tls.CurveID{tls.X25519MLKEM768, tls.X25519}}\n';
// Put together here so no line of this file reads as a key to a scanner of this repository.
const PRIVATE_KEY = `${"-----BEGIN "}RSA PRIVATE KEY-----\n${"A".repeat(256)}\n${"-----END "}RSA PRIVATE KEY-----\n`;

const setUp = (files: Record<string, Record<string, string>>) => {
  const storage = fakeStorage();
  const repo = storage.repository("repo-1");
  for (const [commit, tree] of Object.entries(files)) {
    repo.filesAt.set(commit, new Map(Object.entries(tree)));
  }
  const reader = storage.readers({} as Env, { id: "repo-1", owner: "acme", name: "infra" });
  const cache = memoryBlobResults();
  const run = (
    version: { tipOid: string; baseOid: string | null },
    options: { newClassicalSeverity: "note" | "should-fix" | "must-fix" } = {
      newClassicalSeverity: "should-fix",
    },
    fork = false,
  ) =>
    crypto.run({
      reader,
      version: { number: 1, ...version },
      fork,
      options,
      scanBlobs: (wanted) => scanBlobsThrough(reader, cache, "repo-1", wanted),
    });
  return { storage, run, cache };
};

describe("the crypto static check", () => {
  it("reports what the version introduces and nothing the base already had", async () => {
    const { run } = setUp({
      [BASE]: { "src/keys.ts": RSA, "README.md": "# infra\n" },
      [HEAD]: { "src/keys.ts": RSA, "src/ecdh.ts": ECDH, "README.md": "# infra\n\nMore.\n" },
    });
    const result = await run({ tipOid: HEAD, baseOid: BASE });
    expect(result.complete).toBe(true);
    expect(result.findings.map((finding) => [finding.path, finding.startLine])).toEqual([
      ["src/ecdh.ts", 2],
    ]);
    const [finding] = result.findings;
    expect(finding!.title).toBe("ECDH key agreement with node:crypto");
    expect(finding!.severity).toBe("should_fix");
    expect(finding!.body).toContain("Algorithm: ECDH");
    expect(finding!.body).toContain("Usage: key exchange");
    expect(finding!.body).toContain("quantum-vulnerable");
    expect(finding!.body).toContain("NIST IR 8547");
    expect(finding!.evidence).toEqual([{ kind: "code", text: 'createECDH("prime256v1"' }]);
    const summary = result.summary as unknown as CryptoCheckSummary;
    expect(summary.scannerVersion).toBe(FORGE_SCANNER_VERSION);
    expect(summary.introduced).toHaveLength(1);
    expect(finding!.fingerprint).toBe(cryptoFindingFingerprint(summary.introduced[0]!));
    expect(finding!.fingerprint).toMatch(/^static:crypto:ca1_[0-9a-f]{40}$/);
  });

  it("reports a second identical call in a file the base already used it in", async () => {
    const { run } = setUp({
      [BASE]: { "src/keys.ts": RSA },
      [HEAD]: {
        "src/keys.ts": `${RSA}export const other = generateKeyPairSync("rsa", { modulusLength: 2048 });\n`,
      },
    });
    const result = await run({ tipOid: HEAD, baseOid: BASE });
    expect(result.findings.map((finding) => finding.startLine)).toEqual([3]);
  });

  it("does not report code that only moved down the file", async () => {
    const { run } = setUp({
      [BASE]: { "src/keys.ts": RSA },
      [HEAD]: { "src/keys.ts": `// A comment above.\n\n${RSA}` },
    });
    expect((await run({ tipOid: HEAD, baseOid: BASE })).findings).toEqual([]);
  });

  it("compares a renamed file with the file it was, so moving a file introduces nothing", async () => {
    const scanned = (path: string, content: string) => ({
      path,
      oid: "1".repeat(40),
      assets: scanCryptoFile({ path, content }).assets,
      skipped: null,
      bytes: content.length,
    });
    const renamed = (headText: string) =>
      crypto.run({
        reader: {
          cryptoChanges: async () => ({
            files: [
              {
                path: "lib/pair.ts",
                oid: "2".repeat(40),
                before: { path: "src/keys.ts", oid: "1".repeat(40) },
              },
            ],
            skippedCounts: {},
            truncated: false,
          }),
        } as never,
        version: { number: 2, tipOid: HEAD, baseOid: BASE },
        fork: false,
        options: { newClassicalSeverity: "should-fix" },
        scanBlobs: async () =>
          new Map([
            [
              blobKey({ path: "lib/pair.ts", oid: "2".repeat(40) }),
              scanned("lib/pair.ts", headText),
            ],
            [blobKey({ path: "src/keys.ts", oid: "1".repeat(40) }), scanned("src/keys.ts", RSA)],
          ]),
      });
    expect((await renamed(RSA)).findings).toEqual([]);
    // Renamed and added to: only the addition.
    const added = await renamed(
      `${RSA}export const other = generateKeyPairSync("rsa", { modulusLength: 4096 });\n`,
    );
    expect(added.findings.map((finding) => [finding.path, finding.startLine])).toEqual([
      ["lib/pair.ts", 3],
    ]);
  });

  it("says a run is not complete when the list of changes was cut short", async () => {
    const result = await crypto.run({
      reader: {
        cryptoChanges: async () => ({ files: [], skippedCounts: {}, truncated: true }),
      } as never,
      version: { number: 1, tipOid: HEAD, baseOid: BASE },
      fork: false,
      options: { newClassicalSeverity: "should-fix" },
      scanBlobs: async () => new Map(),
    });
    // Nothing is marked fixed by a run that did not see every change.
    expect(result.complete).toBe(false);
    expect((result.summary as unknown as CryptoCheckSummary).capsHit).toEqual(["changes"]);
  });

  it("takes every file as new on a branch that shares no history", async () => {
    const { run } = setUp({ [HEAD]: { "src/keys.ts": RSA, "src/ecdh.ts": ECDH } });
    const result = await run({ tipOid: HEAD, baseOid: null });
    expect(result.findings.map((finding) => finding.path).sort()).toEqual([
      "src/ecdh.ts",
      "src/keys.ts",
    ]);
  });

  it.each([
    ["note", "note"],
    ["should-fix", "should_fix"],
    ["must-fix", "must_fix"],
  ] as const)("raises new classical cryptography at %s", async (configured, severity) => {
    const { run } = setUp({ [BASE]: {}, [HEAD]: { "src/ecdh.ts": ECDH } });
    const result = await run({ tipOid: HEAD, baseOid: BASE }, { newClassicalSeverity: configured });
    expect(result.findings.map((finding) => finding.severity)).toEqual([severity]);
  });

  it("keeps a dependency signal a note and says nothing of hybrid key exchange", async () => {
    const { run } = setUp({
      [BASE]: {},
      [HEAD]: {
        "package.json": '{ "dependencies": { "node-forge": "^1.3.1" } }\n',
        "edge/tls.go": HYBRID,
      },
    });
    const result = await run({ tipOid: HEAD, baseOid: BASE }, { newClassicalSeverity: "must-fix" });
    expect(result.findings.map((finding) => [finding.path, finding.severity])).toEqual([
      ["package.json", "note"],
    ]);
  });

  it("names a committed private key by its type and place, with none of its text", async () => {
    const { run } = setUp({ [BASE]: {}, [HEAD]: { "deploy/server.key": PRIVATE_KEY } });
    const result = await run({ tipOid: HEAD, baseOid: BASE });
    expect(result.findings).toHaveLength(1);
    const [finding] = result.findings;
    expect(finding!.title).toBe("Private key committed (RSA)");
    expect(finding!.path).toBe("deploy/server.key");
    expect(finding!.startLine).toBe(1);
    expect(finding!.evidence).toEqual([]);
    const stored = JSON.stringify(result);
    expect(stored).not.toContain("AAAAAAAA");
  });

  it("runs the same on a fork's branch", async () => {
    const { run } = setUp({ [BASE]: {}, [HEAD]: { "src/ecdh.ts": ECDH } });
    expect(
      await crypto.applies({ version: { number: 1, tipOid: HEAD, baseOid: BASE }, fork: true }),
    ).toBe(true);
    const own = await run({ tipOid: HEAD, baseOid: BASE });
    const fork = await run({ tipOid: HEAD, baseOid: BASE }, undefined, true);
    expect(fork.findings).toEqual(own.findings);
  });

  it("no longer reports what a later version took out, so the runner marks it fixed", async () => {
    const { run } = setUp({
      [BASE]: {},
      [HEAD]: { "src/ecdh.ts": ECDH, "src/keys.ts": RSA },
      [NEXT]: { "src/keys.ts": RSA },
    });
    const first = await run({ tipOid: HEAD, baseOid: BASE });
    const second = await run({ tipOid: NEXT, baseOid: BASE });
    expect(first.findings.map((finding) => finding.path)).toEqual(["src/ecdh.ts", "src/keys.ts"]);
    expect(second.findings.map((finding) => finding.path)).toEqual(["src/keys.ts"]);
    // Complete, and the removed file is not among what could not be read: its finding is fixed.
    expect(second.complete).toBe(true);
    expect(second.unreadPaths).toEqual([]);
    expect(second.findings[0]!.fingerprint).toBe(first.findings[1]!.fingerprint);
  });

  it("leaves a file it could not read out of what it answers for", async () => {
    const large = `${ECDH}// ${"x".repeat(1_100_000)}\n`;
    const { run } = setUp({ [BASE]: {}, [HEAD]: { "src/ecdh.ts": large, "src/keys.ts": RSA } });
    const result = await run({ tipOid: HEAD, baseOid: BASE });
    expect(result.findings.map((finding) => finding.path)).toEqual(["src/keys.ts"]);
    expect(result.unreadPaths).toEqual(["src/ecdh.ts"]);
    const summary = result.summary as unknown as CryptoCheckSummary;
    expect(summary.skippedCounts["too-large"]).toBe(1);
    expect(summary.capsHit).toContain("file-size");
  });

  it("scans a blob once: the next version reads only what changed", async () => {
    const { storage, run } = setUp({
      [BASE]: {},
      [HEAD]: { "src/ecdh.ts": ECDH, "src/keys.ts": RSA },
      [NEXT]: { "src/ecdh.ts": ECDH, "src/keys.ts": RSA, "src/more.ts": ECDH },
    });
    await run({ tipOid: HEAD, baseOid: BASE });
    expect([...storage.cryptoScans].sort()).toEqual(["src/ecdh.ts", "src/keys.ts"]);
    storage.cryptoScans.length = 0;
    const next = await run({ tipOid: NEXT, baseOid: BASE });
    // The same blob at a new path is another result: the path picks the scanner's language.
    expect(storage.cryptoScans).toEqual(["src/more.ts"]);
    expect(next.findings).toHaveLength(3);
  });

  it("keeps one repository's cache from answering another's", async () => {
    const { storage } = setUp({ [HEAD]: { "src/ecdh.ts": ECDH } });
    const reader = storage.readers({} as Env, { id: "repo-1", owner: "acme", name: "infra" });
    storage.repository("repo-1").branches.set("main", HEAD);
    const cache = memoryBlobResults();
    const tree = await reader.cryptoTree({ ref: HEAD });
    await scanBlobsThrough(reader, cache, "repo-1", tree.files);
    storage.cryptoScans.length = 0;
    await scanBlobsThrough(reader, cache, "repo-2", tree.files);
    expect(storage.cryptoScans).toEqual(["src/ecdh.ts"]);
  });
});

describe("Terraform in the forge's scanner", () => {
  const KMS = 'resource "aws_kms_key" "signing" {\n  customer_master_key_spec = "RSA_2048"\n}\n';

  it("reads the attributes the plugins flag, from generated data and no plugin code", async () => {
    // Without the map a .tf file has nothing for the scanner's generic parsers to find.
    expect(scanCryptoFile({ path: "kms.tf", content: KMS }).assets).toEqual([]);
    expect(TERRAFORM_CRYPTO_ATTRIBUTES.get("aws_kms_key")?.has("customer_master_key_spec")).toBe(
      true,
    );
    expect(FORGE_SCAN_OPTIONS.terraformCryptoAttributes).toBe(TERRAFORM_CRYPTO_ATTRIBUTES);

    const { run } = setUp({ [BASE]: {}, [HEAD]: { "infra/kms.tf": KMS } });
    const result = await run({ tipOid: HEAD, baseOid: BASE });
    expect(result.findings).toMatchObject([
      {
        severity: "should_fix",
        title: "Algorithm set on a Terraform resource",
        path: "infra/kms.tf",
        startLine: 2,
      },
    ]);
    expect(result.findings[0]!.body).toContain("Algorithm: RSA-2048");
    expect(result.findings[0]!.body).toContain("Usage: stored key");
  });

  it("keeps every stored result under the scanner's version and the map's digest together", () => {
    expect(FORGE_SCANNER_VERSION).toBe(
      `${SCANNER_VERSION}+tf.${TERRAFORM_CRYPTO_ATTRIBUTES_DIGEST}`,
    );
    expect(FORGE_SCANNER_VERSION).toMatch(/^.+\+tf\.[0-9a-f]{12}$/);
  });
});

describe("the static check registry", () => {
  it("has a module for every kind in the contract", () => {
    expect(Object.keys(STATIC_CHECKS).sort()).toEqual([...STATIC_CHECK_KINDS].sort());
    for (const kind of STATIC_CHECK_KINDS) expect(STATIC_CHECKS[kind].kind).toBe(kind);
  });

  it("runs every default check for a repository that chose nothing, and only what one chose", () => {
    expect(enabledStaticChecks(null)).toEqual([...DEFAULT_STATIC_CHECKS]);
    expect(DEFAULT_STATIC_CHECKS).toContain("crypto");
    expect(enabledStaticChecks([])).toEqual([]);
    expect(enabledStaticChecks(["crypto", "one-this-build-lacks"])).toEqual(["crypto"]);
  });

  it("decodes a check's options over its defaults, and falls back when they no longer decode", () => {
    expect(staticCheckOptionsOf("crypto", {})).toEqual({ newClassicalSeverity: "should-fix" });
    expect(staticCheckOptionsOf("crypto", { crypto: {} })).toEqual({
      newClassicalSeverity: "should-fix",
    });
    expect(
      staticCheckOptionsOf("crypto", { crypto: { newClassicalSeverity: "must-fix" } }),
    ).toEqual({ newClassicalSeverity: "must-fix" });
    expect(staticCheckOptionsOf("crypto", { crypto: { newClassicalSeverity: "blocker" } })).toEqual(
      { newClassicalSeverity: "should-fix" },
    );
    expect(acceptsStaticCheckOptions("crypto", { newClassicalSeverity: "note" })).toBe(true);
    expect(acceptsStaticCheckOptions("crypto", { newClassicalSeverity: "blocker" })).toBe(false);
  });
});
