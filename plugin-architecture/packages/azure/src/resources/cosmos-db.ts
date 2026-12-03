import { f, o, rt } from "@infrawrench/plugin-base";

export const CosmosDBAccountResourceType = rt({
  name: "Cosmos DB Account",
  id: "azure-cosmos-db",
  description: "An Azure Cosmos DB account",
  // Only the API for MongoDB has a cross-provider equivalent; the lister
  // stores the ARM account `kind`, the create form's value too.
  equivalence: [
    {
      category: "managed-mongodb",
      when: { fieldKey: "kind", oneOf: ["MongoDB"] },
      createFields: { kind: "MongoDB" },
    },
  ],
  fields: [
    f("name", "Name"),
    f("resourceGroup", "Resource Group", { showcase: true }),
    f("location", "Location", { showcase: true, sizing: "region" }),
    f("kind", "Kind", { showcase: true }),
    f("databaseAccountOfferType", "Offer Type"),
    f("provisioningState", "Provisioning State", { showcase: true }),
    f("consistencyLevel", "Consistency Level", { required: false }),
    f("enableAutomaticFailover", "Auto Failover", { kind: "boolean", required: false }),
    f("enableMultipleWriteLocations", "Multi-Region Writes", { kind: "boolean", required: false }),
    f("readLocations", "Read Locations", { required: false }),
    f("writeLocations", "Write Locations", { required: false }),
    f("keyVaultName", "Encryption Key Vault", {
      required: false,
      description: "Key Vault holding the customer-managed encryption key",
    }),
  ],
  outputs: [
    o("documentEndpoint", "Document Endpoint", { crypto: { role: "endpoint" } }),
    o("primaryKey", "Primary Key", { sensitive: true }),
    o("connectionString", "Connection String", { sensitive: true }),
  ],
  dependsOn: [
    { fieldKey: "resourceGroup", targetTypeId: "azure-resource-group", label: "in resource group" },
    {
      fieldKey: "keyVaultName",
      targetTypeId: "azure-key-vault",
      targetKey: "name",
      label: "encrypted with",
    },
  ],
  iconKey: "database",
  supportsCreate: true,
  supportsMetrics: true,
  peerIntegrations: [
    {
      pluginId: "mongodb",
      credentialMappings: [{ outputKey: "connectionString", credentialKey: "connectionString" }],
      tabLabel: "MongoDB",
      showWhen: { fieldKey: "kind", equals: "MongoDB" },
    },
  ],
  secretExportTemplates: [
    {
      id: "cosmos-connection",
      displayName: "Cosmos DB Connection",
      description: "Connection details for Azure Cosmos DB",
      entries: [
        { envKey: "COSMOS_ENDPOINT", outputKey: "documentEndpoint" },
        { envKey: "COSMOS_KEY", outputKey: "primaryKey" },
        { envKey: "COSMOS_CONNECTION_STRING", outputKey: "connectionString" },
      ],
    },
  ],
});
