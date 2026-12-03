import { defineCredentials, definePlugin } from "@infrawrench/plugin-base";
import { attemptFn } from "@infrawrench/plugin-base/effect";
import type {
  PluginManifest,
  ResourceTypeDefinition,
  CredentialsOf,
} from "@infrawrench/plugin-base";
import { AZURE_FOCUS } from "./focus-services.js";
import { AzureClient } from "./client.js";
import { AZURE_CI_CREDENTIAL } from "./ci-credential.js";
import { AZURE_CI_EXECUTOR } from "./ci-executor.js";
import { parseStatusFeed, statusFeed } from "./status-feed.js";
import { fetchPriceCatalog, priceCatalog } from "./price-catalog.js";
import { azureTerraformExport } from "./terraform.js";
import { azureRemediationCommands } from "./remediation.js";
import { AZURE_IDLE_FINDINGS } from "./idle-findings.js";
import { VMResourceType } from "./resources/vm.js";
import { DiskResourceType } from "./resources/disk.js";
import { VNetResourceType } from "./resources/vnet.js";
import { SubnetResourceType } from "./resources/subnet.js";
import { RouteTableResourceType } from "./resources/route-table.js";
import { NatGatewayResourceType } from "./resources/nat-gateway.js";
import { AKSClusterResourceType } from "./resources/aks-cluster.js";
import { SQLDatabaseResourceType } from "./resources/sql-database.js";
import { CosmosDBAccountResourceType } from "./resources/cosmos-db.js";
import { StorageAccountResourceType } from "./resources/storage-account.js";
import { FunctionAppResourceType } from "./resources/function-app.js";
import { AppServiceResourceType } from "./resources/app-service.js";
import { AppServicePlanResourceType } from "./resources/app-service-plan.js";
import { ContainerInstanceResourceType } from "./resources/container-instance.js";
import { KeyVaultResourceType } from "./resources/key-vault.js";
import { KeyVaultKeyResourceType } from "./resources/key-vault-key.js";
import {
  FrontDoorDomainResourceType,
  FrontDoorEndpointResourceType,
  FrontDoorProfileResourceType,
} from "./resources/front-door.js";
import { RedisCacheResourceType } from "./resources/redis-cache.js";
import { ServiceBusNamespaceResourceType } from "./resources/service-bus.js";
import { ContainerRegistryResourceType } from "./resources/container-registry.js";
import { LoadBalancerResourceType } from "./resources/load-balancer.js";
import { DNSZoneResourceType } from "./resources/dns-zone.js";
import { PrivateDNSZoneResourceType } from "./resources/private-dns-zone.js";
import { ResourceGroupResourceType } from "./resources/resource-group.js";
import { NSGResourceType } from "./resources/nsg.js";
import { PublicIPResourceType } from "./resources/public-ip.js";
import { PostgresFlexibleServerResourceType } from "./resources/postgres-flexible.js";
import { MySQLFlexibleServerResourceType } from "./resources/mysql-flexible.js";
import { EventHubNamespaceResourceType } from "./resources/event-hub.js";
import { AppGatewayResourceType } from "./resources/app-gateway.js";
import { LogAnalyticsWorkspaceResourceType } from "./resources/log-analytics.js";
import { ManagedIdentityResourceType } from "./resources/managed-identity.js";
import { AppRegistrationResourceType } from "./resources/app-registration.js";
import { FirewallResourceType } from "./resources/firewall.js";
import { ContainerAppResourceType } from "./resources/container-app.js";
import { ContainerAppEnvironmentResourceType } from "./resources/container-app-environment.js";
import { ContainerAppJobResourceType } from "./resources/container-app-job.js";
import { ManagedRedisResourceType } from "./resources/managed-redis.js";
import { AIServicesAccountResourceType } from "./resources/ai-services.js";
import { AZURE_TRANSFER_RATES } from "./transfer-rates.js";

