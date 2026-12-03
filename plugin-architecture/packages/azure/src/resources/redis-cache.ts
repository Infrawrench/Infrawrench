import { f, o, rt } from "@infrawrench/plugin-base";

export const RedisCacheResourceType = rt({
  name: "Redis Cache",
  id: "azure-redis-cache",
  description: "An Azure Cache for Redis instance",
  equivalence: "managed-redis",
  fields: [
    f("name", "Name"),
    f("resourceGroup", "Resource Group"),
    f("location", "Location", { showcase: true, sizing: "region" }),
    f("sku", "SKU", { showcase: true }),
    f("capacity", "Capacity", { kind: "number" }),
    f("provisioningState", "Provisioning State", { showcase: true }),
    f("redisVersion", "Redis Version", { required: false }),
    f("nonSslPort", "Non-SSL Port Enabled", { kind: "boolean", required: false }),
    f("shardCount", "Shard Count", { showcase: true, kind: "number", required: false }),
  ],
  outputs: [
    o("hostName", "Hostname", { crypto: { role: "endpoint", port: 6380 } }),
    o("port", "SSL Port"),
    o("primaryKey", "Primary Key", { sensitive: true }),
    o("connectionString", "Connection String", { sensitive: true }),
  ],
  dependsOn: [
    { fieldKey: "resourceGroup", targetTypeId: "azure-resource-group", label: "in resource group" },
  ],
  iconKey: "cache",
  supportsCreate: true,
  supportsMetrics: true,
  // `fetchAzureMetricSeries` labels a series with Azure Monitor's display name:
  // "Used Memory Percentage" for `usedmemorypercentage` (Percent) at
  // https://learn.microsoft.com/azure/azure-monitor/reference/supported-metrics/microsoft-cache-redis-metrics
  // (read 2026-11-23)
  capacityMetrics: [
    {
      seriesLabel: "Used Memory Percentage",
      limit: { constant: 100 },
      unit: "%",
      label: "Memory",
    },
  ],
  peerIntegrations: [
    {
      pluginId: "redis",
      credentialMappings: [{ outputKey: "connectionString", credentialKey: "connectionString" }],
      tabLabel: "Redis",
    },
  ],
  secretExportTemplates: [
    {
      id: "redis-connection",
      displayName: "Redis Connection",
      description: "Azure Redis Cache connection details",
      entries: [
        { envKey: "REDIS_HOST", outputKey: "hostName" },
        { envKey: "REDIS_PORT", outputKey: "port" },
        { envKey: "REDIS_PASSWORD", outputKey: "primaryKey" },
        { envKey: "REDIS_URL", outputKey: "connectionString" },
      ],
    },
  ],
  postureChecks: [
    {
      id: "azure-redis-non-ssl-port",
      title: "Non-TLS port enabled",
      severity: "high",
      category: "encryption",
      conditions: [{ fieldKey: "nonSslPort", when: "truthy" }],
      reason:
        "The cache accepts connections on the unencrypted 6379 port, so credentials and cached data cross the network in clear text.",
    },
  ],
});
