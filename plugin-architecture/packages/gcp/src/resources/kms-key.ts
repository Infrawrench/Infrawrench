import { f, rt } from "@infrawrench/plugin-base";

type Rsa = "2048" | "3072" | "4096";

function rsa(names: readonly string[], algorithm: (bits: Rsa) => string): Record<string, string> {
  return Object.fromEntries(
    names.map((name) => [name, algorithm(/_(2048|3072|4096)(_|$)/.exec(name)![1] as Rsa)]),
  );
}

/**
 * Cloud KMS `CryptoKeyVersionAlgorithm` values to the algorithms they stand
 * for, from the enum in the v1 discovery document
 * (https://cloudkms.googleapis.com/$discovery/rest?version=v1, revision
 * 20261126). The purpose says nothing about the algorithm: `KEM_ECDH_P256`
 * has the key encapsulation purpose and is classical ECDH.
 */
const KMS_ALGORITHMS: Record<string, string> = {
  GOOGLE_SYMMETRIC_ENCRYPTION: "AES-256",
  AES_128_GCM: "AES-128",
  AES_256_GCM: "AES-256",
  AES_128_CBC: "AES-128",
  AES_256_CBC: "AES-256",
  AES_128_CTR: "AES-128",
  AES_256_CTR: "AES-256",
  AES_256_KWP: "AES-256",
  HMAC_SHA1: "HMAC",
  HMAC_SHA224: "HMAC",
  HMAC_SHA256: "HMAC",
  HMAC_SHA384: "HMAC",
  HMAC_SHA512: "HMAC",
  ...rsa(
    [
      "RSA_SIGN_PSS_2048_SHA256",
      "RSA_SIGN_PSS_3072_SHA256",
      "RSA_SIGN_PSS_4096_SHA256",
      "RSA_SIGN_PSS_4096_SHA512",
      "RSA_SIGN_PKCS1_2048_SHA256",
      "RSA_SIGN_PKCS1_3072_SHA256",
      "RSA_SIGN_PKCS1_4096_SHA256",
      "RSA_SIGN_PKCS1_4096_SHA512",
      "RSA_SIGN_RAW_PKCS1_2048",
      "RSA_SIGN_RAW_PKCS1_3072",
      "RSA_SIGN_RAW_PKCS1_4096",
      "RSA_DECRYPT_OAEP_2048_SHA256",
      "RSA_DECRYPT_OAEP_3072_SHA256",
      "RSA_DECRYPT_OAEP_4096_SHA256",
      "RSA_DECRYPT_OAEP_4096_SHA512",
      "RSA_DECRYPT_OAEP_2048_SHA1",
      "RSA_DECRYPT_OAEP_3072_SHA1",
      "RSA_DECRYPT_OAEP_4096_SHA1",
    ],
    (bits) => `RSA-${bits}`,
  ),
  EC_SIGN_P256_SHA256: "ECDSA-P256",
  EC_SIGN_P384_SHA384: "ECDSA-P384",
  EC_SIGN_SECP256K1_SHA256: "ECDSA-secp256k1",
  EC_SIGN_ED25519: "Ed25519",
  KEM_ECDH_P256: "ECDH-P256",
  KEM_ECDH_P384: "ECDH-P384",
  ML_KEM_768: "ML-KEM-768",
  ML_KEM_1024: "ML-KEM-1024",
  // X-Wing combines ML-KEM-768 with X25519: a hybrid, not a pure PQ KEM.
  KEM_XWING: "X-Wing",
  PQ_SIGN_ML_DSA_44: "ML-DSA-44",
  PQ_SIGN_ML_DSA_65: "ML-DSA-65",
  PQ_SIGN_ML_DSA_87: "ML-DSA-87",
  PQ_SIGN_ML_DSA_44_EXTERNAL_MU: "ML-DSA-44",
  PQ_SIGN_ML_DSA_65_EXTERNAL_MU: "ML-DSA-65",
  PQ_SIGN_ML_DSA_87_EXTERNAL_MU: "ML-DSA-87",
  PQ_SIGN_SLH_DSA_SHA2_128S: "SLH-DSA-SHA2-128s",
  PQ_SIGN_HASH_SLH_DSA_SHA2_128S_SHA256: "SLH-DSA-SHA2-128s",
};

export const KmsKeyResourceType = rt({
  name: "KMS Key",
  id: "kms-key",
  iconKey: "key",
  description: "A Google Cloud KMS cryptographic key",
  fields: [
    f("name", "Name"),
    f("keyRing", "Key Ring"),
    f("location", "Location", { showcase: true, required: false }),
    f("purpose", "Purpose", { required: false }),
    f("algorithm", "Algorithm", {
      required: false,
      crypto: { role: "stored-key", values: KMS_ALGORITHMS },
    }),
    f("protectionLevel", "Protection Level", { required: false }),
    f("state", "State", { showcase: true, required: false }),
    f("rotationPeriod", "Rotation Period", { required: false }),
  ],
  outputs: [],
  dependsOn: [
    { fieldKey: "keyRing", targetTypeId: "kms-key-ring", targetKey: "name", label: "in key ring" },
  ],
  parentTypeId: "kms-key-ring",
  supportsCreate: true,
});
