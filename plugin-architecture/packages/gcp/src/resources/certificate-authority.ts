import { f, rt } from "@infrawrench/plugin-base";

/**
 * CA Service `KeyVersionSpec.algorithm` (enum `SignHashAlgorithm`, privateca v1
 * discovery document, revision 20261111) to the key it makes. The lister uses
 * this only for a CA with no certificate yet; otherwise the key algorithm is
 * read from the CA certificate, which is also right for a CA on a Cloud KMS
 * key version of the customer's own, where the API names no algorithm.
 */
export const CA_KEY_SPEC_ALGORITHMS: Record<string, string> = {
  RSA_PSS_2048_SHA256: "RSA-2048",
  RSA_PSS_3072_SHA256: "RSA-3072",
  RSA_PSS_4096_SHA256: "RSA-4096",
  RSA_PKCS1_2048_SHA256: "RSA-2048",
  RSA_PKCS1_3072_SHA256: "RSA-3072",
  RSA_PKCS1_4096_SHA256: "RSA-4096",
  EC_P256_SHA256: "ECDSA-P256",
  EC_P384_SHA384: "ECDSA-P384",
};

export const CertificateAuthorityResourceType = rt({
  name: "Certificate Authority",
  plural: "Certificate Authorities",
  pinnable: false,
  id: "certificate-authority",
  iconKey: "certificate",
  description: "A Certificate Authority Service certificate authority, root or subordinate",
  fields: [
    f("name", "Name"),
    f("caPool", "CA Pool"),
    f("location", "Location", { showcase: true, required: false }),
    f("type", "Type", {
      showcase: true,
      kind: "enum",
      required: false,
      enumValues: ["SELF_SIGNED", "SUBORDINATE"],
    }),
    f("tier", "Tier", { kind: "enum", required: false, enumValues: ["ENTERPRISE", "DEVOPS"] }),
    f("state", "State", { showcase: true, required: false }),
    f("keyAlgorithm", "Key Algorithm", {
      showcase: true,
      required: false,
      description:
        "Public key algorithm of the CA's signing key, read from the CA certificate, or from the key spec before one is issued",
      crypto: { role: "certificate-key" },
    }),
    f("keySpec", "Key Spec", {
      required: false,
      description:
        "The managed key's signing algorithm, or the Cloud KMS key version the CA signs with",
    }),
    f("commonName", "Common Name", { required: false }),
    f("lifetime", "Lifetime", { required: false }),
    f("expireTime", "Certificate Expires", { showcase: true, required: false }),
  ],
  outputs: [],
  dependsOn: [{ fieldKey: "caPool", targetTypeId: "ca-pool", targetKey: "name", label: "in pool" }],
  parentTypeId: "ca-pool",
  showInSidebar: true,
  expiryFields: [
    { fieldKey: "expireTime", from: "expiry", kind: "tls-cert", label: "CA certificate expires" },
  ],
  supportsDelete: false,
});
