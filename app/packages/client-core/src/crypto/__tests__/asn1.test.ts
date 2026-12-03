import { describe, expect, it } from "vitest";
import {
  parseCertificate,
  parseSubjectPublicKeyInfo,
  scanCryptoFile,
  scanDerBytes,
  scanPemBlocks,
  scanSshPublicKeys,
} from "..";
import { bytesToHex, sha256Bytes, sha256Hex } from "../sha256";
import { keyBytes as bytes, keyDer as der, keyText as text } from "./corpus-files";

/**
 * Real certificates and public keys, generated once with OpenSSL 4.0 and
 * OpenSSH (see KNOWLEDGE.md for the commands). Public material only: the
 * private halves were never written into the repository.
 */
describe("sha256", () => {
  it("matches the standard test vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
    expect(bytesToHex(sha256Bytes(new Uint8Array(1_000_000).fill(0x61)))).toBe(
      "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
    );
  });
});

describe("certificates", () => {
  it("reads an RSA CA certificate", () => {
    const certificate = parseCertificate(der("rsa2048-ca.crt"))!;
    expect(certificate.publicKey).toEqual({
      algorithm: "RSA",
      oid: "1.2.840.113549.1.1.1",
      keySize: 2048,
    });
    expect(certificate).toMatchObject({
      signatureAlgorithm: "SHA256withRSA",
      subject: "C=GB, O=Corpus Test, CN=Corpus Root CA",
      issuer: "C=GB, O=Corpus Test, CN=Corpus Root CA",
      notBefore: "2026-12-03T14:34:54Z",
      notAfter: "2036-11-30T14:34:54Z",
      ca: true,
      selfSigned: true,
    });
  });

  it("reads EC, Ed25519 and ML-DSA certificates", () => {
    expect(parseCertificate(der("ec-p256-leaf.crt"))).toMatchObject({
      publicKey: { algorithm: "EC", curve: "P-256" },
      signatureAlgorithm: "SHA256withECDSA",
      subject: "CN=leaf.corpus.test",
    });
    expect(parseCertificate(der("ed25519.crt"))).toMatchObject({
      publicKey: { algorithm: "Ed25519", oid: "1.3.101.112" },
      signatureAlgorithm: "Ed25519",
    });
    expect(parseCertificate(der("mldsa65.crt"))).toMatchObject({
      publicKey: { algorithm: "ML-DSA-65", oid: "2.16.840.1.101.3.4.3.18" },
      signatureAlgorithm: "ML-DSA-65",
    });
  });

  it("fingerprints a certificate the way openssl does", () => {
    const [finding] = scanPemBlocks(text("rsa2048-ca.crt"));
    expect(finding!.detail!.fingerprint).toBe(
      "sha256:de9eccf9e2fdb1da494d71149999404270e096c788c69b6f4d656dc7d71d0eac",
    );
  });

  it("classifies each certificate", () => {
    const scan = (name: string) =>
      scanCryptoFile({ path: "tls.crt", content: text(name) }).assets[0]!;
    expect(scan("ec-p256-leaf.crt")).toMatchObject({
      algorithm: "ECDSA",
      curve: "P-256",
      status: "vulnerable",
      priority: 2,
    });
    expect(scan("ed25519.crt")).toMatchObject({ algorithm: "Ed25519", status: "vulnerable" });
    expect(scan("mldsa65.crt")).toMatchObject({
      algorithm: "ML-DSA-65",
      status: "pq",
      priority: 4,
    });
  });

  it("reads a binary DER certificate and public key", () => {
    expect(scanDerBytes(bytes("ec-p256-leaf.der"))[0]).toMatchObject({
      algorithm: "EC",
      curve: "P-256",
    });
    expect(
      scanCryptoFile({ path: "certs/leaf.der", content: bytes("ec-p256-leaf.der") }).assets[0],
    ).toMatchObject({
      ruleId: "artifact.x509-certificate",
      location: { kind: "file", path: "certs/leaf.der", line: 1, column: 1 },
    });
    expect(parseSubjectPublicKeyInfo(bytes("rsa4096.spki.der"))).toMatchObject({
      algorithm: "RSA",
      keySize: 4096,
    });
    // The same bytes at a path that is not a key file are just a binary file.
    expect(
      scanCryptoFile({ path: "assets/logo.dat", content: bytes("ec-p256-leaf.der") }),
    ).toMatchObject({
      assets: [],
      skipped: "unsupported",
    });
  });
});

