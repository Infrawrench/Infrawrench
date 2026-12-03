import { describe, expect, it } from "vitest";
import {
  CNSA_2_0_TIMELINE,
  CRYPTO_ALGORITHMS,
  CRYPTO_USAGES,
  FAMILY_PATTERNS,
  NIST_IR_8547_TIMELINE,
  US_FEDERAL_PQC_DEADLINES,
  classifyCryptoAlgorithm,
  classifyCryptoAlgorithmList,
  cryptoAlgorithmLabel,
  cryptoPriority,
  lookupCryptoAlgorithm,
  normalizeAlgorithmName,
  type CryptoUsage,
  type QuantumStatus,
} from "..";

const classify = (algorithm: string, usage: CryptoUsage = "signature", keySize?: number) =>
  classifyCryptoAlgorithm({ algorithm, usage, keySize });

describe("classifier table", () => {
  // name, status, family, and the name the table gives it
  const cases: [string, QuantumStatus, string, string?][] = [
    ["RSA", "vulnerable", "rsa", "RSA"],
    ["rsaEncryption", "vulnerable", "rsa", "RSA"],
    ["RS256", "vulnerable", "rsa", "RSA"],
    ["PS384", "vulnerable", "rsa", "RSA-PSS"],
    ["SHA256withRSA", "vulnerable", "rsa", "RSA"],
    ["SHA256withRSA/PSS", "vulnerable", "rsa", "RSA-PSS"],
    ["RSA-OAEP-256", "vulnerable", "rsa", "RSA-OAEP"],
    ["RSA1_5", "vulnerable", "rsa", "RSA"],
    ["ssh-rsa", "vulnerable", "rsa", "RSA"],
    ["rsa-sha2-512", "vulnerable", "rsa", "RSA"],
    ["rsa-sha2-256-cert-v01@openssh.com", "vulnerable", "rsa", "RSA"],
    ["RSA_4096", "vulnerable", "rsa", "RSA"],
    ["RSA_SIGN_PSS_2048_SHA256", "vulnerable", "rsa", "RSA-PSS"],
    ["RSA_DECRYPT_OAEP_4096_SHA512", "vulnerable", "rsa", "RSA-OAEP"],
    ["TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256", "vulnerable", "rsa"],
    ["DSA", "vulnerable", "dsa", "DSA"],
    ["ssh-dss", "vulnerable", "dsa", "DSA"],
    ["DH", "vulnerable", "dh", "DH"],
    ["DiffieHellman", "vulnerable", "dh", "DH"],
    ["diffie-hellman-group14-sha256", "vulnerable", "dh", "DH"],
    ["ffdhe3072", "vulnerable", "dh", "DH"],
    ["ECDSA", "vulnerable", "ecdsa", "ECDSA"],
    ["ES256", "vulnerable", "ecdsa", "ECDSA"],
    ["ES256K", "vulnerable", "ecdsa", "ECDSA"],
    ["SHA256withECDSA", "vulnerable", "ecdsa", "ECDSA"],
    ["SHA256withECDSAinP1363Format", "vulnerable", "ecdsa", "ECDSA"],
    ["ecdsa-sha2-nistp256", "vulnerable", "ecdsa", "ECDSA"],
    ["sk-ecdsa-sha2-nistp256@openssh.com", "vulnerable", "ecdsa", "ECDSA"],
    ["EC_SIGN_P256_SHA256", "vulnerable", "ecdsa", "ECDSA"],
    ["ECDH", "vulnerable", "ecdh", "ECDH"],
    ["ECDH-ES+A256KW", "vulnerable", "ecdh", "ECDH"],
    ["ecdh-sha2-nistp384", "vulnerable", "ecdh", "ECDH"],
    ["KEM_ECDH_P256", "vulnerable", "ecdh", "ECDH"],
    ["Ed25519", "vulnerable", "eddsa", "Ed25519"],
    ["ssh-ed25519", "vulnerable", "eddsa", "Ed25519"],
    ["sk-ssh-ed25519@openssh.com", "vulnerable", "eddsa", "Ed25519"],
    ["EC_SIGN_ED25519", "vulnerable", "eddsa", "Ed25519"],
    ["ECC_NIST_EDWARDS25519", "vulnerable", "eddsa", "Ed25519"],
    ["Ed448", "vulnerable", "eddsa", "Ed448"],
    ["EdDSA", "vulnerable", "eddsa", "EdDSA"],
    ["X25519", "vulnerable", "xdh", "X25519"],
    ["x25519", "vulnerable", "xdh", "X25519"],
    ["curve25519-sha256@libssh.org", "vulnerable", "xdh", "X25519"],
    ["X448", "vulnerable", "xdh", "X448"],
    ["X25519MLKEM768", "hybrid", "hybrid-kem", "X25519MLKEM768"],
    ["SecP256r1MLKEM768", "hybrid", "hybrid-kem", "SecP256r1MLKEM768"],
    ["SecP384r1MLKEM1024", "hybrid", "hybrid-kem", "SecP384r1MLKEM1024"],
    ["MLKEM512X25519", "hybrid", "hybrid-kem"],
    ["MLKEM1024X448", "hybrid", "hybrid-kem"],
    ["curveSM2MLKEM768", "hybrid", "hybrid-kem"],
    ["X25519Kyber768Draft00", "hybrid", "hybrid-kem"],
    ["SecP256r1Kyber768Draft00", "hybrid", "hybrid-kem"],
    ["mlkem768x25519-sha256", "hybrid", "hybrid-kem", "mlkem768x25519-sha256"],
    ["mlkem768nistp256-sha256", "hybrid", "hybrid-kem"],
    ["mlkem1024nistp384-sha384", "hybrid", "hybrid-kem"],
    ["sntrup761x25519-sha512", "hybrid", "hybrid-kem", "sntrup761x25519-sha512"],
    ["sntrup761x25519-sha512@openssh.com", "hybrid", "hybrid-kem", "sntrup761x25519-sha512"],
    ["KEM_XWING", "hybrid", "hybrid-kem", "X-Wing"],
    ["MLDSA65-ECDSA-P256-SHA512", "hybrid", "hybrid-signature", "Composite ML-DSA"],
    ["id-MLDSA44-RSA2048-PSS-SHA256", "hybrid", "hybrid-signature", "Composite ML-DSA"],
    ["ssh-mldsa44-ed25519", "hybrid", "hybrid-signature"],
    ["ssh-mldsa87-p384", "hybrid", "hybrid-signature"],
    ["ML-KEM-768", "pq", "ml-kem", "ML-KEM-768"],
    ["MLKEM768", "pq", "ml-kem", "ML-KEM-768"],
    ["MLKEM1024", "pq", "ml-kem", "ML-KEM-1024"],
    ["ML_KEM_512", "pq", "ml-kem", "ML-KEM-512"],
    ["mlkem768-sha256", "pq", "ml-kem", "ML-KEM-768"],
    ["ML-DSA-65", "pq", "ml-dsa", "ML-DSA-65"],
    ["ML_DSA_87", "pq", "ml-dsa", "ML-DSA-87"],
    ["PQ_SIGN_ML_DSA_65", "pq", "ml-dsa", "ML-DSA-65"],
    ["PQ_SIGN_ML_DSA_44_EXTERNAL_MU", "pq", "ml-dsa", "ML-DSA-44"],
    ["ssh-mldsa-65", "pq", "ml-dsa", "ML-DSA-65"],
    ["SLH-DSA-SHA2-128s", "pq", "slh-dsa", "SLH-DSA-SHA2-128s"],
    ["SLH-DSA-SHAKE-256f", "pq", "slh-dsa", "SLH-DSA-SHAKE-256f"],
    ["PQ_SIGN_SLH_DSA_SHA2_128S", "pq", "slh-dsa", "SLH-DSA-SHA2-128s"],
    ["PQ_SIGN_HASH_SLH_DSA_SHA2_128S_SHA256", "pq", "slh-dsa", "SLH-DSA-SHA2-128s"],
    ["slh-dsa", "pq", "slh-dsa", "SLH-DSA"],
    ["LMS", "pq", "stateful-hash-signature", "LMS"],
    ["XMSS", "pq", "stateful-hash-signature", "XMSS"],
    ["AES-128", "not-affected", "symmetric", "AES-128"],
    ["AES-256", "not-affected", "symmetric", "AES-256"],
    ["aes256-gcm96", "not-affected", "symmetric", "AES-256"],
    ["AES_256_GCM", "not-affected", "symmetric", "AES-256"],
    ["TLS_AES_128_GCM_SHA256", "not-affected", "symmetric", "AES-128"],
    ["ChaCha20-Poly1305", "not-affected", "symmetric", "ChaCha20-Poly1305"],
    ["SHA-256", "not-affected", "hash", "SHA-256"],
    ["SHA-384", "not-affected", "hash", "SHA-384"],
    ["HMAC_SHA256", "not-affected", "mac", "HMAC"],
    ["HS256", "not-affected", "mac", "HMAC"],
    ["PBKDF2WithHmacSHA256", "not-affected", "kdf", "PBKDF2"],
    ["ELBSecurityPolicy-TLS13-1-2-2021-06", "unknown", "unknown"],
    ["SYMMETRIC_DEFAULT", "unknown", "unknown"],
    ["1.2.3.4.5", "unknown", "unknown"],
    ["", "unknown", "unknown", "unknown"],
  ];

  it.each(cases)("%s is %s (%s)", (name, status, family, algorithm) => {
    const result = classify(name);
    expect(result.status).toBe(status);
    expect(result.family).toBe(family);
    if (algorithm !== undefined) expect(result.algorithm).toBe(algorithm);
  });

  it("names a bare curve or EC key by what it is used for", () => {
    for (const name of ["secp256r1", "prime256v1", "P-256", "nistp256", "CurveP256", "EC"]) {
      expect(classify(name, "key-exchange")).toMatchObject({
        algorithm: "ECDH",
        status: "vulnerable",
      });
      expect(classify(name, "signature").algorithm).toBe("ECDSA");
      expect(classify(name, "stored-key").algorithm).toBe("EC");
    }
    expect(classify("prime256v1", "certificate")).toMatchObject({ curve: "P-256", keySize: 256 });
    expect(classify("ECC_SECG_P256K1", "stored-key")).toMatchObject({ curve: "secp256k1" });
    expect(classify("EC_prime256v1", "certificate")).toMatchObject({
      algorithm: "ECDSA",
      curve: "P-256",
    });
    expect(classify("ES384").curve).toBe("P-384");
    expect(classify("ES512").curve).toBe("P-521");
  });

  it("reads key sizes out of names and keeps the one it is given", () => {
    expect(classify("RSA_4096")).toMatchObject({ keySize: 4096, classicalSecurityBits: 128 });
    // The trailing number in an SSH name is the hash, never the key size.
    expect(classify("diffie-hellman-group16-sha512", "key-exchange").keySize).toBe(4096);
    expect(classify("diffie-hellman-group14-sha256", "key-exchange").keySize).toBe(2048);
    expect(classify("diffie-hellman-group1-sha1", "key-exchange").keySize).toBe(1024);
    expect(
      classify("diffie-hellman-group-exchange-sha256", "key-exchange").keySize,
    ).toBeUndefined();
    expect(classify("rsa-sha2-512").keySize).toBeUndefined();
    expect(classify("RSA_SIGN_PSS_2048_SHA256").keySize).toBe(2048);
    expect(classify("rsa-2048")).toMatchObject({ keySize: 2048, classicalSecurityBits: 112 });
    expect(classify("RSA", "signature", 1024)).toMatchObject({
      keySize: 1024,
      classicalSecurityBits: 80,
    });
    expect(classify("ffdhe3072", "key-exchange").keySize).toBe(3072);
    expect(classify("RSA-OAEP-256", "encryption").keySize).toBeUndefined();
  });

  it("gives AES-128 a note and not a finding", () => {
    const result = classify("AES-128", "encryption");
    expect(result.status).toBe("not-affected");
    expect(result.priority).toBe(4);
    expect(result.note).toMatch(/not a finding/);
    expect(classify("AES-256", "encryption").note).toBeUndefined();
  });

  it("marks the obsolete Kyber drafts", () => {
    expect(classify("X25519Kyber768Draft00").note).toMatch(/obsolete/);
    expect(classify("p384_kyber1024").note).toMatch(/obsolete/);
  });

  it("carries security levels and OIDs for the CBOM", () => {
    expect(classify("ML-KEM-768")).toMatchObject({
      nistQuantumSecurityLevel: 3,
      oid: "2.16.840.1.101.3.4.4.2",
    });
    expect(classify("ML-DSA-44")).toMatchObject({
      nistQuantumSecurityLevel: 2,
      oid: "2.16.840.1.101.3.4.3.17",
    });
    expect(classify("SLH-DSA-SHAKE-256f").oid).toBe("2.16.840.1.101.3.4.3.31");
    expect(classify("RSA")).toMatchObject({
      nistQuantumSecurityLevel: 0,
      oid: "1.2.840.113549.1.1.1",
    });
    expect(classify("Ed25519").oid).toBe("1.3.101.112");
  });

  it("has no alias claimed by two rows", () => {
    const owner = new Map<string, string>();
    for (const entry of CRYPTO_ALGORITHMS) {
      for (const alias of [entry.name, ...entry.aliases]) {
        const key = normalizeAlgorithmName(alias);
        expect(owner.get(key) ?? entry.name, `alias ${alias}`).toBe(entry.name);
        owner.set(key, entry.name);
      }
    }
  });

  it("points every family pattern at a row that exists", () => {
    const names = new Set(CRYPTO_ALGORITHMS.map((entry) => entry.name));
    for (const pattern of FAMILY_PATTERNS)
      expect(names.has(pattern.entry), pattern.entry).toBe(true);
  });

  it("looks every row up by its own name", () => {
    for (const entry of CRYPTO_ALGORITHMS) {
      expect(lookupCryptoAlgorithm(entry.name)?.entry.name, entry.name).toBe(entry.name);
    }
  });
});

