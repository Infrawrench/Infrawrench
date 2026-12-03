import { f, rt } from "@infrawrench/plugin-base";

export const CaPoolResourceType = rt({
  name: "CA Pool",
  pinnable: false,
  id: "ca-pool",
  iconKey: "certificate",
  description:
    "A Certificate Authority Service pool: the certificate authorities that issue under one policy",
  fields: [
    f("name", "Name"),
    f("location", "Location", { showcase: true, required: false }),
    f("tier", "Tier", {
      showcase: true,
      kind: "enum",
      required: false,
      enumValues: ["ENTERPRISE", "DEVOPS"],
    }),
    f("allowedKeyTypes", "Allowed Key Types", {
      showcase: true,
      required: false,
      description:
        "The public keys a certificate request may carry. Any key is accepted when the pool names none",
    }),
    f("maximumLifetime", "Maximum Certificate Lifetime", { required: false }),
    f("publishCaCert", "Publishes CA Certificate", { kind: "boolean", required: false }),
    f("publishCrl", "Publishes CRL", { kind: "boolean", required: false }),
  ],
  outputs: [],
  supportsDelete: false,
});
