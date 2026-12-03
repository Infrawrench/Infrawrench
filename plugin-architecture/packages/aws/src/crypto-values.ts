/**
 * AWS's own names for keys and TLS policies, mapped to the algorithms they
 * stand for. Read by the `crypto` flags on the resource types (the quantum
 * readiness inventory); nothing here calls AWS.
 *
 * A TLS policy maps to every key exchange group it offers, so a policy that
 * offers hybrid groups next to classical ones reads as "hybrid available",
 * not "hybrid required".
 */

type CryptoValues = Record<string, string | readonly string[]>;

/**
 * ACM `CertificateDetail.KeyAlgorithm`.
 * https://docs.aws.amazon.com/acm/latest/APIReference/API_CertificateDetail.html
 */
export const ACM_KEY_ALGORITHMS: CryptoValues = {
  RSA_1024: "RSA-1024",
  RSA_2048: "RSA-2048",
  RSA_3072: "RSA-3072",
  RSA_4096: "RSA-4096",
  EC_prime256v1: "ECDSA-P256",
  EC_secp384r1: "ECDSA-P384",
  EC_secp521r1: "ECDSA-P521",
};

const NIST_CURVES = ["secp256r1", "secp384r1", "secp521r1"] as const;
const CLASSICAL_TLS13 = ["x25519", ...NIST_CURVES] as const;
const HYBRID = ["X25519MLKEM768", "SecP256r1MLKEM768", "SecP384r1MLKEM1024"] as const;
const PQ = [...HYBRID, ...CLASSICAL_TLS13] as const;
const FIPS_PQ = [...HYBRID, ...NIST_CURVES] as const;
/** CNSA 2.0 policies use pure ML-KEM-1024, not a hybrid. */
const CNSA2 = ["MLKEM1024", "secp384r1"] as const;

function policies(names: readonly string[], groups: readonly string[]): CryptoValues {
  return Object.fromEntries(names.map((name) => [`ELBSecurityPolicy-${name}`, groups]));
}

/**
 * ELBv2 `Listener.SslPolicy` to the key exchange groups the policy offers,
 * from the "Key exchange groups by policy" tables of
 * https://docs.aws.amazon.com/elasticloadbalancing/latest/application/describe-ssl-policies.html
 * (read 2026-12-03). Hybrid groups are only negotiated on TLS 1.3. A policy
 * AWS adds later is not in this table and reads as unknown until it is added.
 */
export const ELB_SSL_POLICY_GROUPS: CryptoValues = {
  ...policies(
    [
      "TLS13-1-3-PQ-2025-09",
      "TLS13-1-2-PQ-2025-09",
      "TLS13-1-2-Res-PQ-2025-09",
      "TLS13-1-2-Ext1-PQ-2025-09",
      "TLS13-1-2-Ext2-PQ-2025-09",
      "TLS13-1-0-PQ-2025-09",
    ],
    PQ,
  ),
  ...policies(
    [
      "TLS13-1-3-2021-06",
      "TLS13-1-2-2021-06",
      "TLS13-1-2-Res-2021-06",
      "TLS13-1-2-Ext1-2021-06",
      "TLS13-1-2-Ext2-2021-06",
      "TLS13-1-1-2021-06",
      "TLS13-1-0-2021-06",
    ],
    CLASSICAL_TLS13,
  ),
  ...policies(
    ["TLS-1-2-Ext-2018-06", "TLS-1-2-2017-01", "TLS-1-1-2017-01", "2016-08"],
    NIST_CURVES,
  ),
  ...policies(
    [
      "TLS13-1-3-FIPS-PQ-2025-09",
      "TLS13-1-2-FIPS-PQ-2025-09",
      "TLS13-1-2-Res-FIPS-PQ-2025-09",
      "TLS13-1-2-Ext0-FIPS-PQ-2025-09",
      "TLS13-1-2-Ext1-FIPS-PQ-2025-09",
      "TLS13-1-2-Ext2-FIPS-PQ-2025-09",
      "TLS13-1-0-FIPS-PQ-2025-09",
    ],
    FIPS_PQ,
  ),
  ...policies(
    [
      "TLS13-1-3-FIPS-2023-04",
      "TLS13-1-2-FIPS-2023-04",
      "TLS13-1-2-Res-FIPS-2023-04",
      "TLS13-1-2-Ext0-FIPS-2023-04",
      "TLS13-1-2-Ext1-FIPS-2023-04",
      "TLS13-1-2-Ext2-FIPS-2023-04",
      "TLS13-1-1-FIPS-2023-04",
      "TLS13-1-0-FIPS-2023-04",
    ],
    NIST_CURVES,
  ),
  ...policies(
    [
      "TLS13-1-3-RFC9151-FIPS-2023-07",
      "TLS13-1-2-RFC9151-FIPS-2023-07",
      "TLS13-1-2-Ext0-RFC9151-FIPS-2023-07",
    ],
    ["secp384r1"],
  ),
  ...policies(
    [
      "TLS13-1-2-RFC9151-INTEROP1-FIPS-2023-07",
      "TLS13-1-2-RFC9151-INTEROP2-FIPS-2023-07",
      "TLS13-1-2-RFC9151-INTEROP3-FIPS-2023-07",
      "TLS13-1-2-RFC9151-INTEROP4-FIPS-2023-07",
    ],
    ["secp384r1", "secp256r1", "secp521r1"],
  ),
  ...policies(
    ["TLS13-1-3-CNSA2-INTEROP1-FIPS-PQ-2026-07", "TLS13-1-2-CNSA2-INTEROP2-FIPS-PQ-2026-07"],
    CNSA2,
  ),
  ...policies(
    ["FS-1-2-Res-2020-10", "FS-1-2-Res-2019-08", "FS-1-2-2019-08", "FS-1-1-2019-08", "FS-2018-06"],
    NIST_CURVES,
  ),
};

