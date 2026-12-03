import { f, o, rt } from "@infrawrench/plugin-base";

export const KeyVaultResourceType = rt({
  name: "Key Vault",
  id: "azure-key-vault",
  description: "An Azure Key Vault for managing secrets, keys, and certificates",
  fields: [
    f("name", "Name"),
    f("resourceGroup", "Resource Group", { showcase: true }),
    f("location", "Location", { showcase: true }),
    f("sku", "SKU", { showcase: true }),
    f("provisioningState", "Provisioning State", { showcase: true, required: false }),
    f("enableSoftDelete", "Soft Delete", { kind: "boolean", required: false }),
    f("enablePurgeProtection", "Purge Protection", { kind: "boolean", required: false }),
    f("enableRbacAuthorization", "RBAC Auth", { kind: "boolean", required: false }),
  ],
  outputs: [o("vaultUri", "Vault URI", { crypto: { role: "endpoint" } })],
  dependsOn: [
    { fieldKey: "resourceGroup", targetTypeId: "azure-resource-group", label: "in resource group" },
  ],
  iconKey: "secret",
  supportsCreate: true,
  supportsMetrics: true,
  secretExportTemplates: [
    {
      id: "key-vault-uri",
      displayName: "Key Vault URI",
      description: "Vault URI for SDK / azure-cli access",
      entries: [{ envKey: "AZURE_KEY_VAULT_URI", outputKey: "vaultUri" }],
    },
  ],
  postureChecks: [
    {
      id: "azure-key-vault-no-purge-protection",
      title: "Purge protection disabled",
      severity: "medium",
      category: "data-protection",
      conditions: [{ fieldKey: "enablePurgeProtection", when: "falsy" }],
      reason:
        "Without purge protection, a deleted vault or secret can be permanently purged before the soft-delete window ends. One compromised credential can destroy every secret.",
    },
  ],
});
