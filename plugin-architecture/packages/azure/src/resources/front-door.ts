import { f, o, rt } from "@infrawrench/plugin-base";
import { FRONT_DOOR_GROUP_POLICIES, FRONT_DOOR_TLS_GROUP_VALUES } from "../front-door-tls.js";

const GROUPS_DESCRIPTION =
  "Key exchange groups offered to clients. Used when the policy is Custom: a comma-separated list from SecP256r1MLKEM768, SecP384r1MLKEM1024, X25519MLKEM768, prime256v1, secp384r1, secp521r1 and X25519";

export const FrontDoorProfileResourceType = rt({
  name: "Front Door Profile",
  id: "azure-front-door",
  description: "An Azure Front Door Standard or Premium profile",
  fields: [
    f("name", "Name"),
    f("resourceGroup", "Resource Group", { showcase: true }),
    f("sku", "SKU", { showcase: true }),
    f("provisioningState", "Provisioning State", { showcase: true, required: false }),
    f("resourceState", "Resource State", { required: false }),
    f("originResponseTimeoutSeconds", "Origin Response Timeout (s)", {
      kind: "number",
      required: false,
    }),
  ],
  outputs: [o("frontDoorId", "Front Door ID"), o("resourceId", "Resource ID")],
  dependsOn: [
    { fieldKey: "resourceGroup", targetTypeId: "azure-resource-group", label: "in resource group" },
  ],
  supportsMetrics: true,
  iconKey: "network",
});

export const FrontDoorEndpointResourceType = rt({
  name: "Front Door Endpoint",
  id: "azure-front-door-endpoint",
  description: "An endpoint of an Azure Front Door profile, with its default azurefd.net domain",
  fields: [
    f("name", "Name"),
    f("profileName", "Profile", { showcase: true }),
    f("resourceGroup", "Resource Group"),
    f("enabledState", "State", { showcase: true, required: false }),
    f("provisioningState", "Provisioning State", { showcase: true, required: false }),
    f("deploymentStatus", "Deployment Status", { required: false }),
    f("serverTlsGroupPolicy", "Key Exchange Policy", {
      required: false,
      description: "Default Front Door domains always use the Standard key exchange policy",
    }),
    f("serverTlsGroups", "Key Exchange Groups", {
      required: false,
      description: "Key exchange groups the default domain offers to clients",
      crypto: { role: "tls-policy", values: FRONT_DOOR_TLS_GROUP_VALUES },
    }),
  ],
  outputs: [
    o("hostName", "Hostname", { dnsValue: "hostname", crypto: { role: "endpoint" } }),
    o("resourceId", "Resource ID"),
  ],
  dependsOn: [
    { fieldKey: "resourceGroup", targetTypeId: "azure-resource-group", label: "in resource group" },
    {
      fieldKey: "profileName",
      targetTypeId: "azure-front-door",
      matchTemplate: "{resourceGroup}/{profileName}",
      label: "in profile",
    },
  ],
  iconKey: "network",
});

export const FrontDoorDomainResourceType = rt({
  name: "Front Door Custom Domain",
  id: "azure-front-door-domain",
  description: "A custom domain on an Azure Front Door profile, with its TLS settings",
  fields: [
    f("name", "Name", { editable: false }),
    f("profileName", "Profile", { showcase: true, editable: false }),
    f("resourceGroup", "Resource Group", { editable: false }),
    f("domainValidationState", "Validation", { showcase: true, required: false, editable: false }),
    f("provisioningState", "Provisioning State", {
      showcase: true,
      required: false,
      editable: false,
    }),
    f("deploymentStatus", "Deployment Status", { required: false, editable: false }),
    f("certificateType", "Certificate", { required: false, editable: false }),
    f("minimumTlsVersion", "Minimum TLS Version", { required: false, editable: false }),
    f("cipherSuiteSetType", "Cipher Suite Set", { required: false, editable: false }),
    f("serverTlsGroupPolicy", "Key Exchange Policy", {
      kind: "enum",
      enumValues: [...FRONT_DOOR_GROUP_POLICIES],
      required: false,
      description:
        "Standard and Enhanced are sets Azure manages; Custom uses the groups listed below",
    }),
    f("serverTlsGroups", "Key Exchange Groups", {
      required: false,
      description: GROUPS_DESCRIPTION,
      crypto: { role: "tls-policy", values: FRONT_DOOR_TLS_GROUP_VALUES },
    }),
  ],
  outputs: [
    o("hostName", "Hostname", { dnsValue: "hostname", crypto: { role: "endpoint" } }),
    o("resourceId", "Resource ID"),
  ],
  dependsOn: [
    { fieldKey: "resourceGroup", targetTypeId: "azure-resource-group", label: "in resource group" },
    {
      fieldKey: "profileName",
      targetTypeId: "azure-front-door",
      matchTemplate: "{resourceGroup}/{profileName}",
      label: "in profile",
    },
  ],
  supportsUpdate: true,
  iconKey: "network",
});
