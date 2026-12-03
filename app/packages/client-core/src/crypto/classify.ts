/**
 * Quantum status and priority of a cryptographic algorithm.
 *
 * One table, read by every source of the cryptography inventory: the static
 * scanner, the infrastructure inventory, the endpoint probes and the keys
 * Infrawrench holds. A source hands over the name it found (`"rsaEncryption"`,
 * `"ES256"`, `"ecdsa-sha2-nistp256"`, `"X25519MLKEM768"`), an optional key
 * size and what the key is used for, and gets back the same answer wherever
 * it runs.
 *
 * Two rules the rest of the feature leans on:
 *
 * - **Unknown is not safe.** A name nothing here recognises is `unknown`,
 *   which keeps its usage's priority and is counted and shown. Only a name
 *   that is positively a symmetric cipher, a hash, a MAC or a KDF is
 *   `not-affected`.
 * - **Priority follows what an attacker can do today.** Recorded traffic and
 *   stored ciphertext can be decrypted later, so key exchange and encryption
 *   come first; a signature only has to hold until it is checked.
 */

export type QuantumStatus = "vulnerable" | "hybrid" | "pq" | "not-affected" | "unknown";

export const QUANTUM_STATUSES: readonly QuantumStatus[] = [
  "vulnerable",
  "hybrid",
  "pq",
  "not-affected",
  "unknown",
];

/** What the key or algorithm is used for. `library` is a dependency signal only. */
export type CryptoUsage =
  | "key-exchange"
  | "encryption"
  | "signature"
  | "certificate"
  | "stored-key"
  | "ssh-host-key"
  | "ssh-user-key"
  | "library";

export const CRYPTO_USAGES: readonly CryptoUsage[] = [
  "key-exchange",
  "encryption",
  "signature",
  "certificate",
  "stored-key",
  "ssh-host-key",
  "ssh-user-key",
  "library",
];

/** 1 is the most urgent. */
export type CryptoPriority = 1 | 2 | 3 | 4;

export type CryptoFamily =
  | "rsa"
  | "dsa"
  | "dh"
  | "ecdsa"
  | "ecdh"
  | "ec"
  | "eddsa"
  | "xdh"
  /** Classical public-key cryptography whose exact algorithm the source could not read. */
  | "classical"
  | "hybrid-kem"
  | "hybrid-signature"
  | "ml-kem"
  | "ml-dsa"
  | "slh-dsa"
  | "stateful-hash-signature"
  | "other-pq"
  | "symmetric"
  | "hash"
  | "mac"
  | "kdf"
  | "unknown";

/** CycloneDX's `algorithmProperties.primitive` values this table uses. */
export type CryptoPrimitive =
  | "signature"
  | "pke"
  | "key-agree"
  | "kem"
  | "combiner"
  | "block-cipher"
  | "stream-cipher"
  | "ae"
  | "hash"
  | "xof"
  | "mac"
  | "kdf"
  | "other"
  | "unknown";

/** One row of the algorithm table. */
export interface CryptoAlgorithmEntry {
  /** The name every surface prints. */
  readonly name: string;
  readonly family: CryptoFamily;
  readonly status: QuantumStatus;
  /** Other spellings, compared after `normalizeAlgorithmName`. */
  readonly aliases: readonly string[];
  /** What the algorithm is, for the CBOM. Absent when it depends on the usage (RSA, EC). */
  readonly primitive?: CryptoPrimitive;
  /** CycloneDX 1.7 `algorithmFamily`, where the registry has one. */
  readonly cbomFamily?: string;
  readonly oid?: string;
  /** The curve the name implies (`ES256` is P-256). */
  readonly curve?: string;
  /** The key size in bits the name implies (`AES-128`, `ML-KEM-768` has none). */
  readonly keySize?: number;
  /** The parameter set, for the CBOM (`768` for ML-KEM-768). */
  readonly parameterSet?: string;
  /** Classical security in bits, when the name fixes it. */
  readonly classicalSecurityBits?: number;
  /** NIST post-quantum security category, 0 for none. */
  readonly nistQuantumSecurityLevel?: number;
  /** Something a reader should know that is not a finding. */
  readonly note?: string;
}

/** A named elliptic curve. */
export interface CryptoCurveEntry {
  readonly name: string;
  readonly aliases: readonly string[];
  /** Field size in bits, which is what a key of this curve is said to be. */
  readonly keySize: number;
  readonly classicalSecurityBits: number;
  readonly oid?: string;
  /** CycloneDX 1.7 `ellipticCurve` enum value. */
  readonly cbomCurve?: string;
}

export const CRYPTO_CURVES: readonly CryptoCurveEntry[] = [
  {
    name: "P-224",
    aliases: ["p224", "secp224r1", "nistp224", "curvep224", "nist224p"],
    keySize: 224,
    classicalSecurityBits: 112,
    oid: "1.3.132.0.33",
    cbomCurve: "nist/P-224",
  },
  {
    name: "P-256",
    aliases: ["p256", "prime256v1", "secp256r1", "nistp256", "curvep256", "ecp256", "nist256p"],
    keySize: 256,
    classicalSecurityBits: 128,
    oid: "1.2.840.10045.3.1.7",
    cbomCurve: "nist/P-256",
  },
  {
    name: "P-384",
    aliases: ["p384", "secp384r1", "nistp384", "curvep384", "ecp384", "nist384p"],
    keySize: 384,
    classicalSecurityBits: 192,
    oid: "1.3.132.0.34",
    cbomCurve: "nist/P-384",
  },
  {
    name: "P-521",
    aliases: ["p521", "secp521r1", "nistp521", "curvep521", "ecp521", "nist521p"],
    keySize: 521,
    classicalSecurityBits: 256,
    oid: "1.3.132.0.35",
    cbomCurve: "nist/P-521",
  },
  {
    name: "secp256k1",
    aliases: ["secp256k1", "k256", "p256k", "p256k1"],
    keySize: 256,
    classicalSecurityBits: 128,
    oid: "1.3.132.0.10",
    cbomCurve: "secg/secp256k1",
  },
  {
    name: "brainpoolP256r1",
    aliases: ["brainpoolp256r1"],
    keySize: 256,
    classicalSecurityBits: 128,
    oid: "1.3.36.3.3.2.8.1.1.7",
    cbomCurve: "brainpool/brainpoolP256r1",
  },
  {
    name: "brainpoolP384r1",
    aliases: ["brainpoolp384r1"],
    keySize: 384,
    classicalSecurityBits: 192,
    oid: "1.3.36.3.3.2.8.1.1.11",
    cbomCurve: "brainpool/brainpoolP384r1",
  },
  {
    name: "brainpoolP512r1",
    aliases: ["brainpoolp512r1"],
    keySize: 512,
    classicalSecurityBits: 256,
    oid: "1.3.36.3.3.2.8.1.1.13",
    cbomCurve: "brainpool/brainpoolP512r1",
  },
  {
    name: "Curve25519",
    aliases: ["curve25519"],
    keySize: 256,
    classicalSecurityBits: 128,
    cbomCurve: "other/Curve25519",
  },
  {
    name: "Curve448",
    aliases: ["curve448"],
    keySize: 448,
    classicalSecurityBits: 224,
    cbomCurve: "other/Curve448",
  },
  {
    name: "Ed25519",
    aliases: [],
    keySize: 256,
    classicalSecurityBits: 128,
    cbomCurve: "other/Ed25519",
  },
  {
    name: "Ed448",
    aliases: [],
    keySize: 448,
    classicalSecurityBits: 224,
    cbomCurve: "other/Ed448",
  },
];

