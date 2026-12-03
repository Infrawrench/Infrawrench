import { f, o, rt } from "@infrawrench/plugin-base";

export const IAMServerCertificateResourceType = rt({
  name: "IAM Server Certificate",
  id: "iam-server-certificate",
  description: "An SSL/TLS server certificate stored in AWS Identity and Access Management",
  fields: [
    f("name", "Name"),
    f("serverCertificateId", "Certificate ID"),
    f("path", "Path", { required: false }),
    // Read from the certificate's public key; the certificate itself is not stored.
    f("keyAlgorithm", "Key Algorithm", {
      showcase: true,
      required: false,
      crypto: { role: "certificate-key" },
    }),
    f("uploadDate", "Uploaded", { required: false }),
    f("expiration", "Valid Until", { required: false }),
  ],
  outputs: [o("certificateArn", "Certificate ARN")],
  expiryFields: [
    { fieldKey: "expiration", from: "expiry", kind: "tls-cert", label: "Certificate expires" },
  ],
  iconKey: "certificate",
});