export const manifest = {
  id: "azure",
  egressHosts: [
    "*.azure.com",
    "*.windows.net",
    "*.microsoftonline.com",
    "management.azure.com",
    "login.microsoftonline.com",
    "graph.microsoft.com",
  ],
  displayName: "Microsoft Azure",
  description:
    "Manage Azure infrastructure: VMs, AKS, SQL, Cosmos DB, Storage, Functions, and more",
  logoSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <rect width="100" height="100" rx="12" fill="#0078D4"/>
    <g transform="translate(10,6) scale(3.33)" fill="#fff">
      <path d="M22.379 23.343a1.62 1.62 0 0 0 1.536-2.14v.002L17.35 1.76A1.62 1.62 0 0 0 15.816.657H8.184A1.62 1.62 0 0 0 6.65 1.76L.086 21.204a1.62 1.62 0 0 0 1.536 2.139h4.741a1.62 1.62 0 0 0 1.535-1.103l.977-2.892 4.947 3.675c.28.208.618.32.966.32m-3.084-12.531 3.624 10.739a.54.54 0 0 1-.51.713v-.001h-.03a.54.54 0 0 1-.322-.106l-9.287-6.9h4.853m6.313 7.006c.116-.326.13-.694.007-1.058L9.79 1.76a1.722 1.722 0 0 0-.007-.02h6.034a.54.54 0 0 1 .512.366l6.562 19.445a.54.54 0 0 1-.338.684"/>
    </g>
  </svg>`,
  // The tokens this plugin issues, so a leak a secret scanner reports can be
  // matched to an account here. Identifiers from GitHub's supported secret
  // scanning patterns and GitLab's secret detection rules (verified 2026-10).
  tokenFormats: [
    {
      id: "client-secret",
      label: "Microsoft Entra client secret",
      scannerTypes: ["azure_active_directory_application_secret", "AzureEntraClientSecret"],
      credentialFields: ["clientSecret"],
      manageUrl:
        "https://portal.azure.com/#view/Microsoft_AAD_IAM/ActiveDirectoryMenuBlade/~/RegisteredApps",
    },
  ],
  credentialFields: defineCredentials([
    {
      key: "tenantId",
      label: "Tenant ID",
      description: "Azure Active Directory tenant (directory) ID.",
      sensitive: false,
      placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    },
    {
      key: "clientId",
      label: "Client ID",
      description: "Application (client) ID of the Azure AD service principal.",
      sensitive: false,
      placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    },
    {
      key: "clientSecret",
      label: "Client Secret",
      description: "Client secret for the service principal.",
      sensitive: true,
      placeholder: "Secret value...",
    },
    {
      key: "subscriptionId",
      label: "Subscription ID",
      description: "Azure subscription to manage.",
      sensitive: false,
      placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    },
  ]),
  rateLimit: { capacity: 100, refillPerSecond: 5 },
  // Cost Management Query API (Daily) at subscription scope, in three passes:
  // consumption grouped by ServiceName + ResourceLocation over ActualCost, the
  // same over AmortizedCost, and everything else grouped by ChargeType +
  // BenefitId. Needs the "Cost Management Reader" role: plain "Reader" is not
  // enough. Azure serves ~13 months of cost history.
  //
  // `chargeTypes` is declared because the third pass makes the distinction
  // real: purchases, refunds, tax and rounding adjustments are told apart from
  // consumption and, where Azure reports a benefit, attributed to it.
  //
  // `amortization` is declared because the two consumption passes are paired:
  // the gap between them is what commitments delivered, which is also the only
  // way Azure prices reservation-covered usage at anything but zero. The pass
  // is optional per subscription (pay-as-you-go scopes may refuse it), and a
  // refusal degrades to unamortized cash rows rather than failing collection:
  // exactly the fallback this flag's contract describes for a mixed estate.
  costs: {
    focus: AZURE_FOCUS,
    dimensions: ["service", "region"],
    maxHistoryDays: 395,
    restatementDays: 3,
    chargeTypes: true,
    amortization: true,
    // Reservation and savings plan discounts spread evenly over eligible
    // usage; see "Blended commitment discounts" in cost-data.ts.
    blending: true,
  },
  // Tenant-level Microsoft.Capacity reservation list and
  // Microsoft.BillingBenefits savings-plan list. Needs the service principal
  // to hold Reader (or Reservations Reader / Savings plan Reader) on them:
  // surfaced in the plugin docs.
  commitments: {
    kinds: ["reservation", "savings_plan"],
    discount: { min: 0.36, max: 0.72, basis: "range" },
  },
  // Container image findings from Microsoft Defender for Cloud: individual
  // `SoftwareUpdate` recommendations on `.containerimage` resources, read
  // through Azure Resource Graph (the grouped sub-assessment model retired
  // on 2026-07-31). Reader on the subscription is enough to read them, but
  // the scanner only runs under the paid Defender for Containers or Defender
  // CSPM plan with registry access on, hence `requiresElevatedCredential`.
  vulnerabilities: {
    label: "Microsoft Defender for Cloud",
    consoleUrl: "https://portal.azure.com/#blade/Microsoft_Azure_Security/SecurityMenuBlade/0",
    requiresElevatedCredential: true,
  },
  statusFeed,
  priceCatalog,
  // Metric-based idle findings (load balancers, NAT gateways, application
  // gateways) read from Azure Monitor once a day and priced from the Retail
  // Prices API. Needs Microsoft.Insights/metrics/read (Monitoring Reader or
  // Reader on the subscription). See `idle-findings.ts`.
  idleFindings: AZURE_IDLE_FINDINGS,
  // Published transfer rates, for pricing a Kubernetes cluster's traffic on
  // this provider's network. A price list, not a capability: schedules nothing.
  transferRates: AZURE_TRANSFER_RATES,
  // CI jobs on a fresh VM, a container group or an ACR Tasks run per job,
  // each in a resource group of its own that teardown deletes, none with a
  // managed identity. Needs the actions `ciPreflight` names. See
  // `ci-executor.ts`.
  ciExecutor: AZURE_CI_EXECUTOR,
  // The service principal for a CI job's `connections:`. The CLI takes no
  // outside token, so it is the stored secret. See `ci-credential.ts`.
  ciCredential: AZURE_CI_CREDENTIAL,
} satisfies PluginManifest;

export type Credentials = CredentialsOf<typeof manifest>;

const resourceTypes: ResourceTypeDefinition[] = [
  ResourceGroupResourceType,
  VMResourceType,
  DiskResourceType,
  VNetResourceType,
  SubnetResourceType,
  RouteTableResourceType,
  NatGatewayResourceType,
  AKSClusterResourceType,
  SQLDatabaseResourceType,
  CosmosDBAccountResourceType,
  StorageAccountResourceType,
  FunctionAppResourceType,
  AppServiceResourceType,
  AppServicePlanResourceType,
  ContainerInstanceResourceType,
  KeyVaultResourceType,
  RedisCacheResourceType,
  ServiceBusNamespaceResourceType,
  ContainerRegistryResourceType,
  LoadBalancerResourceType,
  DNSZoneResourceType,
  PrivateDNSZoneResourceType,
  NSGResourceType,
  PublicIPResourceType,
  PostgresFlexibleServerResourceType,
  MySQLFlexibleServerResourceType,
  EventHubNamespaceResourceType,
  AppGatewayResourceType,
  LogAnalyticsWorkspaceResourceType,
  ManagedIdentityResourceType,
  AppRegistrationResourceType,
  FirewallResourceType,
  ContainerAppResourceType,
  ContainerAppEnvironmentResourceType,
  ContainerAppJobResourceType,
  ManagedRedisResourceType,
  AIServicesAccountResourceType,
  KeyVaultKeyResourceType,
  FrontDoorProfileResourceType,
  FrontDoorEndpointResourceType,
  FrontDoorDomainResourceType,
];

export const plugin = definePlugin({
  manifest,
  resourceTypes,
  createClient: (credentials, services) => new AzureClient(credentials, resourceTypes, services),
  testCredentials: {
    tenantId: "test-tenant-id",
    clientId: "test-client-id",
    clientSecret: "test-client-secret",
    subscriptionId: "test-subscription-id",
  },
  parseStatusFeed,
  fetchPriceCatalog: attemptFn(fetchPriceCatalog),
  terraformExport: azureTerraformExport,
  remediationCommands: azureRemediationCommands,
});