const AES_128_NOTE =
  "AES-128 is not a finding. NIST IR 8547 places every approved symmetric primitive with at least 128 bits of classical security in post-quantum category 1 or above. CNSA 2.0 asks for AES-256 on national security systems.";

const RUNTIME_KEY_NOTE =
  "The key type is chosen at run time. Every key type this API accepts is quantum-vulnerable.";

const NOT_NIST_NOTE = "Post-quantum, but not a NIST standard.";

const KYBER_DRAFT_NOTE =
  "An obsolete pre-standard hybrid built on Kyber, replaced by the ML-KEM groups of RFC 10024.";

const SSH_HYBRID_NOTE = "A hybrid SSH key exchange: a post-quantum KEM combined with ECDH.";

function hash(
  name: string,
  aliases: string[],
  cbomFamily: string,
  extra: Partial<CryptoAlgorithmEntry> = {},
): CryptoAlgorithmEntry {
  return {
    name,
    family: "hash",
    status: "not-affected",
    aliases,
    primitive: "hash",
    cbomFamily,
    ...extra,
  };
}

function mlKem(set: 512 | 768 | 1024, level: number, oidArc: number): CryptoAlgorithmEntry {
  return {
    name: `ML-KEM-${set}`,
    family: "ml-kem",
    status: "pq",
    aliases: [`mlkem${set}`, `kyber${set}`, `idalgmlkem${set}`, `idmlkem${set}`],
    primitive: "kem",
    cbomFamily: "ML-KEM",
    oid: `2.16.840.1.101.3.4.4.${oidArc}`,
    parameterSet: String(set),
    nistQuantumSecurityLevel: level,
  };
}

function mlDsa(set: 44 | 65 | 87, level: number, oidArc: number): CryptoAlgorithmEntry {
  return {
    name: `ML-DSA-${set}`,
    family: "ml-dsa",
    status: "pq",
    aliases: [`mldsa${set}`, `idmldsa${set}`, `dilithium${set === 44 ? 2 : set === 65 ? 3 : 5}`],
    primitive: "signature",
    cbomFamily: "ML-DSA",
    oid: `2.16.840.1.101.3.4.3.${oidArc}`,
    parameterSet: String(set),
    nistQuantumSecurityLevel: level,
  };
}

const SLH_DSA_SETS = [
  "sha2-128s",
  "sha2-128f",
  "sha2-192s",
  "sha2-192f",
  "sha2-256s",
  "sha2-256f",
  "shake-128s",
  "shake-128f",
  "shake-192s",
  "shake-192f",
  "shake-256s",
  "shake-256f",
] as const;

/** SLH-DSA's twelve parameter sets; their OIDs are consecutive (RFC 9909). */
const SLH_DSA_ENTRIES: CryptoAlgorithmEntry[] = SLH_DSA_SETS.map((set, index) => {
  const strength = Number(/(\d{3})/.exec(set)![1]);
  const upper = set.replace("sha2", "SHA2").replace("shake", "SHAKE");
  return {
    name: `SLH-DSA-${upper}`,
    family: "slh-dsa",
    status: "pq",
    aliases: [`slhdsa${set.replace("-", "")}`, `idslhdsa${set.replace("-", "")}`],
    primitive: "signature",
    cbomFamily: "SLH-DSA",
    oid: `2.16.840.1.101.3.4.3.${20 + index}`,
    parameterSet: upper,
    nistQuantumSecurityLevel: strength === 128 ? 1 : strength === 192 ? 3 : 5,
  };
});

function hybridKem(
  name: string,
  aliases: string[],
  level: number,
  note?: string,
): CryptoAlgorithmEntry {
  return {
    name,
    family: "hybrid-kem",
    status: "hybrid",
    aliases,
    primitive: "combiner",
    nistQuantumSecurityLevel: level,
    ...(note ? { note } : {}),
  };
}

/**
 * The algorithm table. A name is looked up here first (by `name` and
 * `aliases`, normalised); `FAMILY_PATTERNS` below then catches the spellings
 * no list could enumerate (`RSA_4096`, `ecdsa-sha2-nistp384`,
 * `TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256`).
 */
