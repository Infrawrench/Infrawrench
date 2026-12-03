import { f, rt } from "@infrawrench/plugin-base";

/**
 * A cert-manager `Certificate` (`cert-manager.io/v1`). cert-manager is an
 * add-on: the type lists nothing on a cluster without its CRDs.
 */
export const CertificateResourceType = rt({
  name: "Certificate",
  plural: "Certificates",
  pinnable: false,
  id: "k8s-certificate",
  iconKey: "certificate",
  description: "A cert-manager Certificate that issues and renews a TLS certificate into a Secret",
  fields: [
    f("name", "Name"),
    f("namespace", "Namespace", { showcase: true }),
    f("ready", "Ready", {
      showcase: true,
      required: false,
      editable: false,
      description: "Status of the Ready condition: True, False or Unknown",
    }),
    f("readyMessage", "Ready Message", { required: false, editable: false }),
    f("commonName", "Common Name", { required: false }),
    f("dnsNames", "DNS Names", { required: false }),
    f("issuer", "Issuer", {
      showcase: true,
      required: false,
      description: "Kind and name of the Issuer or ClusterIssuer that signs the certificate",
    }),
    f("secret", "Secret", {
      required: false,
      description: "namespace/name of the Secret the certificate and its key are written to",
    }),
    f("keyAlgorithm", "Key Algorithm", {
      showcase: true,
      required: false,
      editable: false,
      description:
        "Private key algorithm the Certificate asks for. cert-manager generates RSA 2048 when the manifest names none",
      crypto: { role: "certificate-key" },
    }),
    f("privateKeyAlgorithm", "Private Key Algorithm (spec)", {
      required: false,
      description: "spec.privateKey.algorithm as written; empty when unset",
    }),
    f("privateKeySize", "Private Key Size (spec)", {
      kind: "number",
      required: false,
      description:
        "spec.privateKey.size as written: bits for RSA, the curve for ECDSA, the parameter set for ML-DSA",
    }),
    f("rotationPolicy", "Key Rotation Policy", { required: false }),
    f("duration", "Duration", { required: false }),
    f("renewBefore", "Renew Before", { required: false }),
    f("notAfter", "Expires", { required: false, editable: false }),
    f("renewalTime", "Renewal Time", { required: false, editable: false }),
  ],
  outputs: [],
  expiryFields: [
    { fieldKey: "notAfter", from: "expiry", kind: "tls-cert", label: "Certificate expires" },
  ],
  dependsOn: [
    // Namespaces report no external id; their identity is the bare name.
    {
      fieldKey: "namespace",
      targetTypeId: "k8s-namespace",
      targetKey: "name",
      label: "in namespace",
    },
    // A Certificate writes to a Secret in its own namespace.
    {
      fieldKey: "secret",
      targetTypeId: "k8s-secret",
      targetKey: "qualifiedName",
      label: "writes to",
    },
  ],
  parentTypeId: "k8s-namespace",
  supportsCreate: true,
});
