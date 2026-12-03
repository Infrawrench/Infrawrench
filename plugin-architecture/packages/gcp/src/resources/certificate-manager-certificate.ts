import { f, o, rt } from "@infrawrench/plugin-base";

export const CertificateManagerCertificateResourceType = rt({
  name: "Certificate Manager Certificate",
  pinnable: false,
  id: "certificate-manager-certificate",
  iconKey: "certificate",
  description: "A Google Cloud Certificate Manager certificate, Google-managed or self-managed",
  fields: [
    f("name", "Name"),
    f("location", "Location", { showcase: true, required: false }),
    f("type", "Type", {
      showcase: true,
      kind: "enum",
      required: false,
      enumValues: ["MANAGED", "SELF_MANAGED", "MANAGED_IDENTITY"],
    }),
    f("state", "State", { showcase: true, required: false }),
    f("scope", "Scope", {
      kind: "enum",
      required: false,
      enumValues: ["DEFAULT", "EDGE_CACHE", "ALL_REGIONS", "CLIENT_AUTH"],
      description: "Where the certificate is served from",
    }),
    f("domains", "Domains", { required: false }),
    f("expireTime", "Expires", { showcase: true, required: false }),
    f("keyAlgorithm", "Key Algorithm", {
      required: false,
      description: "Public key algorithm of the certificate, read from the certificate itself",
      crypto: { role: "certificate-key" },
    }),
    f("issuanceConfig", "Issuance Config", {
      required: false,
      description: "The issuance configuration of a certificate issued by a private CA",
    }),
    f("inUse", "In Use", { kind: "boolean", required: false }),
    f("description", "Description", { required: false }),
  ],
  outputs: [o("domains", "Domains")],
  expiryFields: [
    { fieldKey: "expireTime", from: "expiry", kind: "tls-cert", label: "Certificate expires" },
  ],
});