export const CRYPTO_ALGORITHMS: readonly CryptoAlgorithmEntry[] = [
  // Quantum-vulnerable public-key cryptography.
  {
    name: "RSA",
    family: "rsa",
    status: "vulnerable",
    aliases: [
      "rsaencryption",
      "sshrsa",
      "rsakey",
      "rsasha1",
      "rsasha256",
      "rsasha384",
      "rsasha512",
      "rsasha2256",
      "rsasha2512",
      "rsassapkcs1v15",
      "rsaespkcs1v15",
      "rsa15",
      "rsapkcs1",
      "rs256",
      "rs384",
      "rs512",
      "sha1withrsa",
      "sha224withrsa",
      "sha256withrsa",
      "sha384withrsa",
      "sha512withrsa",
      "sha1withrsaencryption",
      "sha256withrsaencryption",
      "sha384withrsaencryption",
      "sha512withrsaencryption",
      "md5withrsa",
    ],
    oid: "1.2.840.113549.1.1.1",
  },
  {
    name: "RSA-PSS",
    family: "rsa",
    status: "vulnerable",
    aliases: ["rsassapss", "ps256", "ps384", "ps512", "rsapsspss", "rsapssrsae"],
    primitive: "signature",
    cbomFamily: "RSASSA-PSS",
    oid: "1.2.840.113549.1.1.10",
  },
  {
    name: "RSA-OAEP",
    family: "rsa",
    status: "vulnerable",
    aliases: ["rsaesoaep", "rsaoaep256", "rsaoaep384", "rsaoaep512", "rsaoaepsha256"],
    primitive: "pke",
    cbomFamily: "RSAES-OAEP",
    oid: "1.2.840.113549.1.1.7",
  },
  {
    name: "DSA",
    family: "dsa",
    status: "vulnerable",
    aliases: ["dss", "sshdss", "sha1withdsa", "sha256withdsa", "dsakey", "dsskey"],
    primitive: "signature",
    cbomFamily: "DSA",
    oid: "1.2.840.10040.4.1",
  },
  {
    name: "DH",
    family: "dh",
    status: "vulnerable",
    aliases: ["diffiehellman", "dhe", "edh", "ffdh", "ffdhe", "dhkeyagreement", "dhpublicnumber"],
    primitive: "key-agree",
    cbomFamily: "FFDH",
    oid: "1.2.840.113549.1.3.1",
  },
  {
    name: "ECDSA",
    family: "ecdsa",
    status: "vulnerable",
    aliases: ["ecdsakey", "sha1withecdsa", "sha224withecdsa", "ecdsawithsha1"],
    primitive: "signature",
    cbomFamily: "ECDSA",
  },
  {
    name: "ECDH",
    family: "ecdh",
    status: "vulnerable",
    aliases: ["ecdhe", "ecdhes", "ecdiffiehellman", "ecmqv"],
    primitive: "key-agree",
    cbomFamily: "ECDH",
  },
  {
    name: "EC",
    family: "ec",
    status: "vulnerable",
    aliases: ["ecc", "ecpublickey", "idecpublickey", "ellipticcurve", "ecies", "sm2", "eckey"],
    oid: "1.2.840.10045.2.1",
  },
  {
    name: "Ed25519",
    family: "eddsa",
    status: "vulnerable",
    aliases: ["sshed25519", "ed25519ph", "ed25519ctx", "ed25519key", "sksshed25519"],
    primitive: "signature",
    cbomFamily: "EdDSA",
    oid: "1.3.101.112",
    curve: "Ed25519",
    keySize: 256,
    classicalSecurityBits: 128,
  },
  {
    name: "Ed448",
    family: "eddsa",
    status: "vulnerable",
    aliases: ["ed448ph"],
    primitive: "signature",
    cbomFamily: "EdDSA",
    oid: "1.3.101.113",
    curve: "Ed448",
    keySize: 448,
    classicalSecurityBits: 224,
  },
  {
    name: "EdDSA",
    family: "eddsa",
    status: "vulnerable",
    aliases: ["edwardscurve", "okp"],
    primitive: "signature",
    cbomFamily: "EdDSA",
  },
  {
    name: "X25519",
    family: "xdh",
    status: "vulnerable",
    aliases: ["curve25519", "curve25519sha256", "xdh", "ecdhx25519"],
    primitive: "key-agree",
    cbomFamily: "ECDH",
    oid: "1.3.101.110",
    curve: "Curve25519",
    keySize: 256,
    classicalSecurityBits: 128,
  },
  {
    name: "X448",
    family: "xdh",
    status: "vulnerable",
    aliases: ["curve448", "curve448sha512"],
    primitive: "key-agree",
    cbomFamily: "ECDH",
    oid: "1.3.101.111",
    curve: "Curve448",
    keySize: 448,
    classicalSecurityBits: 224,
  },
  {
    name: "ElGamal",
    family: "classical",
    status: "vulnerable",
    aliases: [],
    primitive: "pke",
    cbomFamily: "ElGamal",
  },
  {
    name: "Classical public key",
    family: "classical",
    status: "vulnerable",
    aliases: ["classicalasymmetric", "classicalpublickey"],
    note: RUNTIME_KEY_NOTE,
  },

  // Hybrids: a classical and a post-quantum algorithm together.
  hybridKem("X25519MLKEM768", ["x25519mlkem768"], 3),
  hybridKem("SecP256r1MLKEM768", ["secp256r1mlkem768", "p256mlkem768"], 3),
  hybridKem("SecP384r1MLKEM1024", ["secp384r1mlkem1024", "p384mlkem1024"], 5),
  hybridKem("SecP256r1MLKEM512", ["secp256r1mlkem512"], 1),
  hybridKem("MLKEM512X25519", ["mlkem512x25519"], 1),
  hybridKem("MLKEM1024X448", ["mlkem1024x448"], 5),
  hybridKem("curveSM2MLKEM768", ["curvesm2mlkem768"], 3),
  hybridKem(
    "X25519Kyber768Draft00",
    ["x25519kyber768draft00", "x25519kyber768"],
    3,
    KYBER_DRAFT_NOTE,
  ),
  hybridKem(
    "SecP256r1Kyber768Draft00",
    ["secp256r1kyber768draft00", "p256kyber768draft00"],
    3,
    KYBER_DRAFT_NOTE,
  ),
  hybridKem("mlkem768x25519-sha256", ["mlkem768x25519sha256"], 3, SSH_HYBRID_NOTE),
  hybridKem("mlkem768nistp256-sha256", ["mlkem768nistp256sha256"], 3, SSH_HYBRID_NOTE),
  hybridKem("mlkem1024nistp384-sha384", ["mlkem1024nistp384sha384"], 5, SSH_HYBRID_NOTE),
  hybridKem(
    "sntrup761x25519-sha512",
    ["sntrup761x25519sha512"],
    0,
    "A hybrid SSH key exchange built on Streamlined NTRU Prime, which is post-quantum but not a NIST standard.",
  ),
  hybridKem("X-Wing", ["xwing", "xwingmlkem768x25519", "kemxwing"], 3),
  {
    name: "Hybrid signature",
    family: "hybrid-signature",
    status: "hybrid",
    aliases: ["hybridsignature", "hybridsig"],
    primitive: "signature",
    note: "A post-quantum signature combined with a classical one.",
  },
  {
    name: "Composite ML-DSA",
    family: "hybrid-signature",
    status: "hybrid",
    aliases: ["compositemldsa", "compositesignature"],
    primitive: "signature",
    cbomFamily: "Composite-ML-DSA",
  },

  // Post-quantum.
  {
    name: "ML-KEM",
    family: "ml-kem",
    status: "pq",
    aliases: ["mlkem", "kyber", "fips203"],
    primitive: "kem",
    cbomFamily: "ML-KEM",
  },
  mlKem(512, 1, 1),
  mlKem(768, 3, 2),
  mlKem(1024, 5, 3),
  {
    name: "ML-DSA",
    family: "ml-dsa",
    status: "pq",
    aliases: ["mldsa", "dilithium", "fips204"],
    primitive: "signature",
    cbomFamily: "ML-DSA",
  },
  mlDsa(44, 2, 17),
  mlDsa(65, 3, 18),
  mlDsa(87, 5, 19),
  {
    name: "SLH-DSA",
    family: "slh-dsa",
    status: "pq",
    aliases: ["slhdsa", "sphincs", "sphincsplus", "fips205"],
    primitive: "signature",
    cbomFamily: "SLH-DSA",
  },
  ...SLH_DSA_ENTRIES,
  {
    name: "LMS",
    family: "stateful-hash-signature",
    status: "pq",
    aliases: ["hss", "hsslms", "lmshss", "idalghsslmshashsig"],
    primitive: "signature",
    cbomFamily: "LMS",
    oid: "1.2.840.113549.1.9.16.3.17",
  },
  {
    name: "XMSS",
    family: "stateful-hash-signature",
    status: "pq",
    aliases: ["xmssmt", "xmsshashsig"],
    primitive: "signature",
    cbomFamily: "XMSS",
  },
  {
    name: "FN-DSA",
    family: "other-pq",
    status: "pq",
    aliases: ["fndsa", "falcon", "falcon512", "falcon1024", "fips206"],
    primitive: "signature",
    note: "Post-quantum. FIPS 206 was still a draft when this table was written.",
  },
  {
    name: "HQC",
    family: "other-pq",
    status: "pq",
    aliases: ["hqc128", "hqc192", "hqc256"],
    primitive: "kem",
    note: "Post-quantum. NIST selected HQC in 2025; its standard was not final when this table was written.",
  },
  {
    name: "FrodoKEM",
    family: "other-pq",
    status: "pq",
    aliases: ["frodo", "frodokem640", "frodokem976", "frodokem1344"],
    primitive: "kem",
    note: NOT_NIST_NOTE,
  },
  {
    name: "Classic McEliece",
    family: "other-pq",
    status: "pq",
    aliases: ["classicmceliece", "mceliece"],
    primitive: "kem",
    note: NOT_NIST_NOTE,
  },
  {
    name: "sntrup761",
    family: "other-pq",
    status: "pq",
    aliases: ["ntruprime", "sntrup"],
    primitive: "kem",
    note: NOT_NIST_NOTE,
  },

  // Not affected: symmetric ciphers, hashes, MACs and KDFs.
  {
    name: "AES-128",
    family: "symmetric",
    status: "not-affected",
    aliases: ["aes128", "aes128gcm", "aes128cbc", "aes128ctr", "aes128ccm", "a128gcm", "a128kw"],
    primitive: "block-cipher",
    cbomFamily: "AES",
    keySize: 128,
    parameterSet: "128",
    classicalSecurityBits: 128,
    nistQuantumSecurityLevel: 1,
    note: AES_128_NOTE,
  },
  {
    name: "AES-192",
    family: "symmetric",
    status: "not-affected",
    aliases: ["aes192", "aes192gcm", "aes192cbc", "a192gcm", "a192kw"],
    primitive: "block-cipher",
    cbomFamily: "AES",
    keySize: 192,
    parameterSet: "192",
    classicalSecurityBits: 192,
    nistQuantumSecurityLevel: 3,
  },
  {
    name: "AES-256",
    family: "symmetric",
    status: "not-affected",
    aliases: ["aes256", "aes256gcm", "aes256cbc", "aes256ctr", "aes256ccm", "a256gcm", "a256kw"],
    primitive: "block-cipher",
    cbomFamily: "AES",
    keySize: 256,
    parameterSet: "256",
    classicalSecurityBits: 256,
    nistQuantumSecurityLevel: 5,
  },
  {
    name: "AES",
    family: "symmetric",
    status: "not-affected",
    aliases: ["rijndael", "aesgcm", "aescbc", "aesctr", "aesccm", "aeskw"],
    primitive: "block-cipher",
    cbomFamily: "AES",
  },
  {
    name: "ChaCha20-Poly1305",
    family: "symmetric",
    status: "not-affected",
    aliases: ["chacha20poly1305", "xchacha20poly1305", "chachapoly"],
    primitive: "ae",
    cbomFamily: "ChaCha20",
    keySize: 256,
    classicalSecurityBits: 256,
    nistQuantumSecurityLevel: 5,
  },
  {
    name: "ChaCha20",
    family: "symmetric",
    status: "not-affected",
    aliases: ["chacha", "xchacha20", "salsa20", "xsalsa20"],
    primitive: "stream-cipher",
    cbomFamily: "ChaCha20",
    keySize: 256,
    classicalSecurityBits: 256,
  },
  {
    name: "3DES",
    family: "symmetric",
    status: "not-affected",
    aliases: ["tripledes", "desede", "tdea", "des3", "desede3", "des"],
    primitive: "block-cipher",
    cbomFamily: "3DES",
    note: "Not a quantum finding, but weak against classical attack and disallowed by NIST.",
  },
  {
    name: "Camellia",
    family: "symmetric",
    status: "not-affected",
    aliases: ["camellia128", "camellia256", "aria", "sm4", "blowfish", "twofish", "rc4"],
    primitive: "block-cipher",
  },
  hash("SHA-1", ["sha1", "sha"], "SHA-1", {
    note: "Not a quantum finding, but broken for collisions under classical attack.",
  }),
  hash("SHA-224", ["sha224", "sha2224"], "SHA-2"),
  hash("SHA-256", ["sha256", "sha2256", "sha2"], "SHA-2", {
    parameterSet: "256",
    oid: "2.16.840.1.101.3.4.2.1",
    classicalSecurityBits: 128,
    nistQuantumSecurityLevel: 2,
  }),
  hash("SHA-384", ["sha384", "sha2384"], "SHA-2", {
    parameterSet: "384",
    oid: "2.16.840.1.101.3.4.2.2",
    classicalSecurityBits: 192,
    nistQuantumSecurityLevel: 4,
  }),
  hash("SHA-512", ["sha512", "sha2512", "sha512256", "sha512224"], "SHA-2", {
    parameterSet: "512",
    oid: "2.16.840.1.101.3.4.2.3",
    classicalSecurityBits: 256,
    nistQuantumSecurityLevel: 5,
  }),
  hash(
    "SHA-3",
    ["sha3", "sha3224", "sha3256", "sha3384", "sha3512", "keccak", "keccak256"],
    "SHA-3",
  ),
  {
    ...hash("SHAKE", ["shake128", "shake256", "cshake128", "cshake256"], "SHA-3"),
    primitive: "xof",
  },
  hash("MD5", ["md5", "md4", "md2"], "MD5", {
    note: "Not a quantum finding, but broken under classical attack.",
  }),
  hash("BLAKE2", ["blake2b", "blake2s", "blake2b512", "blake2s256"], "BLAKE2"),
  hash("BLAKE3", [], "BLAKE3"),
  hash("RIPEMD-160", ["ripemd160", "ripemd", "sm3", "whirlpool"], "RIPEMD"),
  {
    name: "HMAC",
    family: "mac",
    status: "not-affected",
    aliases: ["hmacsha1", "hmacsha256", "hmacsha384", "hmacsha512", "hs256", "hs384", "hs512"],
    primitive: "mac",
    cbomFamily: "HMAC",
  },
  {
    name: "Poly1305",
    family: "mac",
    status: "not-affected",
    aliases: ["cmac", "gmac", "kmac", "kmac128", "kmac256", "siphash", "umac"],
    primitive: "mac",
  },
  {
    name: "HKDF",
    family: "kdf",
    status: "not-affected",
    aliases: ["hkdfsha256", "hkdfsha384", "hkdfsha512"],
    primitive: "kdf",
    cbomFamily: "HKDF",
  },
  {
    name: "PBKDF2",
    family: "kdf",
    status: "not-affected",
    aliases: ["pbkdf2hmacsha256", "pbkdf2withhmacsha256", "pbkdf2withhmacsha1", "pbkdf2hmac"],
    primitive: "kdf",
    cbomFamily: "PBKDF2",
  },
  {
    name: "Argon2",
    family: "kdf",
    status: "not-affected",
    aliases: ["argon2id", "argon2i", "argon2d"],
    primitive: "kdf",
    cbomFamily: "Argon2",
  },
  {
    name: "scrypt",
    family: "kdf",
    status: "not-affected",
    aliases: [],
    primitive: "kdf",
    cbomFamily: "scrypt",
  },
  {
    name: "bcrypt",
    family: "kdf",
    status: "not-affected",
    aliases: [],
    primitive: "kdf",
    cbomFamily: "bcrypt",
  },
];