describe("public keys", () => {
  it("reads SubjectPublicKeyInfo of every kind", () => {
    expect(parseSubjectPublicKeyInfo(der("rsa2048.pub.pem"))).toMatchObject({
      algorithm: "RSA",
      keySize: 2048,
    });
    expect(parseSubjectPublicKeyInfo(der("ec-p384.pub.pem"))).toMatchObject({
      algorithm: "EC",
      curve: "P-384",
    });
    expect(parseSubjectPublicKeyInfo(der("x25519.pub.pem"))).toMatchObject({
      algorithm: "X25519",
    });
    expect(parseSubjectPublicKeyInfo(der("mlkem768.pub.pem"))).toMatchObject({
      algorithm: "ML-KEM-768",
    });
  });

  it("reads a PKCS #1 RSA public key", () => {
    expect(scanPemBlocks(text("rsa2048.pkcs1.pub.pem"))[0]).toMatchObject({
      algorithm: "RSA",
      keySize: 2048,
    });
  });

  it("reads a key embedded in source, split across string literals", () => {
    const lines = text("ec-p384.pub.pem").trim().split("\n");
    const source = `export const KEY =\n${lines.map((line) => `  "${line}\\n"`).join(" +\n")};\n`;
    expect(scanCryptoFile({ path: "src/key.ts", content: source }).assets[0]).toMatchObject({
      ruleId: "artifact.pem-public-key",
      algorithm: "EC",
      curve: "P-384",
      location: { line: 2 },
    });
  });

  it("classifies an unknown key OID as unknown", () => {
    // SEQUENCE { SEQUENCE { OID 1.2.3.4 }, BIT STRING 00 }
    const spki = new Uint8Array([
      0x30, 0x0b, 0x30, 0x05, 0x06, 0x03, 0x2a, 0x03, 0x04, 0x03, 0x02, 0x00, 0x00,
    ]);
    expect(parseSubjectPublicKeyInfo(spki)).toEqual({ algorithm: "1.2.3.4", oid: "1.2.3.4" });
  });
});

