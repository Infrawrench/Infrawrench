import { f, o, rt } from "@infrawrench/plugin-base";

export const KeyVaultKeyResourceType = rt({
  name: "Key Vault Key",
  id: "azure-key-vault-key",
  description: "A cryptographic key held in an Azure Key Vault",
  fields: [
    f("name", "Name"),
    f("vaultName", "Key Vault", { showcase: true }),
    f("resourceGroup", "Resource Group"),
    f("location", "Location", { required: false }),
    // Derived by the lister from `kty`, `keySize` and `curveName`: RSA-2048,
    // ECDSA-P256, AES-256. Key Vault offers no post-quantum key type
    // (https://learn.microsoft.com/azure/key-vault/keys/about-keys-details,
    // read 2026-12-03). Left out when the key's details could not be read.
    f("keyAlgorithm", "Key Algorithm", {
      showcase: true,
      required: false,
      description: "The key's algorithm and size or curve",
      crypto: { role: "stored-key" },
    }),
    f("keyType", "Key Type", {
      required: false,
      description: "The key type Azure reports (RSA, RSA-HSM, EC, EC-HSM, oct, oct-HSM)",
    }),
    f("keySize", "Key Size (bits)", { kind: "number", required: false }),
    f("curve", "Curve", { required: false }),
    f("hsmBacked", "HSM Backed", { kind: "boolean", required: false }),
    f("keyOps", "Operations", { required: false }),
    f("enabled", "Enabled", { showcase: true, kind: "boolean", required: false }),
    f("expiresAt", "Expires", { required: false }),
    f("notBefore", "Not Before", { required: false }),
    f("autoRotate", "Automatic Rotation", {
      kind: "boolean",
      required: false,
      description: "Whether the key's rotation policy rotates it on a schedule",
    }),
  ],
  outputs: [o("keyUri", "Key URI"), o("keyUriWithVersion", "Current Version URI")],
  dependsOn: [
    { fieldKey: "resourceGroup", targetTypeId: "azure-resource-group", label: "in resource group" },
    {
      fieldKey: "vaultName",
      targetTypeId: "azure-key-vault",
      matchTemplate: "{resourceGroup}/{vaultName}",
      label: "in vault",
    },
  ],
  iconKey: "secret",
  supportsCreate: true,
  // The management API can create a key and read it; deleting one is a data
  // plane operation (and soft-deletes into the vault's recycle bin).
  supportsDelete: false,
});