/**
 * A name as the table compares it: lowercase, an OpenSSH `@host` suffix and
 * certificate marker dropped, then letters and digits only. `ML-KEM-768`,
 * `ml_kem_768` and `MLKEM768` are one name.
 */
export function normalizeAlgorithmName(name: string): string {
  return name
    .toLowerCase()
    .replace(/@[a-z0-9.-]+$/, "")
    .replace(/-cert-v\d\d$/, "")
    .replace(/[^a-z0-9]+/g, "");
}

const ENTRY_BY_ALIAS: ReadonlyMap<string, CryptoAlgorithmEntry> = (() => {
  const map = new Map<string, CryptoAlgorithmEntry>();
  for (const entry of CRYPTO_ALGORITHMS) {
    for (const alias of [entry.name, ...entry.aliases]) {
      const key = normalizeAlgorithmName(alias);
      if (!map.has(key)) map.set(key, entry);
    }
  }
  return map;
})();

const ENTRY_BY_NAME: ReadonlyMap<string, CryptoAlgorithmEntry> = new Map(
  CRYPTO_ALGORITHMS.map((entry) => [entry.name, entry]),
);

const CURVE_BY_ALIAS: ReadonlyMap<string, CryptoCurveEntry> = (() => {
  const map = new Map<string, CryptoCurveEntry>();
  for (const curve of CRYPTO_CURVES) {
    for (const alias of [curve.name, ...curve.aliases])
      map.set(normalizeAlgorithmName(alias), curve);
  }
  return map;
})();