describe("priority", () => {
  it("follows usage for what is vulnerable or unknown", () => {
    const expected: Record<CryptoUsage, number> = {
      "key-exchange": 1,
      encryption: 1,
      certificate: 2,
      "ssh-host-key": 2,
      "stored-key": 2,
      signature: 3,
      "ssh-user-key": 3,
      library: 4,
    };
    for (const usage of CRYPTO_USAGES) {
      expect(cryptoPriority(usage, "vulnerable"), usage).toBe(expected[usage]);
      expect(cryptoPriority(usage, "unknown"), usage).toBe(expected[usage]);
    }
  });

  it("raises a long-lived signing key to 2", () => {
    expect(cryptoPriority("signature", "vulnerable", "long")).toBe(2);
    expect(classifyCryptoAlgorithm({ algorithm: "RS256", usage: "signature" }).priority).toBe(3);
    expect(
      classifyCryptoAlgorithm({ algorithm: "RSA", usage: "signature", lifetime: "long" }).priority,
    ).toBe(2);
  });

  it("is 4 for anything with nothing to migrate", () => {
    for (const status of ["hybrid", "pq", "not-affected"] as const) {
      for (const usage of CRYPTO_USAGES) expect(cryptoPriority(usage, status)).toBe(4);
    }
  });

  it("keeps an unreadable algorithm urgent", () => {
    expect(classify("who-knows", "key-exchange")).toMatchObject({ status: "unknown", priority: 1 });
  });
});