/**
 * CloudFront has no key exchange setting: every viewer security policy allows
 * TLS 1.3, and on TLS 1.3 CloudFront offers the two hybrid groups to any
 * viewer that asks. So every policy maps to the same groups; what the policy
 * decides is which older protocols a viewer may still fall back to. The
 * policies up to `TLSv1.2_2018` also keep the RSA key transport ciphers
 * (`AES128-GCM-SHA256` and its kin), where the certificate's RSA key carries
 * the key exchange itself.
 * https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/secure-connections-supported-viewer-protocols-ciphers.html
 * (read 2026-12-03).
 */
const CLOUDFRONT_GROUPS = [
  "X25519MLKEM768",
  "SecP256r1MLKEM768",
  "prime256v1",
  "X25519",
  "secp384r1",
] as const;
const CLOUDFRONT_GROUPS_WITH_RSA = [...CLOUDFRONT_GROUPS, "RSA"] as const;

export const CLOUDFRONT_VIEWER_POLICY_GROUPS: CryptoValues = {
  SSLv3: CLOUDFRONT_GROUPS_WITH_RSA,
  TLSv1: CLOUDFRONT_GROUPS_WITH_RSA,
  TLSv1_2016: CLOUDFRONT_GROUPS_WITH_RSA,
  "TLSv1.1_2016": CLOUDFRONT_GROUPS_WITH_RSA,
  "TLSv1.2_2018": CLOUDFRONT_GROUPS_WITH_RSA,
  "TLSv1.2_2019": CLOUDFRONT_GROUPS,
  "TLSv1.2_2021": CLOUDFRONT_GROUPS,
  "TLSv1.2_2025": CLOUDFRONT_GROUPS,
  "TLSv1.3_2025": CLOUDFRONT_GROUPS,
};

/**
 * KMS `KeyMetadata.KeySpec`. The elliptic-curve specs name a curve and not a
 * use (`KeyUsage` says whether a key signs or agrees), so they map to the
 * curve. `SYMMETRIC_DEFAULT` is AES-256-GCM, and the HMAC specs are HMAC with
 * the SHA-2 size in the name; neither is touched by a quantum computer the
 * way public keys are.
 * https://docs.aws.amazon.com/kms/latest/APIReference/API_KeyMetadata.html
 * (read 2026-12-03).
 */