/** Longest alias first, so `secp256k1` is not read as a prefix of something shorter. */
const CURVE_ALIASES_BY_LENGTH: readonly string[] = [...CURVE_BY_ALIAS.keys()]
  .filter((alias) => alias !== "ed25519" && alias !== "ed448")
  .sort((a, b) => b.length - a.length || (a < b ? -1 : 1));

/** The curve a name is, or names (`prime256v1`, `NID_secp384r1`, `nistP256`). */
export function lookupCryptoCurve(name: string): CryptoCurveEntry | undefined {
  const flat = normalizeAlgorithmName(name).replace(/^nid/, "").replace(/^x962/, "");
  return CURVE_BY_ALIAS.get(flat);
}

function curveWithin(flat: string): CryptoCurveEntry | undefined {
  for (const alias of CURVE_ALIASES_BY_LENGTH) {
    if (flat.includes(alias)) return CURVE_BY_ALIAS.get(alias);
  }
  return undefined;
}

interface FamilyPattern {
  /** The table row a match resolves to. */
  readonly entry: string;
  /** Tested against the normalised name. */
  readonly flat?: RegExp;
  /** Tested against each word of the name (split on punctuation and on `with`). */
  readonly word?: RegExp;
}

/**
 * The spellings no alias list could enumerate, in the order they are tried.
 * Hybrids come before post-quantum names and those before classical ones
 * (`ML-DSA` has the word `dsa` in it); public-key families come before
 * symmetric ones, so a TLS 1.2 cipher suite name reads as its key exchange.
 */
export const FAMILY_PATTERNS: readonly FamilyPattern[] = [
  {
    entry: "Composite ML-DSA",
    flat: /^(?=.*(?:mldsa|dilithium|slhdsa|falcon))(?=.*(?:rsa|ecdsa|ed25519|ed448|p256|p384|composite))/,
  },
  { entry: "ML-KEM", flat: /mlkem|kyber/ },
  { entry: "ML-DSA", flat: /mldsa|dilithium/ },
  { entry: "SLH-DSA", flat: /slhdsa|sphincs/ },
  { entry: "FN-DSA", flat: /fndsa|falcon/ },
  { entry: "XMSS", flat: /^xmss/ },
  { entry: "LMS", flat: /^lms|^hss/, word: /^(?:lms|hss)$/ },
  { entry: "FrodoKEM", flat: /frodo/ },
  { entry: "Classic McEliece", flat: /mceliece/ },
  { entry: "HQC", flat: /^hqc/ },
  { entry: "sntrup761", flat: /sntrup|ntruprime/ },
  { entry: "RSA-OAEP", flat: /rsa.*oaep|oaep.*rsa/ },
  { entry: "RSA-PSS", flat: /rsa.*pss|pss.*rsa/ },
  { entry: "RSA", flat: /^rsa|rsa$|rsaencryption|withrsa/, word: /^(?:rsa\d*|rs\d{3})$/ },
  { entry: "Ed25519", flat: /ed25519|edwards25519/ },
  { entry: "Ed448", flat: /ed448|edwards448/ },
  { entry: "ECDSA", flat: /^ecdsa|ecdsa$|^ecsign|withecdsa/, word: /^(?:ecdsa|es\d{3}k?)$/ },
  { entry: "ECDH", flat: /^ecdh/, word: /^(?:ecdhe?|ecmqv)$/ },
  { entry: "EdDSA", word: /^eddsa$/ },
  { entry: "X25519", flat: /x25519|curve25519/ },
  { entry: "X448", flat: /x448|curve448/ },
  {
    entry: "EC",
    flat: /^ecc|^ecp|^ecsecp|^ecbrainpool|^secp|^nistp|^prime\d|^brainpool/,
    word: /^(?:ec|ecc|ecies|sm2)$/,
  },
  {
    entry: "DH",
    flat: /^diffiehellman|^ffdhe|^dhkem|^dhgroup|^dh\d|^modp/,
    word: /^(?:dh|dhe|edh|ffdhe\d+|modp\d+)$/,
  },
  { entry: "DSA", flat: /withdsa/, word: /^(?:dsa|dss)$/ },
  { entry: "ElGamal", flat: /elgamal/ },
  { entry: "AES", flat: /^aes|^a(?:128|192|256)(?:gcm|kw|cbc)/, word: /^aes\d*$/ },
  { entry: "ChaCha20-Poly1305", flat: /chacha20poly1305/ },
  { entry: "ChaCha20", flat: /chacha|salsa20/ },
  { entry: "3DES", flat: /^3des|tripledes|desede/ },
  { entry: "Camellia", flat: /^camellia|^aria|^sm4|^blowfish|^twofish|^rc4/ },
  { entry: "HMAC", flat: /^hmac|^hs(?:256|384|512)$/ },
  { entry: "HKDF", flat: /^hkdf/ },
  { entry: "PBKDF2", flat: /^pbkdf/ },
  { entry: "Argon2", flat: /^argon2/ },
  { entry: "SHAKE", flat: /^c?shake/ },
  { entry: "SHA-3", flat: /^sha3|^keccak/ },
  { entry: "SHA-512", flat: /^sha2?512/ },
  { entry: "SHA-384", flat: /^sha2?384/ },
  { entry: "SHA-256", flat: /^sha2?256/ },
  { entry: "SHA-1", flat: /^sha1/ },
  { entry: "BLAKE2", flat: /^blake2/ },
  { entry: "Poly1305", flat: /^poly1305|^[cgk]mac/ },
];