describe("preference lists", () => {
  it("is hybrid only when a hybrid comes first, where order is preference", () => {
    const first = classifyCryptoAlgorithmList(["X25519MLKEM768", "X25519"], "key-exchange");
    expect(first).toMatchObject({
      status: "hybrid",
      algorithm: "X25519MLKEM768",
      priority: 4,
      hybridOffered: true,
    });

    const later = classifyCryptoAlgorithmList(["X25519", "X25519MLKEM768"], "key-exchange");
    expect(later).toMatchObject({
      status: "vulnerable",
      algorithm: "X25519",
      priority: 1,
      hybridOffered: true,
    });
    expect(later.note).toMatch(/offered but not preferred/);

    const none = classifyCryptoAlgorithmList(["X25519", "P-256"], "key-exchange");
    expect(none).toMatchObject({ status: "vulnerable", hybridOffered: false });
  });

  it("takes presence as enough where the implementation orders the list itself", () => {
    expect(
      classifyCryptoAlgorithmList(["X25519", "X25519MLKEM768"], "key-exchange", "any"),
    ).toMatchObject({
      status: "hybrid",
      algorithm: "X25519MLKEM768",
    });
  });

  it("is pq for a list of post-quantum entries only", () => {
    expect(classifyCryptoAlgorithmList(["MLKEM1024"], "key-exchange").status).toBe("pq");
    expect(classifyCryptoAlgorithmList(["MLKEM1024", "X25519"], "key-exchange").status).toBe(
      "hybrid",
    );
  });

  it("skips entries nothing recognises, and is unknown when none is", () => {
    expect(classifyCryptoAlgorithmList(["made-up", "X25519"], "key-exchange").status).toBe(
      "vulnerable",
    );
    expect(classifyCryptoAlgorithmList(["made-up"], "key-exchange")).toMatchObject({
      status: "unknown",
      priority: 1,
    });
    expect(classifyCryptoAlgorithmList([], "key-exchange").status).toBe("unknown");
  });
});

