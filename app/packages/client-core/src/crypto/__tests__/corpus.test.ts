import { describe, expect, it } from "vitest";
import {
  CRYPTO_RULES,
  CRYPTO_SCAN_RULE_IDS,
  scanCryptoFile,
  type CryptoScanOptions,
  type TerraformCryptoAttribute,
  type TerraformCryptoAttributes,
} from "..";
import { ruleFixtureDirectories, ruleFixtures as fixtures } from "./corpus-files";

/**
 * The corpus: `corpus/rules/<rule id>/pos.<file name>.txt` must produce an
 * asset from that rule, and `neg.<file name>.txt` (the same text inside a
 * comment or a doc string) must not. The `.txt` suffix keeps the fixtures
 * out of the type checker, the formatter and the test runner; the name
 * before it is the path the scanner is given.
 */

// What a caller would derive from a plugin field flagged `crypto`. The
// resource type is made up: the scanner knows no provider's attributes.
const terraformCryptoAttributes: TerraformCryptoAttributes = new Map([
  [
    "example_certificate",
    new Map<string, TerraformCryptoAttribute>([["key_algorithm", { role: "certificate-key" }]]),
  ],
]);
const options: CryptoScanOptions = { terraformCryptoAttributes };

describe("rule table", () => {
  it("has unique ids", () => {
    expect(new Set(CRYPTO_SCAN_RULE_IDS).size).toBe(CRYPTO_SCAN_RULE_IDS.length);
  });

  it("asks every rule for an import, unless the API is built in", () => {
    for (const rule of CRYPTO_RULES) {
      expect(rule.imports.length > 0 || rule.builtin === true, rule.id).toBe(true);
      expect(rule.imports.length === 0 || rule.builtin === undefined, rule.id).toBe(true);
    }
  });

  it("has no fixture directory without a rule", () => {
    const known = new Set(CRYPTO_SCAN_RULE_IDS);
    expect(ruleFixtureDirectories().filter((name) => !known.has(name))).toEqual([]);
  });
});

describe.each(CRYPTO_SCAN_RULE_IDS.map((id) => [id]))("corpus: %s", (ruleId) => {
  const positives = fixtures(ruleId, "pos");
  const negatives = fixtures(ruleId, "neg");

  it("has a positive and a negative fixture", () => {
    expect(positives.length, "positive fixtures").toBeGreaterThan(0);
    expect(negatives.length, "negative fixtures").toBeGreaterThan(0);
  });

  it("fires on the positive", () => {
    for (const file of positives) {
      const hits = scanCryptoFile(file, options).assets.filter((asset) => asset.ruleId === ruleId);
      expect(hits.length, file.path).toBeGreaterThan(0);
      for (const hit of hits) {
        expect(hit.source).toBe("static");
        expect(hit.location.kind).toBe("file");
        expect(hit.status).not.toBe("not-affected");
      }
    }
  });

  it("stays quiet on the negative", () => {
    for (const file of negatives) {
      const hits = scanCryptoFile(file, options).assets.filter((asset) => asset.ruleId === ruleId);
      expect(hits, file.path).toEqual([]);
    }
  });
});