const PQ_KEM = /mlkem|kyber|sntrup|frodo|hqc|mceliece|ntruprime/;
const CLASSICAL_KEX = /x25519|x448|secp\d|nistp\d|p256|p384|p521|ecdh|curve25519|curve448|sm2/;

const RSA_SIZES = new Set([512, 768, 1024, 1536, 2048, 3072, 4096, 6144, 7680, 8192, 15360, 16384]);
const AES_SIZES = new Set([128, 192, 256]);

function wordsOf(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/@[a-z0-9.-]+$/, "")
    .split(/[^a-z0-9]+|with/)
    .filter((word) => word.length > 0);
}

/** What a name resolved to, before the usage is applied. */
export interface ResolvedCryptoAlgorithm {
  readonly entry: CryptoAlgorithmEntry;
  readonly curve?: CryptoCurveEntry;
  /** A key size read out of the name itself (`RSA_4096`, `ffdhe3072`). */
  readonly keySize?: number;
}

/** Find a name's row in the table, or `undefined` when nothing recognises it. */
export function lookupCryptoAlgorithm(name: string): ResolvedCryptoAlgorithm | undefined {
  const flat = normalizeAlgorithmName(name);
  if (flat === "" || flat === "unknown") return undefined;

  const exact = ENTRY_BY_ALIAS.get(flat);
  if (exact) return { entry: exact };

  // A name that is exactly a curve is an elliptic-curve key on that curve.
  const curveOnly = lookupCryptoCurve(name);
  if (curveOnly) return resolveCurve(curveOnly);

  if (PQ_KEM.test(flat) && CLASSICAL_KEX.test(flat)) {
    return {
      entry: {
        name: name.trim(),
        family: "hybrid-kem",
        status: "hybrid",
        aliases: [],
        primitive: "combiner",
        ...(flat.includes("kyber") ? { note: KYBER_DRAFT_NOTE } : {}),
      },
    };
  }

  const words = wordsOf(name);
  for (const pattern of FAMILY_PATTERNS) {
    const hit =
      (pattern.flat !== undefined && pattern.flat.test(flat)) ||
      (pattern.word !== undefined && words.some((word) => pattern.word!.test(word)));
    if (!hit) continue;
    const entry = ENTRY_BY_NAME.get(pattern.entry);
    if (!entry) continue;
    return refine(entry, flat, words);
  }
  return undefined;
}

function resolveCurve(curve: CryptoCurveEntry): ResolvedCryptoAlgorithm {
  if (curve.name === "Curve25519") return { entry: ENTRY_BY_NAME.get("X25519")! };
  if (curve.name === "Curve448") return { entry: ENTRY_BY_NAME.get("X448")! };
  return { entry: ENTRY_BY_NAME.get("EC")!, curve };
}

/** MODP group sizes behind SSH's `diffie-hellman-groupN` names (RFC 4253, RFC 8268). */
const SSH_DH_GROUP_BITS: Readonly<Record<number, number>> = {
  1: 1024,
  14: 2048,
  15: 3072,
  16: 4096,
  17: 6144,
  18: 8192,
};

/** Read the size or curve a pattern-matched name carries. */
function refine(
  entry: CryptoAlgorithmEntry,
  flat: string,
  words: readonly string[],
): ResolvedCryptoAlgorithm {
  if (entry.family === "dh") {
    // SSH's `diffie-hellman-groupN-shaX` names the MODP group, not the size:
    // the trailing number is the hash, so read the group (RFC 4253, RFC 8268).
    const group = /group(\d+)(?!exchange)/.exec(flat);
    const size = group ? SSH_DH_GROUP_BITS[Number(group[1])] : undefined;
    if (size !== undefined) return { entry, keySize: size };
  }
  if (entry.family === "rsa" || entry.family === "dh" || entry.family === "dsa") {
    for (const word of words) {
      // A hash named beside the key (`sha512`) is not its size.
      if (/^(?:sha|shake|sm3|md)/.test(word)) continue;
      const digits = /(\d{3,5})$/.exec(word);
      if (digits && RSA_SIZES.has(Number(digits[1]))) return { entry, keySize: Number(digits[1]) };
    }
    return { entry };
  }
  if (entry.family === "ecdsa" || entry.family === "ecdh" || entry.family === "ec") {
    const jwt = /^es(256k?|384|512)$/.exec(flat);
    if (jwt) {
      const name = { "256": "P-256", "256k": "secp256k1", "384": "P-384", "512": "P-521" }[jwt[1]!];
      const curve = CRYPTO_CURVES.find((candidate) => candidate.name === name);
      return curve ? { entry, curve } : { entry };
    }
    const curve = curveWithin(flat);
    return curve && curve.name !== "Curve25519" && curve.name !== "Curve448"
      ? { entry, curve }
      : { entry };
  }
  if (entry.name === "AES") {
    for (const word of words) {
      const digits = /(\d{3})$/.exec(word);
      if (digits && AES_SIZES.has(Number(digits[1]))) {
        return { entry: ENTRY_BY_NAME.get(`AES-${digits[1]}`) ?? entry };
      }
    }
    const inline = /^a(?:es)?(128|192|256)/.exec(flat);
    if (inline) return { entry: ENTRY_BY_NAME.get(`AES-${inline[1]}`) ?? entry };
  }
  if (entry.name === "ML-KEM" || entry.name === "ML-DSA") {
    const set = /(?:mlkem|kyber|mldsa)(\d{2,4})/.exec(flat);
    const specific = set ? ENTRY_BY_NAME.get(`${entry.name}-${set[1]}`) : undefined;
    if (specific) return { entry: specific };
  }
  if (entry.name === "SLH-DSA") {
    const set = /slhdsa(sha2|shake)(128|192|256)([sf])/.exec(flat);
    const specific = set
      ? ENTRY_BY_NAME.get(`SLH-DSA-${set[1]!.toUpperCase()}-${set[2]}${set[3]}`)
      : undefined;
    if (specific) return { entry: specific };
  }
  return { entry };
}

/**
 * Classical security in bits for an RSA, DSA or finite-field DH modulus
 * (NIST SP 800-57 part 1, table 2). A size between two rows takes the lower.
 */
