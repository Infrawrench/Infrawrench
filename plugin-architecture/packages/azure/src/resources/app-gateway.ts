import { f, o, rt } from "@infrawrench/plugin-base";

/**
 * Application Gateway's predefined TLS policies to the key exchanges their
 * cipher suites allow, from the table at
 * https://learn.microsoft.com/azure/application-gateway/application-gateway-ssl-policy-overview
 * (read 2026-12-03). The policy fixes protocol versions and cipher suites
 * only: Azure documents no curve list and no post-quantum group for
 * Application Gateway, so these are families, not named groups. `RSA` is the
 * `TLS_RSA_WITH_*` suites, where the certificate's key carries the exchange.
 * A `Custom` or `CustomV2` policy is not in the table and reads as unknown.
 */
const APP_GATEWAY_SSL_POLICIES: Record<string, readonly string[]> = {
  AppGwSslPolicy20150501: ["ECDHE", "DHE", "RSA"],
  AppGwSslPolicy20170401: ["ECDHE", "RSA"],
  AppGwSslPolicy20170401S: ["ECDHE", "RSA"],
  AppGwSslPolicy20220101: ["ECDHE"],
  AppGwSslPolicy20220101S: ["ECDHE"],
};

export const AppGatewayResourceType = rt({
  name: "Application Gateway",
  id: "azure-app-gateway",
  description: "An Azure Application Gateway (Layer 7 load balancer)",
  equivalence: "load-balancer",
  fields: [
    f("name", "Name"),
    f("resourceGroup", "Resource Group"),
    f("location", "Location", { showcase: true, sizing: "region" }),
    f("sku", "SKU"),
    f("tier", "Tier"),
    f("capacity", "Capacity", { kind: "number", required: false }),
    f("provisioningState", "Provisioning State", { showcase: true }),
    f("operationalState", "Operational State", { required: false }),
    // "Backend address pools: 100" and "HTTP listeners: 200" (of which 100 may route
    // traffic) for every Application Gateway SKU, read 2026-11-23 at
    // https://learn.microsoft.com/azure/azure-resource-manager/management/azure-subscription-service-limits#azure-application-gateway-limits
    f("backendPoolCount", "Backend Pools", {
      showcase: true,
      kind: "number",
      required: false,
      usage: { limit: { constant: 100 }, unit: "pools" },
    }),
    f("httpListenerCount", "HTTP Listeners", {
      showcase: true,
      kind: "number",
      required: false,
      usage: { limit: { constant: 200 }, unit: "listeners" },
    }),
    f("publicIpNames", "Frontend Public IPs", { required: false }),
    f("subnetRefs", "Subnets", { required: false }),
    f("keyVaults", "Certificate Key Vaults", {
      required: false,
      description: "Key Vaults the listener certificates are sourced from",
    }),
    f("sslPolicy", "TLS Policy", {
      required: false,
      editable: false,
      description:
        "The gateway's predefined TLS policy, the default one when none is set, or Custom or CustomV2",
      crypto: { role: "tls-policy", values: APP_GATEWAY_SSL_POLICIES },
    }),
  ],
  outputs: [o("frontendIp", "Frontend IP")],
  dependsOn: [
    { fieldKey: "resourceGroup", targetTypeId: "azure-resource-group", label: "in resource group" },
    {
      fieldKey: "publicIpNames",
      targetTypeId: "azure-public-ip",
      targetKey: "name",
      label: "fronted by",
    },
    { fieldKey: "subnetRefs", targetTypeId: "azure-subnet", label: "in subnet" },
    {
      fieldKey: "keyVaults",
      targetTypeId: "azure-key-vault",
      targetKey: "name",
      label: "certificates from",
    },
  ],
  // Sleep/wake schedules: applicationGateways start / stop. A stopped gateway
  // stops instance billing; its public IP keeps billing.
  lifecycle: {
    startActionId: "start",
    stopActionId: "stop",
    statusFieldKey: "operationalState",
    runningValues: ["Running"],
    stoppedValues: ["Stopped"],
  },
  supportsMetrics: true,
  iconKey: "network",
  attachTargets: [
    {
      pluginId: "azure",
      resourceTypeId: "azure-vm",
      matchField: "location",
      verb: "Add backend",
    },
  ],
});
