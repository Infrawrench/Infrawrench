import { f, o, rt } from "@infrawrench/plugin-base";

export const AppServiceResourceType = rt({
  name: "App Service",
  id: "azure-app-service",
  description: "An Azure App Service web app",
  equivalence: "container-app",
  fields: [
    f("name", "Name"),
    f("resourceGroup", "Resource Group", { showcase: true }),
    f("location", "Location", { showcase: true, sizing: "region" }),
    f("state", "State", { showcase: true }),
    f("kind", "Kind", { showcase: true, required: false }),
    f("appServicePlan", "App Service Plan", { required: false }),
    f("httpsOnly", "HTTPS Only", { kind: "boolean", required: false }),
    f("linuxFxVersion", "Linux FX Version", { required: false }),
    f("subnetRef", "Integrated Subnet", {
      required: false,
      description: "Subnet the app is regional-VNet-integrated with",
    }),
    f("containerRegistry", "Container Registry", { required: false }),
    f("containerImage", "Container Image", {
      required: false,
      description: "Image a custom-container app runs, from its DOCKER| Linux FX version",
    }),
    f("managedIdentities", "Managed Identities", { required: false }),
  ],
  outputs: [
    o("defaultHostName", "Default Hostname", { crypto: { role: "endpoint" } }),
    o("outboundIpAddresses", "Outbound IPs"),
  ],
  dependsOn: [
    { fieldKey: "resourceGroup", targetTypeId: "azure-resource-group", label: "in resource group" },
    { fieldKey: "subnetRef", targetTypeId: "azure-subnet", label: "VNet integrated with" },
    {
      // `appServicePlan` holds the bare plan name (extractName over
      // `serverFarmId`), and a plan can live in a different resource group than
      // the app it hosts, so match the plan's `name` rather than its rg/name
      // external id.
      fieldKey: "appServicePlan",
      targetTypeId: "azure-app-service-plan",
      targetKey: "name",
      label: "runs on",
    },
    {
      fieldKey: "containerRegistry",
      targetTypeId: "azure-container-registry",
      targetKey: "loginServer",
      label: "pulls from",
    },
    {
      fieldKey: "managedIdentities",
      targetTypeId: "azure-managed-identity",
      targetKey: "name",
      label: "runs as",
    },
  ],
  iconKey: "deployment",
  // `<app>.azurewebsites.net`, and the SCM/Kudu sibling. App Service names are
  // globally unique, so the name match is exact.
  dnsServiceHosts: [
    {
      id: "azurewebsites",
      label: "App Service default hostname",
      hostPattern: String.raw`([a-z0-9][a-z0-9-]*)(?:\.scm)?\.azurewebsites\.net`,
      reason:
        "App Service names are globally unique and released on delete, so any Azure customer can create an app with the same name and serve it under your hostname.",
    },
  ],
  // Sleep/wake schedules: sites start / stop. Stopping an app does not stop
  // its App Service plan billing; it frees the plan's capacity for other apps.
  lifecycle: {
    startActionId: "start",
    stopActionId: "stop",
    statusFieldKey: "state",
    runningValues: ["Running"],
    stoppedValues: ["Stopped"],
  },
  // Vulnerability join for custom-container sites; built-in stacks leave
  // `containerImage` empty and simply match nothing.
  runningImages: { imageKeys: ["containerImage"], runningKey: "state", runningValues: ["Running"] },
  supportsCreate: true,
  supportsMetrics: true,
});