export function classicalBitsForModulus(keySize: number): number {
  if (keySize >= 15360) return 256;
  if (keySize >= 7680) return 192;
  if (keySize >= 3072) return 128;
  if (keySize >= 2048) return 112;
  if (keySize >= 1024) return 80;
  return 0;
}

export interface CryptoClassifyInput {
  /** The name as the source found it. */
  algorithm: string;
  /** Key size in bits, when the source knows it. */
  keySize?: number | undefined;
  /** Curve name, when the source knows it apart from the algorithm. */
  curve?: string | undefined;
  usage: CryptoUsage;
  /**
   * `long` marks a signing key that has to be trusted for years (a CA, code
   * or firmware signing), which raises a signature from priority 3 to 2.
   */
  lifetime?: "long" | "short" | undefined;
}

export interface CryptoClassification {
  status: QuantumStatus;
  priority: CryptoPriority;
  family: CryptoFamily;
  /** The table's name for the algorithm, or the input trimmed when nothing recognised it. */
  algorithm: string;
  curve?: string;
  keySize?: number;
  /** Classical security in bits, when the algorithm and its size fix it. */
  classicalSecurityBits?: number;
  /** NIST post-quantum security category; 0 for quantum-vulnerable algorithms. */
  nistQuantumSecurityLevel?: number;
  oid?: string;
  note?: string;
}

/**
 * Priority from usage, 1 the most urgent.
 *
 * 1. Key exchange and encryption: what is recorded today is decrypted later.
 * 2. Long-lived signing roots and stored keys: certificates, SSH host keys,
 *    key material at rest, and a signature marked `lifetime: "long"`.
 * 3. Short-lived authentication signatures (a JWT, a session, an SSH user key).
 * 4. Library and inventory signals.
 *
 * A `hybrid`, `pq` or `not-affected` asset has nothing to migrate, so it is
 * always 4. `unknown` keeps its usage's priority: an algorithm nobody could
 * read is not known to be fine.
 */
export function cryptoPriority(
  usage: CryptoUsage,
  status: QuantumStatus,
  lifetime?: "long" | "short",
): CryptoPriority {
  if (status === "hybrid" || status === "pq" || status === "not-affected") return 4;
  switch (usage) {
    case "key-exchange":
    case "encryption":
      return 1;
    case "certificate":
    case "ssh-host-key":
    case "stored-key":
      return 2;
    case "signature":
    case "ssh-user-key":
      return lifetime === "long" ? 2 : 3;
    case "library":
      return 4;
  }
}

/** What a bare elliptic-curve key is called for each usage. */
function ecNameForUsage(usage: CryptoUsage): "ECDSA" | "ECDH" | "EC" {
  switch (usage) {
    case "key-exchange":
      return "ECDH";
    case "signature":
    case "certificate":
    case "ssh-host-key":
    case "ssh-user-key":
      return "ECDSA";
    case "encryption":
    case "stored-key":
    case "library":
      return "EC";
  }
}

/** Classify one algorithm. Pure; the same input gives the same answer everywhere. */
export function classifyCryptoAlgorithm(input: CryptoClassifyInput): CryptoClassification {
  const resolved = lookupCryptoAlgorithm(input.algorithm);
  if (!resolved) {
    const name = input.algorithm.trim();
    const out: CryptoClassification = {
      status: "unknown",
      priority: cryptoPriority(input.usage, "unknown", input.lifetime),
      family: "unknown",
      algorithm: name === "" ? "unknown" : name,
    };
    if (input.keySize !== undefined) out.keySize = input.keySize;
    if (input.curve !== undefined) out.curve = input.curve;
    return out;
  }

  let entry = resolved.entry;
  const curve = (input.curve ? lookupCryptoCurve(input.curve) : undefined) ?? resolved.curve;
  // A generic EC key takes the name its usage gives it.
  if (entry.family === "ec" && entry.name === "EC") {
    entry = ENTRY_BY_NAME.get(ecNameForUsage(input.usage)) ?? entry;
  }

  const out: CryptoClassification = {
    status: entry.status,
    priority: cryptoPriority(input.usage, entry.status, input.lifetime),
    family: entry.family,
    algorithm: entry.name,
  };

  const curveName = curve?.name ?? entry.curve ?? input.curve;
  if (curveName !== undefined) out.curve = curveName;

  const keySize = input.keySize ?? resolved.keySize ?? entry.keySize ?? curve?.keySize;
  if (keySize !== undefined) out.keySize = keySize;

  let classicalBits = entry.classicalSecurityBits ?? curve?.classicalSecurityBits;
  if (
    classicalBits === undefined &&
    keySize !== undefined &&
    (entry.family === "rsa" || entry.family === "dsa" || entry.family === "dh")
  ) {
    classicalBits = classicalBitsForModulus(keySize);
  }
  if (classicalBits !== undefined) out.classicalSecurityBits = classicalBits;

  const level = entry.nistQuantumSecurityLevel ?? (entry.status === "vulnerable" ? 0 : undefined);
  if (level !== undefined) out.nistQuantumSecurityLevel = level;
  if (entry.oid !== undefined) out.oid = entry.oid;
  if (entry.note !== undefined) out.note = entry.note;
  return out;
}

/** `RSA-2048`, `ECDSA P-256`, `X25519MLKEM768`: the algorithm with what sizes it. */
export function cryptoAlgorithmLabel(asset: {
  algorithm: string;
  keySize?: number | undefined;
  curve?: string | undefined;
}): string {
  const resolved = lookupCryptoAlgorithm(asset.algorithm);
  const family = resolved?.entry.family;
  if (family === "rsa" || family === "dsa" || family === "dh") {
    return asset.keySize !== undefined ? `${asset.algorithm}-${asset.keySize}` : asset.algorithm;
  }
  if (family === "ecdsa" || family === "ecdh" || family === "ec") {
    return asset.curve !== undefined ? `${asset.algorithm} ${asset.curve}` : asset.algorithm;
  }
  return asset.algorithm;
}

/** How a list of algorithms is read. */
export type CryptoListOrder =
  /** The first entry is the one preferred: OpenSSL group lists, sshd's `KexAlgorithms`. */
  | "ordered"
  /** The implementation picks its own order: Go's `CurvePreferences`. */
  | "any";

export interface CryptoListClassification extends CryptoClassification {
  /** Each recognised or unrecognised entry, in the order given. */
  members: { name: string; status: QuantumStatus }[];
  /** A hybrid or post-quantum entry is in the list, wherever it sits. */
  hybridOffered: boolean;
}

/**
 * Classify a preference list: TLS groups, SSH key exchange methods, SSH
 * signature algorithms.
 *
 * `ordered`: the list is `hybrid` only when a hybrid or post-quantum entry
 * comes first, because that is the one negotiated with a peer that supports
 * it. A hybrid further down is offered but not preferred, so the list is
 * still `vulnerable`, with `hybridOffered` set. `any`: presence is enough.
 * A list of post-quantum entries only is `pq`. Entries nothing recognises
 * are skipped; a list with no recognised entry is `unknown`.
 */