export const KMS_KEY_SPECS: CryptoValues = {
  RSA_2048: "RSA-2048",
  RSA_3072: "RSA-3072",
  RSA_4096: "RSA-4096",
  ECC_NIST_P256: "EC-P256",
  ECC_NIST_P384: "EC-P384",
  ECC_NIST_P521: "EC-P521",
  ECC_SECG_P256K1: "EC-secp256k1",
  ECC_NIST_EDWARDS25519: "Ed25519",
  SM2: "SM2",
  SYMMETRIC_DEFAULT: "AES-256",
  HMAC_224: "HMAC-SHA224",
  HMAC_256: "HMAC-SHA256",
  HMAC_384: "HMAC-SHA384",
  HMAC_512: "HMAC-SHA512",
  ML_DSA_44: "ML-DSA-44",
  ML_DSA_65: "ML-DSA-65",
  ML_DSA_87: "ML-DSA-87",
  ML_KEM_512: "ML-KEM-512",
  ML_KEM_768: "ML-KEM-768",
  ML_KEM_1024: "ML-KEM-1024",
};

/**
 * EC2 `KeyPairInfo.keyType`. The size of an RSA key pair is not a field.
 * https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_KeyPairInfo.html
 * (read 2026-12-03).
 */
export const EC2_KEY_PAIR_TYPES: CryptoValues = {
  rsa: "RSA",
  ed25519: "Ed25519",
};

const SSH_HYBRID_KEX = [
  "mlkem768x25519-sha256",
  "mlkem768nistp256-sha256",
  "mlkem1024nistp384-sha384",
] as const;
const SSH_ECDH = ["ecdh-sha2-nistp256", "ecdh-sha2-nistp384", "ecdh-sha2-nistp521"] as const;
const SSH_CURVE25519 = ["curve25519-sha256", "curve25519-sha256@libssh.org"] as const;
const DH16 = "diffie-hellman-group16-sha512";
const DH18 = "diffie-hellman-group18-sha512";
const DH_GEX = "diffie-hellman-group-exchange-sha256";
const DH14_256 = "diffie-hellman-group14-sha256";

const TRANSFER_2024_01 = [...SSH_ECDH, ...SSH_CURVE25519, DH18, DH16, DH_GEX] as const;
const TRANSFER_FIPS_2024 = [...SSH_ECDH, DH18, DH16, DH_GEX] as const;
const TRANSFER_2022_03 = [...SSH_CURVE25519, DH16, DH18, DH_GEX] as const;
const TRANSFER_2020_06 = [...SSH_ECDH, DH_GEX, DH16, DH18, DH14_256] as const;
const TRANSFER_2018_11 = [
  ...SSH_CURVE25519,
  ...SSH_ECDH,
  DH_GEX,
  DH16,
  DH18,
  DH14_256,
  "diffie-hellman-group14-sha1",
] as const;
const TRANSFER_2025_03 = [
  ...SSH_HYBRID_KEX,
  ...SSH_ECDH,
  ...SSH_CURVE25519,
  DH16,
  DH18,
  DH_GEX,
] as const;

/**
 * Transfer Family `DescribedServer.SecurityPolicyName` to the SSH key
 * exchange algorithms the policy offers, in the order of each policy's
 * `SshKexs` on
 * https://docs.aws.amazon.com/transfer/latest/userguide/security-policies.html
 * (read 2026-12-03). Only an SFTP server uses them. The policies from 2025
 * put three hybrid ML-KEM exchanges first and keep the classical ones, so
 * hybrid is offered, not required. The two `PQ-SSH-Experimental-2023-04`
 * policies are deprecated, used pre-standard Kyber and are no longer
 * documented, so they are left out and read as unknown.
 */
export const TRANSFER_SECURITY_POLICY_KEXS: CryptoValues = {
  "TransferSecurityPolicy-2025-03": TRANSFER_2025_03,
  "TransferSecurityPolicy-AS2Restricted-2025-07": TRANSFER_2025_03,
  "TransferSecurityPolicy-FIPS-2025-03": [...SSH_HYBRID_KEX, ...SSH_ECDH, DH_GEX, DH16, DH18],
  "TransferSecurityPolicy-SshAuditCompliant-2025-02": [...SSH_CURVE25519, DH18, DH16, DH_GEX],
  "TransferSecurityPolicy-2024-01": TRANSFER_2024_01,
  "TransferSecurityPolicy-FIPS-2024-01": TRANSFER_FIPS_2024,
  "TransferSecurityPolicy-FIPS-2024-05": TRANSFER_FIPS_2024,
  "TransferSecurityPolicy-2023-05": TRANSFER_2022_03,
  "TransferSecurityPolicy-FIPS-2023-05": [DH16, DH18, DH_GEX],
  "TransferSecurityPolicy-2022-03": TRANSFER_2022_03,
  "TransferSecurityPolicy-2020-06": TRANSFER_2020_06,
  "TransferSecurityPolicy-Restricted-2020-06": TRANSFER_2020_06,
  "TransferSecurityPolicy-FIPS-2020-06": TRANSFER_2020_06,
  "TransferSecurityPolicy-2018-11": TRANSFER_2018_11,
  "TransferSecurityPolicy-Restricted-2018-11": TRANSFER_2018_11,
};

