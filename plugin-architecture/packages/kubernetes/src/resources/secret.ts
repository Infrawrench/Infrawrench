import { f, rt } from "@infrawrench/plugin-base";

export const SecretResourceType = rt({
  name: "Secret",
  pinnable: false,
  id: "k8s-secret",
  iconKey: "secret",
  description: "A Kubernetes Secret that stores sensitive data like passwords and tokens",
  fields: [
    f("name", "Name"),
    f("namespace", "Namespace", { showcase: true }),
    f("qualifiedName", "Qualified Name", {
      required: false,
      description: "namespace/name, as referenced by objects in this namespace",
    }),
    f("type", "Type", { showcase: true, required: false }),
    f("keys", "Keys", { required: false }),
    f("dataCount", "Data Entries", { showcase: true, kind: "number", required: false }),
    f("certificateKeyAlgorithm", "Certificate Key Algorithm", {
      required: false,
      editable: false,
      description:
        "Public key algorithm of a TLS Secret's certificate (tls.crt). The private key is never read",
      crypto: { role: "certificate-key" },
    }),
  ],
  outputs: [],
  dependsOn: [
    // Namespaces report no external id; their identity is the bare name.
    {
      fieldKey: "namespace",
      targetTypeId: "k8s-namespace",
      targetKey: "name",
      label: "in namespace",
    },
  ],
  parentTypeId: "k8s-namespace",
  supportsCreate: true,
});