describe("hostile DER", () => {
  it("returns null instead of throwing or reading out of bounds", () => {
    const good = der("rsa2048-ca.crt");
    for (let cut = 0; cut < good.length; cut += 7) {
      expect(() => parseCertificate(good.subarray(0, cut))).not.toThrow();
      expect(parseCertificate(good.subarray(0, cut))).toBeNull();
    }
    // A length that runs past the buffer, an indefinite length, a five-octet length.
    expect(parseCertificate(new Uint8Array([0x30, 0x82, 0xff, 0xff, 0x00]))).toBeNull();
    expect(parseCertificate(new Uint8Array([0x30, 0x80, 0x00, 0x00]))).toBeNull();
    expect(parseCertificate(new Uint8Array([0x30, 0x85, 1, 1, 1, 1, 1]))).toBeNull();
    expect(parseSubjectPublicKeyInfo(new Uint8Array(0))).toBeNull();
  });

  it("reports a certificate block it cannot read as unknown, not as nothing", () => {
    const body = "MIIB" + "A".repeat(200);
    const block = `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
    expect(scanCryptoFile({ path: "broken.pem", content: block }).assets[0]).toMatchObject({
      status: "unknown",
      confidence: "possible",
      usage: "certificate",
    });
  });
});

describe("private keys", () => {
  const body = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

  it("types a key from its header and reads nothing else", () => {
    const kinds: [string, string][] = [
      ["RSA PRIVATE KEY", "RSA"],
      ["EC PRIVATE KEY", "EC"],
      ["DSA PRIVATE KEY", "DSA"],
      ["PRIVATE KEY", "unknown"],
      ["ENCRYPTED PRIVATE KEY", "unknown"],
      ["OPENSSH PRIVATE KEY", "unknown"],
    ];
    for (const [label, algorithm] of kinds) {
      const content = `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
      const result = scanCryptoFile({ path: "id_key", content });
      expect(result.assets, label).toHaveLength(1);
      expect(result.assets[0]).toMatchObject({
        ruleId: "artifact.pem-private-key",
        algorithm,
        usage: "stored-key",
        priority: 2,
        detail: { leakedPrivateKey: true, match: `-----BEGIN ${label}-----` },
      });
      expect(JSON.stringify(result)).not.toContain("AAAA");
    }
  });

  it("finds a key inside a JSON credential, where the line break is an escape", () => {
    const content = `{"private_key": "-----BEGIN PRIVATE KEY-----\\n${body}\\n-----END PRIVATE KEY-----\\n"}`;
    const result = scanCryptoFile({ path: "service-account.json", content });
    expect(result.assets[0]).toMatchObject({ detail: { leakedPrivateKey: true } });
    expect(JSON.stringify(result)).not.toContain("AAAA");
  });

  it("does not take a header that is only a string constant for a key", () => {
    const content = `const marker = "-----BEGIN RSA PRIVATE KEY-----";\n`;
    expect(scanCryptoFile({ path: "pem.ts", content }).assets).toEqual([]);
  });

  it("does not take a placeholder for a key, but takes a block with no END line", () => {
    const placeholder = `placeholder="-----BEGIN OPENSSH PRIVATE KEY-----\\n...\\n-----END OPENSSH PRIVATE KEY-----"`;
    expect(scanCryptoFile({ path: "form.tsx", content: placeholder }).assets).toEqual([]);
    const stub = "-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n";
    expect(scanCryptoFile({ path: "stub.pem", content: stub }).assets).toEqual([]);
    const truncated = `-----BEGIN PRIVATE KEY-----\n${body}\n`;
    expect(scanCryptoFile({ path: "cut.pem", content: truncated }).assets).toHaveLength(1);
  });
});

describe("OpenSSH public keys", () => {
  it("reads the type, the RSA size and the ssh-keygen fingerprint", () => {
    expect(scanSshPublicKeys(text("ssh-rsa3072.pub"), "id_rsa.pub")[0]).toMatchObject({
      algorithm: "ssh-rsa",
      keySize: 3072,
      usage: "ssh-user-key",
      detail: { fingerprint: "SHA256:aSonzTFKvgsa5JrqfeUyvCbdFqlnRpElrATnMs1763c" },
    });
    expect(scanSshPublicKeys(text("ssh-ed25519.pub"), "id_ed25519.pub")[0]).toMatchObject({
      algorithm: "ssh-ed25519",
      detail: { fingerprint: "SHA256:jI2iexFAgWZUUvea1EDxpxSCQXiHjTXcKV765eqf3nQ" },
    });
  });

  it("decides whose key it is from the file it is in", () => {
    const key = text("ssh-ecdsa-p256.pub");
    const at = (path: string) => scanCryptoFile({ path, content: key }).assets[0]!;
    expect(at("etc/ssh/ssh_host_ecdsa_key.pub")).toMatchObject({
      usage: "ssh-host-key",
      priority: 2,
    });
    expect(at("home/.ssh/known_hosts")).toMatchObject({
      usage: "ssh-host-key",
      ruleId: "artifact.ssh-known-host",
    });
    expect(at("home/.ssh/authorized_keys")).toMatchObject({ usage: "ssh-user-key", priority: 3 });
    expect(at("deploy.pub")).toMatchObject({
      algorithm: "ECDSA",
      curve: "P-256",
      usage: "ssh-user-key",
    });
  });

  it("ignores a key type followed by something that is not that key", () => {
    const ed = text("ssh-ed25519.pub").split(" ")[1]!;
    expect(scanSshPublicKeys(`ssh-rsa ${ed}`, "x.pub")).toEqual([]);
    expect(scanSshPublicKeys("ssh-rsa AAAAnotakeynotakeynotakey", "x.pub")).toEqual([]);
  });
});
