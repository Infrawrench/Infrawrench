import { f, rt } from "@infrawrench/plugin-base";

export const SSLCertificateResourceType = rt({
  name: "SSL Certificate",
  pinnable: false,
  id: "ssl-certificate",
  description: "An SSL/TLS certificate managed by Cloudflare",
  fields: [
    f("hosts", "Hosts"),
    f("issuer", "Issuer", { required: false }),
    f("status", "Status", { showcase: true }),
    f("type", "Type", { showcase: true, required: false }),
    f("expiresOn", "Expires", { required: false }),
    f("signature", "Signature Algorithm", {
      required: false,
      editable: false,
      description:
        "The algorithm the certificate is signed with. Cloudflare reports no key type, so this is the issuer's algorithm, which is usually the certificate's own",
      crypto: { role: "certificate-key" },
    }),
    f("zoneName", "Zone", { required: false }),
  ],
  outputs: [],
  dependsOn: [{ fieldKey: "zoneName", targetTypeId: "zone", targetKey: "name", label: "in zone" }],
  expiryFields: [
    { fieldKey: "expiresOn", from: "expiry", kind: "tls-cert", label: "Certificate expires" },
  ],
  parentTypeId: "zone",
  supportsCreate: true,
  iconKey: "certificate",
});