describe("labels and timelines", () => {
  it("labels an algorithm with its size or curve", () => {
    expect(cryptoAlgorithmLabel({ algorithm: "RSA", keySize: 2048 })).toBe("RSA-2048");
    expect(cryptoAlgorithmLabel({ algorithm: "ECDSA", curve: "P-256", keySize: 256 })).toBe(
      "ECDSA P-256",
    );
    expect(cryptoAlgorithmLabel({ algorithm: "ML-KEM-768" })).toBe("ML-KEM-768");
  });

  it("states the NIST IR 8547 dates with their source", () => {
    expect(NIST_IR_8547_TIMELINE.deprecatedAfter).toBe(2030);
    expect(NIST_IR_8547_TIMELINE.disallowedAfter).toBe(2035);
    expect(NIST_IR_8547_TIMELINE.source.url).toMatch(/^https:\/\/nvlpubs\.nist\.gov\//);
    expect(NIST_IR_8547_TIMELINE.source.published).toBe("2026-10-27");
  });

  it("states the federal and CNSA 2.0 dates with their sources", () => {
    expect(US_FEDERAL_PQC_DEADLINES.milestones.map((m) => m.date)).toEqual([
      "2030-12-31",
      "2031-12-31",
    ]);
    expect(CNSA_2_0_TIMELINE.milestones.map((m) => m.date)).toEqual([
      "2027-01-01",
      "2030-12-31",
      "2031-12-31",
    ]);
    for (const set of [US_FEDERAL_PQC_DEADLINES, CNSA_2_0_TIMELINE])
      expect(set.source.url).toMatch(/^https:\/\//);
  });
});