describe("corpus: what the positives say", () => {
  const first = (ruleId: string) => {
    const file = fixtures(ruleId, "pos")[0]!;
    return scanCryptoFile(file, options).assets.find((asset) => asset.ruleId === ruleId)!;
  };

  it("reads the algorithm, size and curve out of a call", () => {
    expect(first("js.node-crypto.generate-key-pair")).toMatchObject({
      algorithm: "RSA",
      keySize: 2048,
      status: "vulnerable",
      usage: "stored-key",
      priority: 2,
      confidence: "confirmed",
      location: { kind: "file", path: "keys.ts", line: 2, column: 14 },
    });
    expect(first("js.webcrypto.signature")).toMatchObject({ algorithm: "ECDSA", curve: "P-256" });
    expect(first("jvm.jca.signature")).toMatchObject({ algorithm: "ECDSA", priority: 3 });
    expect(first("go.crypto-ecdh.curve")).toMatchObject({ algorithm: "X25519", priority: 1 });
    expect(first("c.openssl.ec-key")).toMatchObject({ algorithm: "EC", curve: "P-256" });
    expect(first("csharp.ecdsa")).toMatchObject({ algorithm: "ECDSA", curve: "P-256" });
    expect(first("python.ecdsa.signing-key")).toMatchObject({ curve: "P-256" });
    expect(first("shell.openssl.genpkey")).toMatchObject({ algorithm: "RSA", keySize: 4096 });
    expect(first("shell.ssh-keygen")).toMatchObject({ algorithm: "RSA", keySize: 4096 });
    expect(first("shell.openssl.req-newkey")).toMatchObject({ algorithm: "RSA", keySize: 2048 });
    expect(first("php.openssl.pkey-new")).toMatchObject({ algorithm: "RSA", confidence: "likely" });
  });

  it("reads post-quantum and hybrid uses as such", () => {
    expect(first("js.noble-post-quantum.ml-kem")).toMatchObject({
      algorithm: "ML-KEM-768",
      status: "pq",
    });
    expect(first("go.crypto-mlkem")).toMatchObject({
      algorithm: "ML-KEM-768",
      status: "pq",
      priority: 4,
    });
    expect(first("swift.cryptokit.ml-kem")).toMatchObject({ status: "pq" });
    expect(first("swift.cryptokit.ml-dsa")).toMatchObject({ algorithm: "ML-DSA-65", status: "pq" });
    expect(first("swift.cryptokit.x-wing")).toMatchObject({ status: "hybrid" });
    expect(first("swift.cryptokit.curve25519-signing")).toMatchObject({ status: "vulnerable" });
    expect(first("csharp.ml-kem")).toMatchObject({ algorithm: "ML-KEM-768", status: "pq" });
    expect(first("c.openssl.evp-pkey-name")).toMatchObject({
      algorithm: "ML-KEM-768",
      status: "pq",
    });
    expect(first("rust.rustls.post-quantum")).toMatchObject({ status: "hybrid" });
    expect(first("jvm.bouncycastle.post-quantum")).toMatchObject({ status: "pq" });
  });

  it("reads a preference list as one asset, by what comes first", () => {
    expect(first("ssh.kex-algorithms")).toMatchObject({
      algorithm: "mlkem768x25519-sha256",
      status: "hybrid",
      detail: { list: "mlkem768x25519-sha256,curve25519-sha256", protocol: "ssh" },
    });
    expect(first("c.openssl.groups-list")).toMatchObject({
      algorithm: "X25519MLKEM768",
      status: "hybrid",
    });
    expect(first("nginx.ssl-ecdh-curve")).toMatchObject({
      algorithm: "X25519",
      status: "vulnerable",
      priority: 1,
    });
    expect(first("go.crypto-tls.curve-preferences")).toMatchObject({ status: "vulnerable" });
    expect(first("envoy.ecdh-curves")).toMatchObject({ detail: { list: "X25519,P-256" } });
    expect(first("ssh.host-key-algorithms")).toMatchObject({
      algorithm: "Ed25519",
      usage: "ssh-host-key",
      priority: 2,
    });
    expect(first("go.x-crypto-ssh.host-key-algorithms")).toMatchObject({ algorithm: "Ed25519" });
  });

  it("records a committed private key by type and place, and never its body", () => {
    const file = fixtures("artifact.pem-private-key", "pos")[0]!;
    const assets = scanCryptoFile(file, options).assets;
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatchObject({
      algorithm: "RSA",
      usage: "stored-key",
      status: "vulnerable",
      confidence: "confirmed",
      detail: { leakedPrivateKey: true, match: "-----BEGIN RSA PRIVATE KEY-----" },
    });
    expect(JSON.stringify(assets)).not.toContain("AAAA");
  });

  it("reads a certificate, a key and a request", () => {
    expect(first("artifact.x509-certificate")).toMatchObject({
      algorithm: "RSA",
      keySize: 2048,
      usage: "certificate",
      priority: 2,
      detail: { subject: "C=GB, O=Corpus Test, CN=Corpus Root CA", ca: true, selfSigned: true },
    });
    expect(first("artifact.pem-public-key")).toMatchObject({ algorithm: "EC", curve: "P-384" });
    expect(first("artifact.pem-certificate-request")).toMatchObject({
      algorithm: "ECDSA",
      curve: "P-256",
    });
    expect(first("artifact.ssh-known-host")).toMatchObject({
      algorithm: "ECDSA",
      usage: "ssh-host-key",
    });
    expect(first("artifact.ssh-authorized-key")).toMatchObject({ algorithm: "RSA", keySize: 3072 });
  });
});