export function classifyCryptoAlgorithmList(
  names: readonly string[],
  usage: CryptoUsage,
  order: CryptoListOrder = "ordered",
  lifetime?: "long" | "short",
): CryptoListClassification {
  const classified = names
    .map((name) => name.trim())
    .filter((name) => name !== "")
    .map((name) => ({
      name,
      result: classifyCryptoAlgorithm({ algorithm: name, usage, lifetime }),
    }));
  const members = classified.map(({ name, result }) => ({ name, status: result.status }));
  const relevant = classified.filter(
    ({ result }) => result.status !== "unknown" && result.status !== "not-affected",
  );
  const quantumSafe = relevant.filter(
    ({ result }) => result.status === "hybrid" || result.status === "pq",
  );
  const hybridOffered = quantumSafe.length > 0;

  if (relevant.length === 0) {
    const fallback = classified.find(({ result }) => result.status === "not-affected") ?? null;
    if (fallback) return { ...fallback.result, members, hybridOffered };
    return {
      ...classifyCryptoAlgorithm({ algorithm: classified[0]?.name ?? "unknown", usage, lifetime }),
      status: "unknown",
      priority: cryptoPriority(usage, "unknown", lifetime),
      members,
      hybridOffered,
    };
  }

  const first = relevant[0]!;
  const preferred = order === "any" ? (quantumSafe[0] ?? first) : first;
  const preferredSafe = preferred.result.status === "hybrid" || preferred.result.status === "pq";
  if (preferredSafe) {
    const status: QuantumStatus =
      quantumSafe.length === relevant.length &&
      quantumSafe.every(({ result }) => result.status === "pq")
        ? "pq"
        : "hybrid";
    return {
      ...preferred.result,
      status,
      priority: cryptoPriority(usage, status, lifetime),
      members,
      hybridOffered,
    };
  }
  const out: CryptoListClassification = { ...preferred.result, members, hybridOffered };
  if (hybridOffered) {
    out.note = `${quantumSafe[0]!.result.algorithm} is offered but not preferred: ${preferred.result.algorithm} comes first.`;
  }
  return out;
}

/** A published set of dated deadlines, printed with its source wherever it is shown. */
export interface CryptoDeadlineSet {
  readonly source: {
    readonly name: string;
    readonly title: string;
    readonly published: string;
    readonly url: string;
  };
  /** Who the dates bind. */
  readonly scope: string;
  readonly milestones: readonly { readonly date: string; readonly action: string }[];
}

/**
 * NIST's transition timeline for quantum-vulnerable public-key cryptography,
 * as the final NIST IR 8547 (27 October 2026) states it. The final report
 * dropped the draft's separate 112-bit tier: every quantum-vulnerable
 * signature and key-establishment scheme is deprecated after 2030 and
 * disallowed after 2035, whatever its key size.
 *
 * The dates bind US federal systems under NIST's standards; everyone else
 * reads them as the reference schedule. Printed with their source wherever
 * they are shown.
 */
export const NIST_IR_8547_TIMELINE = {
  source: {
    name: "NIST IR 8547",
    title: "Transition to Post-Quantum Cryptography Standards",
    published: "2026-10-27",
    url: "https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf",
    doi: "https://doi.org/10.6028/NIST.IR.8547",
  },
  /** Quantum-vulnerable public-key cryptography is deprecated after this year. */
  deprecatedAfter: 2030,
  /** And disallowed under NIST standards and guidelines after this one. */
  disallowedAfter: 2035,
  /**
   * The families of this table the two dates are shown against. Tables 2 and
   * 4 of the report name ECDSA, EdDSA, RSA, finite-field DH and ECDH; DSA was
   * already withdrawn for signing by FIPS 186-5, so it is no better off.
   */
  families: ["rsa", "dsa", "dh", "ecdsa", "ecdh", "ec", "eddsa", "xdh", "classical"],
  milestones: [
    {
      year: 2030,
      action: "deprecated",
      scope:
        "ECDSA, EdDSA and RSA signatures; finite-field and elliptic-curve Diffie-Hellman and MQV; RSA key establishment",
    },
    {
      year: 2035,
      action: "disallowed",
      scope:
        "ECDSA, EdDSA and RSA signatures; finite-field and elliptic-curve Diffie-Hellman and MQV; RSA key establishment",
    },
  ],
} as const satisfies {
  source: { name: string; title: string; published: string; url: string; doi: string };
  deprecatedAfter: number;
  disallowedAfter: number;
  families: readonly CryptoFamily[];
  milestones: readonly { year: number; action: "deprecated" | "disallowed"; scope: string }[];
};

/**
 * The US federal deadlines NIST IR 8547 section 4 cites from Executive Order
 * 14412 and OMB Memorandum M-26-15, for federal high value assets and high
 * impact systems. Earlier than NIST's own 2035, and split the way the
 * priorities are: key establishment first, signatures a year later.
 */
export const US_FEDERAL_PQC_DEADLINES = {
  source: {
    name: "OMB M-26-15 and Executive Order 14412",
    title: "As cited in NIST IR 8547, section 4",
    published: "2026-10-27",
    url: "https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf",
  },
  scope: "US federal high value assets and high impact systems",
  milestones: [
    { date: "2030-12-31", action: "Post-quantum cryptography adopted for key establishment" },
    { date: "2031-12-31", action: "Post-quantum cryptography adopted for digital signatures" },
  ],
} as const satisfies CryptoDeadlineSet;

/**
 * NSA's CNSA 2.0 dates, from the CNSA 2.0 FAQ version 2.2 (October 2026).
 * They bind US National Security Systems only. The per-category table of
 * the 2022 advisory (2025 to 2033) is older and looser; these replace it.
 */
export const CNSA_2_0_TIMELINE = {
  source: {
    name: "CNSA 2.0 FAQ, version 2.2",
    title:
      "Commercial National Security Algorithm Suite 2.0 and Quantum Computing Frequently Asked Questions",
    published: "2026-10",
    url: "https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0_FAQ_.PDF",
  },
  scope: "US National Security Systems",
  milestones: [
    { date: "2027-01-01", action: "CNSA 2.0 algorithms required in all new acquisitions" },
    {
      date: "2030-12-31",
      action: "Equipment and services that cannot support CNSA 2.0 phased out",
    },
    { date: "2031-12-31", action: "CNSA 2.0 algorithms mandated" },
  ],
  /** What CNSA 2.0 asks for, for a reader comparing an inventory against it. */
  algorithms: ["ML-KEM-1024", "ML-DSA-87", "AES-256", "SHA-384", "SHA-512", "LMS", "XMSS"],
} as const satisfies CryptoDeadlineSet & { algorithms: readonly string[] };

/** Whether the NIST IR 8547 dates apply to a status: only what is quantum-vulnerable. */
export function nistTimelineApplies(status: QuantumStatus): boolean {
  return status === "vulnerable";
}
