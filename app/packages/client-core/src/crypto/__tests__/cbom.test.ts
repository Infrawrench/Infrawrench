import { describe, expect, it } from "vitest";
import {
  CBOM_SPEC_VERSION,
  SCANNER_VERSION,
  buildCryptoCbom,
  scanFiles,
  serializeCryptoCbom,
  type CbomComponent,
  type CryptoAsset,
} from "..";

import { keyText as text } from "./corpus-files";

const files = [
  {
    path: "src/keys.ts",
    content: [
      `import { generateKeyPairSync, createECDH, publicEncrypt } from "node:crypto";`,
      `generateKeyPairSync("rsa", { modulusLength: 2048 });`,
      `createECDH("prime256v1");`,
      `publicEncrypt(key, data);`,
    ].join("\n"),
  },
  {
    path: "src/pq.go",
    content: `package x\nimport "crypto/mlkem"\nvar k, _ = mlkem.GenerateKey768()\n`,
  },
  { path: "certs/ca.crt", content: text("rsa2048-ca.crt") },
  { path: "keys/signing.pem", content: text("ec-p384.pub.pem") },
  { path: "keys/id.pub", content: text("ssh-ed25519.pub") },
  {
    path: "keys/leaked.key",
    content:
      "-----BEGIN EC PRIVATE KEY-----\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n-----END EC PRIVATE KEY-----\n",
  },
  { path: "etc/nginx.conf", content: "ssl_ecdh_curve X25519MLKEM768:X25519;\n" },
  { path: "etc/sshd_config", content: "KexAlgorithms curve25519-sha256\n" },
];

const infrastructure: CryptoAsset[] = [
  {
    source: "infrastructure",
    location: {
      kind: "resource",
      pluginId: "p",
      accountId: "a",
      resourceTypeId: "kms-key",
      resourceId: "k1",
      field: "keySpec",
    },
    algorithm: "ML-DSA-65",
    usage: "stored-key",
    status: "pq",
    priority: 4,
    confidence: "confirmed",
    ruleId: "infrastructure.field",
    detail: {},
  },
  {
    source: "endpoint",
    location: { kind: "endpoint", host: "api.example.test", port: 443, protocol: "tls" },
    algorithm: "X25519",
    usage: "key-exchange",
    status: "vulnerable",
    priority: 1,
    confidence: "confirmed",
    ruleId: "endpoint.tls-group",
    detail: {},
  },
  {
    source: "held-key",
    location: { kind: "held-key", store: "ssh-keys", id: "key-1" },
    algorithm: "RSA",
    keySize: 4096,
    usage: "ssh-user-key",
    status: "vulnerable",
    priority: 3,
    confidence: "confirmed",
    ruleId: "held-key.ssh",
    detail: {},
  },
];

const assets = [...scanFiles(files).assets, ...infrastructure];
const bom = buildCryptoCbom(assets);
const byRef = new Map(bom.components.map((component) => [component["bom-ref"], component]));
const find = (predicate: (component: CbomComponent) => boolean) => bom.components.find(predicate)!;

// The enums of CycloneDX 1.7 (bom-1.7.schema.json and cryptography-defs.schema.json)
// for the fields this writes. A value outside them fails schema validation.
const PRIMITIVES = [
  "drbg",
  "mac",
  "block-cipher",
  "stream-cipher",
  "signature",
  "hash",
  "pke",
  "xof",
  "kdf",
  "key-agree",
  "kem",
  "ae",
  "combiner",
  "key-wrap",
  "other",
  "unknown",
];
const FUNCTIONS = [
  "generate",
  "keygen",
  "encrypt",
  "decrypt",
  "digest",
  "tag",
  "keyderive",
  "sign",
  "verify",
  "encapsulate",
  "decapsulate",
  "other",
  "unknown",
];
const ASSET_TYPES = ["algorithm", "certificate", "protocol", "related-crypto-material"];
const FAMILIES = [
  "RSAES-OAEP",
  "RSASSA-PSS",
  "DSA",
  "FFDH",
  "ECDH",
  "ECDSA",
  "EdDSA",
  "ElGamal",
  "ML-KEM",
  "ML-DSA",
  "SLH-DSA",
  "Composite-ML-DSA",
  "LMS",
  "XMSS",
  "AES",
  "ChaCha20",
  "3DES",
  "SHA-1",
  "SHA-2",
  "SHA-3",
  "MD5",
  "BLAKE2",
  "BLAKE3",
  "RIPEMD",
  "HMAC",
  "HKDF",
  "PBKDF2",
  "Argon2",
  "scrypt",
  "bcrypt",
];
const CURVES = [
  "nist/P-224",
  "nist/P-256",
  "nist/P-384",
  "nist/P-521",
  "secg/secp256k1",
  "brainpool/brainpoolP256r1",
  "brainpool/brainpoolP384r1",
  "brainpool/brainpoolP512r1",
  "other/Curve25519",
  "other/Curve448",
  "other/Ed25519",
  "other/Ed448",
];