/**
 * The same policies for an FTPS listener, which uses the policy's
 * `TlsCiphers` and none of its SSH algorithms. Every policy's TLS suites are
 * TLS 1.2 ECDHE suites, and the page names no hybrid group for FTPS; the two
 * 2018 policies also keep RSA key transport (`TLS_RSA_WITH_AES_*`).
 */
export const TRANSFER_SECURITY_POLICY_TLS: CryptoValues = Object.fromEntries(
  Object.keys(TRANSFER_SECURITY_POLICY_KEXS).map((name) => [
    name,
    name.endsWith("-2018-11") ? ["ECDHE", "RSA"] : ["ECDHE"],
  ]),
);

/** Every policy a server can be moved to, newest first, for the edit form. */
export const TRANSFER_SECURITY_POLICY_NAMES: readonly string[] = Object.keys(
  TRANSFER_SECURITY_POLICY_KEXS,
);

const APIGW_PQ = ["X25519MLKEM768", "ECDHE"] as const;
const APIGW_PQ_RSA = [...APIGW_PQ, "RSA"] as const;
const APIGW_CLASSICAL = ["ECDHE"] as const;
const APIGW_CLASSICAL_RSA = ["ECDHE", "RSA"] as const;

/**
 * API Gateway `DomainName.securityPolicy` (REST API custom domain names).
 * The enum is from
 * https://docs.aws.amazon.com/apigateway/latest/api/API_DomainName.html and
 * the cipher suites from
 * https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-security-policies-list.html
 * (both read 2026-12-03). That page says "Policies that contain PQ in the
 * title use Post-Quantum Cryptography (PQC) to implement hybrid key exchange
 * algorithms for TLS" and does not list the groups, so a PQ policy maps to
 * `X25519MLKEM768` (the hybrid group every ELB PQ policy above offers) with
 * classical ECDHE beside it, and every other policy to ECDHE alone. `RSA` is added
 * where the policy's suites include RSA key transport (`AES128-GCM-SHA256`
 * and its kin). The three PQ policies in the enum that the suite tables do
 * not show yet (`FIPS_PQ`, `Ext2_PQ`, `Ext2_FIPS_PQ`) get the hybrid group
 * and no RSA entry.
 */
export const API_GATEWAY_SECURITY_POLICY_GROUPS: CryptoValues = {
  TLS_1_0: APIGW_CLASSICAL_RSA,
  TLS_1_2: APIGW_CLASSICAL_RSA,
  SecurityPolicy_TLS13_1_3_2025_09: APIGW_CLASSICAL,
  SecurityPolicy_TLS13_1_3_FIPS_2025_09: APIGW_CLASSICAL,
  SecurityPolicy_TLS13_1_2_2021_06: APIGW_CLASSICAL_RSA,
  SecurityPolicy_TLS13_1_2_PQ_2025_09: APIGW_PQ_RSA,
  SecurityPolicy_TLS13_1_2_PFS_PQ_2025_09: APIGW_PQ,
  SecurityPolicy_TLS13_1_2_FIPS_PQ_2025_09: APIGW_PQ,
  SecurityPolicy_TLS13_1_2_FIPS_PFS_PQ_2025_09: APIGW_PQ,
  SecurityPolicy_TLS13_1_2_Ext2_PQ_2025_09: APIGW_PQ,
  SecurityPolicy_TLS13_1_2_Ext2_FIPS_PQ_2025_09: APIGW_PQ,
  SecurityPolicy_TLS13_2025_EDGE: APIGW_CLASSICAL,
  SecurityPolicy_TLS12_PFS_2025_EDGE: APIGW_CLASSICAL,
  SecurityPolicy_TLS12_2018_EDGE: APIGW_CLASSICAL_RSA,
};
