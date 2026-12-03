import { rule, type CryptoRule } from "../rule-types";

const JVM = ["java", "kotlin"] as const;

const JCA = [/\bjava\.security\b/, /\bjavax\.crypto\b/];
const BOUNCY_CASTLE = [/\borg\.bouncycastle\b/];
const JWT = [/\bio\.jsonwebtoken\b/, /\bcom\.nimbusds\b/];

export const JVM_RULES: readonly CryptoRule[] = [
  rule(
    "jvm.jca.key-pair-generator",
    "Key pair generated with KeyPairGenerator",
    JVM,
    JCA,
    /\bKeyPairGenerator\.getInstance\(\s*"([\w./-]+)"/,
    "$1",
    "stored-key",
  ),
  rule(
    "jvm.jca.key-factory",
    "Key loaded with KeyFactory",
    JVM,
    JCA,
    /\bKeyFactory\.getInstance\(\s*"([\w./-]+)"/,
    "$1",
    "stored-key",
    { confidence: "likely" },
  ),
  rule(
    "jvm.jca.signature",
    "Signature algorithm requested from the JCA",
    JVM,
    JCA,
    /\bSignature\.getInstance\(\s*"([\w./-]+)"/,
    "$1",
    "signature",
  ),
  rule(
    "jvm.jca.key-agreement",
    "Key agreement algorithm requested from the JCA",
    JVM,
    JCA,
    /\bKeyAgreement\.getInstance\(\s*"([\w./-]+)"/,
    "$1",
    "key-exchange",
  ),
  rule(
    "jvm.jca.cipher-rsa",
    "RSA or ECIES encryption requested from the JCA",
    JVM,
    JCA,
    /\bCipher\.getInstance\(\s*"(RSA|ECIES)\b/,
    "$1",
    "encryption",
  ),
  rule(
    "jvm.jca.kem",
    "Key encapsulation requested from the JCA",
    JVM,
    JCA,
    /\bKEM\.getInstance\(\s*"([\w./-]+)"/,
    "$1",
    "key-exchange",
  ),
  rule(
    "jvm.jca.ec-gen-parameter-spec",
    "Elliptic curve named in ECGenParameterSpec",
    JVM,
    JCA,
    /\bECGenParameterSpec\(\s*"([\w-]+)"/,
    "EC",
    "stored-key",
    { curve: "$1" },
  ),
  rule(
    "jvm.bouncycastle.key-pair-generator",
    "Key pair generated with BouncyCastle",
    JVM,
    BOUNCY_CASTLE,
    /\b(RSA|EC|DSA|DH|Ed25519|Ed448|X25519|X448)KeyPairGenerator\s*\(/,
    "$1",
    "stored-key",
  ),
  rule(
    "jvm.bouncycastle.post-quantum",
    "Post-quantum key pair generated with BouncyCastle",
    JVM,
    BOUNCY_CASTLE,
    /\b(MLKEM|MLDSA|SLHDSA|Kyber|Dilithium|Falcon|SPHINCSPlus|HQC|Frodo)KeyPairGenerator\s*\(/,
    "$1",
    "stored-key",
  ),
  rule(
    "jvm.jwt.asymmetric-alg",
    "Asymmetric JWT algorithm used with jjwt or Nimbus JOSE",
    JVM,
    JWT,
    /\b(?:SignatureAlgorithm|JWSAlgorithm|Jwts\.SIG)\.((?:RS|PS|ES)(?:256|384|512)|ES256K|EdDSA)\b/,
    "$1",
    "signature",
  ),
];