describe("CBOM shape", () => {
  it("is a CycloneDX 1.7 document", () => {
    expect(CBOM_SPEC_VERSION).toBe("1.7");
    expect(bom).toMatchObject({
      bomFormat: "CycloneDX",
      specVersion: "1.7",
      version: 1,
      metadata: {
        tools: {
          components: [
            {
              type: "application",
              name: "Infrawrench cryptography inventory",
              version: SCANNER_VERSION,
            },
          ],
        },
      },
    });
    expect(bom.serialNumber).toBeUndefined();
    expect(bom.metadata.timestamp).toBeUndefined();
  });

  it("writes only fields and enum values the 1.7 schema has", () => {
    for (const component of bom.components) {
      expect(component.type).toBe("cryptographic-asset");
      expect(component.name).toMatch(/\S/);
      const crypto = component.cryptoProperties;
      expect(ASSET_TYPES).toContain(crypto.assetType);
      expect(
        Object.keys(crypto).every((key) =>
          [
            "assetType",
            "algorithmProperties",
            "certificateProperties",
            "relatedCryptoMaterialProperties",
            "protocolProperties",
            "oid",
          ].includes(key),
        ),
      ).toBe(true);
      const algorithm = crypto.algorithmProperties;
      if (algorithm) {
        expect(PRIMITIVES).toContain(algorithm.primitive);
        for (const fn of algorithm.cryptoFunctions) expect(FUNCTIONS).toContain(fn);
        if (algorithm.algorithmFamily !== undefined)
          expect(FAMILIES).toContain(algorithm.algorithmFamily);
        if (algorithm.ellipticCurve !== undefined)
          expect(CURVES).toContain(algorithm.ellipticCurve);
        if (algorithm.nistQuantumSecurityLevel !== undefined) {
          expect(algorithm.nistQuantumSecurityLevel).toBeGreaterThanOrEqual(0);
          expect(algorithm.nistQuantumSecurityLevel).toBeLessThanOrEqual(6);
        }
        // Deprecated in 1.7, and never written.
        expect(algorithm).not.toHaveProperty("curve");
      }
      expect(JSON.stringify(component.cryptoProperties)).not.toMatch(
        /"(?:algorithmRef|signatureAlgorithmRef|subjectPublicKeyRef|value)"/,
      );
    }
  });

  it("describes an algorithm with its primitive, parameter set, levels and OID", () => {
    const rsa = byRef.get("crypto/algorithm/rsa-2048-unknown")!;
    expect(rsa.name).toBe("RSA-2048");
    expect(rsa.cryptoProperties).toEqual({
      assetType: "algorithm",
      algorithmProperties: {
        primitive: "unknown",
        parameterSetIdentifier: "2048",
        cryptoFunctions: ["keygen"],
        classicalSecurityLevel: 112,
        nistQuantumSecurityLevel: 0,
      },
      oid: "1.2.840.113549.1.1.1",
    });
    expect(
      byRef.get("crypto/algorithm/rsa-pke")!.cryptoProperties.algorithmProperties,
    ).toMatchObject({
      primitive: "pke",
      cryptoFunctions: ["decrypt", "encrypt"],
    });
    expect(byRef.get("crypto/algorithm/ecdh-p-256")!.cryptoProperties.algorithmProperties).toEqual({
      primitive: "key-agree",
      algorithmFamily: "ECDH",
      ellipticCurve: "nist/P-256",
      cryptoFunctions: ["keyderive", "keygen"],
      classicalSecurityLevel: 128,
      nistQuantumSecurityLevel: 0,
    });
    expect(byRef.get("crypto/algorithm/ml-kem-768")!.cryptoProperties).toEqual({
      assetType: "algorithm",
      algorithmProperties: {
        primitive: "kem",
        algorithmFamily: "ML-KEM",
        parameterSetIdentifier: "768",
        cryptoFunctions: ["decapsulate", "encapsulate"],
        nistQuantumSecurityLevel: 3,
      },
      oid: "2.16.840.1.101.3.4.4.2",
    });
  });

  it("puts evidence.occurrences on the component an asset is", () => {
    expect(byRef.get("crypto/algorithm/rsa-2048-unknown")!.evidence).toEqual({
      occurrences: [
        {
          location: "src/keys.ts",
          line: 2,
          offset: 1,
          additionalContext: "js.node-crypto.generate-key-pair (static, confirmed)",
        },
      ],
    });
    const kms = find(
      (c) => c.evidence?.occurrences[0]?.location === "resource:p/kms-key/k1#keySpec",
    );
    expect(kms.cryptoProperties.relatedCryptoMaterialProperties).toMatchObject({ type: "key" });
    const endpoint = find(
      (c) => c.evidence?.occurrences[0]?.location === "tls://api.example.test:443",
    );
    expect(endpoint.cryptoProperties).toMatchObject({
      assetType: "protocol",
      protocolProperties: { type: "tls" },
    });
  });

  it("makes a certificate, a key and a protocol their own components, tied to an algorithm", () => {
    const certificate = find((c) => c.cryptoProperties.assetType === "certificate");
    expect(certificate.name).toBe("C=GB, O=Corpus Test, CN=Corpus Root CA");
    expect(certificate.cryptoProperties.certificateProperties).toEqual({
      certificateFormat: "X.509",
      relatedCryptographicAssets: [
        { type: "algorithm", ref: "crypto/algorithm/rsa-2048-signature" },
      ],
      subjectName: "C=GB, O=Corpus Test, CN=Corpus Root CA",
      issuerName: "C=GB, O=Corpus Test, CN=Corpus Root CA",
      notValidBefore: "2026-12-03T14:34:54Z",
      notValidAfter: "2036-11-30T14:34:54Z",
      fingerprint: {
        alg: "SHA-256",
        content: "de9eccf9e2fdb1da494d71149999404270e096c788c69b6f4d656dc7d71d0eac",
      },
    });

    const material = bom.components.filter(
      (c) => c.cryptoProperties.assetType === "related-crypto-material",
    );
    expect(
      material.map((c) => c.cryptoProperties.relatedCryptoMaterialProperties!.type).sort(),
    ).toEqual(["key", "key", "private-key", "public-key", "public-key"]);

    const tls = find((c) => c.cryptoProperties.protocolProperties?.cipherSuites !== undefined);
    expect(tls.cryptoProperties.protocolProperties).toEqual({
      type: "tls",
      relatedCryptographicAssets: [{ type: "algorithm", ref: "crypto/algorithm/x25519mlkem768" }],
      cipherSuites: [{ tlsGroups: ["X25519MLKEM768", "X25519"] }],
    });

    for (const dependency of bom.dependencies) {
      expect(byRef.has(dependency.ref)).toBe(true);
      for (const ref of dependency.dependsOn) {
        expect(byRef.get(ref)?.cryptoProperties.assetType).toBe("algorithm");
      }
    }
    for (const component of bom.components) {
      if (component.cryptoProperties.assetType === "algorithm") continue;
      expect(bom.dependencies.some((dependency) => dependency.ref === component["bom-ref"])).toBe(
        true,
      );
    }
  });

  it("carries status, priority and source as properties", () => {
    const x25519 = byRef.get("crypto/algorithm/x25519")!;
    expect(x25519.properties).toEqual([
      { name: "infrawrench:priority", value: "1" },
      { name: "infrawrench:quantum-status", value: "vulnerable" },
      { name: "infrawrench:source", value: "endpoint,static" },
    ]);
  });

  it("never writes key material", () => {
    const json = serializeCryptoCbom(bom);
    expect(json).not.toContain("AAAAAAAA");
    expect(json).not.toContain("BEGIN");
  });
});

describe("CBOM determinism", () => {
  it("gives the same bytes for the same assets in any order", () => {
    const reversed = buildCryptoCbom([...assets].reverse());
    expect(serializeCryptoCbom(reversed)).toBe(serializeCryptoCbom(bom));
  });

  it("sorts components and has unique refs", () => {
    const refs = bom.components.map((component) => component["bom-ref"]);
    expect(refs).toEqual([...refs].sort());
    expect(new Set(refs).size).toBe(refs.length);
  });

  it("has a timestamp, serial number and subject only when given", () => {
    const stamped = buildCryptoCbom(assets, {
      timestamp: "2026-12-03T00:00:00Z",
      serialNumber: "urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79",
      subject: { name: "acme/api", version: "abc123" },
    });
    expect(stamped.serialNumber).toBe("urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79");
    expect(stamped.metadata).toMatchObject({
      timestamp: "2026-12-03T00:00:00Z",
      component: { type: "application", name: "acme/api", version: "abc123" },
    });
    expect(stamped.components).toEqual(bom.components);
  });

  it("is an empty inventory for no assets", () => {
    expect(buildCryptoCbom([])).toMatchObject({ components: [], dependencies: [] });
  });
});
