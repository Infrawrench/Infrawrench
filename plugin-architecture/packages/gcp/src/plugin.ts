import { defineCredentials, definePlugin } from "@infrawrench/plugin-base";
import type {
  PluginManifest,
  ResourceTypeDefinition,
  CredentialsOf,
} from "@infrawrench/plugin-base";
import { GCP_IDLE_FINDINGS } from "./idle-findings.js";
import { GCP_FOCUS } from "./focus-services.js";
import { GcpClient } from "./client.js";
import { GCP_CI_CREDENTIAL } from "./ci-credential.js";
import { GCP_CI_EXECUTOR } from "./ci-executor.js";
import { GCP_DEPLOY_TARGET } from "./deploy-cloud-run.js";
import { parseStatusFeed, statusFeed } from "./status-feed.js";
import { gcpPriceCatalog } from "./price-catalog.js";
import { gcpPreflight, buildGcpPolicyTemplate } from "./preflight.js";
import { gcpTerraformExport } from "./terraform.js";
import { gcpBusinessMetricSource } from "./business-metric-source.js";
import { gcpRemediationCommands } from "./remediation.js";
import { GcpProjectResourceType } from "./resources/project.js";
import { GceInstanceResourceType } from "./resources/gce-instance.js";
import { GceDiskResourceType } from "./resources/gce-disk.js";
import { GkeClusterResourceType } from "./resources/gke-cluster.js";
import { CloudSqlInstanceResourceType } from "./resources/cloudsql-instance.js";
import { SpannerInstanceResourceType } from "./resources/spanner-instance.js";
import { SpannerDatabaseResourceType } from "./resources/spanner-database.js";
import { SpannerBackupResourceType } from "./resources/spanner-backup.js";
import { BigtableInstanceResourceType } from "./resources/bigtable-instance.js";
import { FirestoreDatabaseResourceType } from "./resources/firestore-database.js";
import { MemorystoreRedisResourceType } from "./resources/memorystore-redis.js";
import { MemorystoreValkeyResourceType } from "./resources/memorystore-valkey.js";
import { AlloyDbClusterResourceType } from "./resources/alloydb-cluster.js";
import { AlloyDbInstanceResourceType } from "./resources/alloydb-instance.js";
import { GcsBucketResourceType } from "./resources/gcs-bucket.js";
import { PubSubTopicResourceType } from "./resources/pubsub-topic.js";
import { PubSubSubscriptionResourceType } from "./resources/pubsub-subscription.js";
import { CloudRunServiceResourceType } from "./resources/cloud-run-service.js";
import { CloudRunJobResourceType } from "./resources/cloud-run-job.js";
import { CloudFunctionResourceType } from "./resources/cloud-function.js";
import { VpcNetworkResourceType } from "./resources/vpc-network.js";
import { BigQueryDatasetResourceType } from "./resources/bigquery-dataset.js";
import { BigQueryTableResourceType } from "./resources/bigquery-table.js";
import { ArtifactRegistryRepoResourceType } from "./resources/artifact-registry-repo.js";
import { ServiceAccountResourceType } from "./resources/service-account.js";
import { CloudArmorPolicyResourceType } from "./resources/cloud-armor-policy.js";
import { SecretManagerSecretResourceType } from "./resources/secret-manager-secret.js";
import { DataflowJobResourceType } from "./resources/dataflow-job.js";
import { CloudDnsZoneResourceType } from "./resources/cloud-dns-zone.js";
import { CloudDnsRecordSetResourceType } from "./resources/cloud-dns-record-set.js";
import { FirewallRuleResourceType } from "./resources/firewall-rule.js";
import { SubnetResourceType } from "./resources/subnet.js";
import { StaticIpResourceType } from "./resources/static-ip.js";
import { CloudRouterResourceType } from "./resources/cloud-router.js";
import { CloudNatResourceType } from "./resources/cloud-nat.js";
import { CloudSchedulerJobResourceType } from "./resources/cloud-scheduler-job.js";
import { CloudTasksQueueResourceType } from "./resources/cloud-tasks-queue.js";
import { CloudBuildTriggerResourceType } from "./resources/cloud-build-trigger.js";
import { LogSinkResourceType } from "./resources/log-sink.js";
import { AlertPolicyResourceType } from "./resources/alert-policy.js";
import { KmsKeyRingResourceType } from "./resources/kms-key-ring.js";
import { KmsKeyResourceType } from "./resources/kms-key.js";
import { FilestoreInstanceResourceType } from "./resources/filestore-instance.js";
import { BackendServiceResourceType } from "./resources/backend-service.js";
import { ForwardingRuleResourceType } from "./resources/forwarding-rule.js";
import { MemorystoreMemcachedResourceType } from "./resources/memorystore-memcached.js";
import { VertexAiEndpointResourceType } from "./resources/vertex-ai-endpoint.js";
import { VertexGeminiModelResourceType } from "./resources/vertex-gemini-model.js";
import { ComposerEnvironmentResourceType } from "./resources/composer-environment.js";
import { WorkflowResourceType } from "./resources/workflow.js";
import { CloudDeployPipelineResourceType } from "./resources/cloud-deploy-pipeline.js";
import { AppEngineServiceResourceType } from "./resources/app-engine-service.js";
import { HealthCheckResourceType } from "./resources/health-check.js";
import { SslCertificateResourceType } from "./resources/ssl-certificate.js";
import { SslPolicyResourceType } from "./resources/ssl-policy.js";
import { CertificateManagerCertificateResourceType } from "./resources/certificate-manager-certificate.js";
import { CaPoolResourceType } from "./resources/ca-pool.js";
import { CertificateAuthorityResourceType } from "./resources/certificate-authority.js";
import { InstanceGroupResourceType } from "./resources/instance-group.js";
import { InstanceTemplateResourceType } from "./resources/instance-template.js";
import { GCP_TRANSFER_RATES } from "./transfer-rates.js";
import { GCP_JIT_ACCESS } from "./jit-access.js";

export const manifest = {
  id: "gcp",
  // `*.pkg.dev`: Artifact Registry's Docker hosts, where hosted services' images go.
  egressHosts: ["*.googleapis.com", "*.google.com", "*.pkg.dev"],
  displayName: "Google Cloud",
  logoSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <rect width="100" height="100" rx="12" fill="#4285F4"/>
    <g transform="translate(12,12) scale(3.167)" fill="white">
      <path d="M12.19 2.38a9.344 9.344 0 0 0-9.234 6.893c.053-.02-.055.013 0 0-3.875 2.551-3.922 8.11-.247 10.941l.006-.007-.007.03a6.717 6.717 0 0 0 4.077 1.356h5.173l.03.03h5.192c6.687.053 9.376-8.605 3.835-12.35a9.365 9.365 0 0 0-2.821-4.552l-.043.043.006-.05A9.344 9.344 0 0 0 12.19 2.38zm-.358 4.146c1.244-.04 2.518.368 3.486 1.15a5.186 5.186 0 0 1 1.862 4.078v.518c3.53-.07 3.53 5.262 0 5.193h-5.193l-.008.009v-.04H6.785a2.59 2.59 0 0 1-1.067-.23h.001a2.597 2.597 0 1 1 3.437-3.437l3.013-3.012A6.747 6.747 0 0 0 8.11 8.24c.018-.01.04-.026.054-.023a5.186 5.186 0 0 1 3.67-1.69z"/>
    </g>
  </svg>`,
  // The tokens this plugin issues, so a leak a secret scanner reports can be
  // matched to an account here. Identifiers from GitHub's supported secret
  // scanning patterns and GitLab's secret detection rules (verified 2026-10).
  tokenFormats: [
    {
      id: "service-account-key",
      label: "Google Cloud service account key",
      scannerTypes: ["google_cloud_service_account_credentials", "Google (GCP) Service-account"],
      credentialFields: ["serviceAccountJson"],
      manageUrl: "https://console.cloud.google.com/iam-admin/serviceaccounts",
    },
  ],
  credentialFields: defineCredentials([
    {
      key: "serviceAccountJson",
      label: "Service Account Key (JSON)",
      description:
        "Paste the full contents of a GCP service account key JSON file. The account needs the Viewer role or equivalent read permissions.",
      sensitive: true,
      multiline: true,
      placeholder: '{"type":"service_account","project_id":"my-project",...}',
    },
    {
      key: "project",
      label: "Project ID (optional)",
      description:
        "Override the project ID from the service account JSON. Leave blank to use the project in the key file.",
      sensitive: false,
      optional: true,
      placeholder: "my-gcp-project",
    },
    {
      key: "billingExportTable",
      label: "Billing export table",
      description:
        'BigQuery table of the Cloud Billing "standard usage cost" export, in project.dataset.table form. ' +
        "Used for actual-spend reporting; leave blank to skip cost collection. The service account needs " +
        "BigQuery Data Viewer on the export dataset and BigQuery Job User on the project.",
      sensitive: false,
      optional: true,
      placeholder: "my-project.billing_export.gcp_billing_export_v1_012345_ABCDEF_678901",
      helpLink: {
        label: "Set up Cloud Billing export to BigQuery",
        url: "https://cloud.google.com/billing/docs/how-to/export-data-bigquery",
      },
    },
  ]),
  rateLimit: { capacity: 100, refillPerSecond: 5 },
  // Static declaration: costs are advertised unconditionally; fetchCostData
  // throws a user-actionable error when billingExportTable isn't configured,
  // which the host surfaces and backs off on.
  costs: {
    focus: GCP_FOCUS,
    dimensions: ["service", "region", "resource", "tag"],
    maxHistoryDays: 365,
    restatementDays: 5,
    // Committed-use discount credits spread evenly over eligible usage; see
    // "Blended committed-use discounts" in cost-data.ts.
    blending: true,
  },
  // Committed-use discounts via compute.regionCommitments.aggregatedList.
  // Needs compute.commitments.list (in roles/compute.viewer).
  commitments: { kinds: ["committed_use"], discount: { max: 0.55, basis: "upper_bound" } },
  // Compute Engine quotas via compute.projects.get + compute.regions.list.
  // Needs compute.projects.get and compute.regions.list (both in
  // roles/compute.viewer, which the account already needs to list anything).
  //
  // Not `partial`: this is every quota Compute Engine reports, globally and
  // per region. It is not every quota *GCP* enforces (BigQuery, Cloud Run and
  // the rest have their own) but within Compute Engine the list is complete,
  // and claiming otherwise would be as misleading in the other direction.
  quotas: {
    label: "Quotas",
    increaseUrl: "https://console.cloud.google.com/iam-admin/quotas",
  },
  // Metric-based idle findings (idle GKE clusters, Cloud NAT gateways) read
  // from Cloud Monitoring once a day. Needs monitoring.timeSeries.list: the
  // `idle-findings` preflight capability. See `idle-findings.ts`.
  idleFindings: GCP_IDLE_FINDINGS,
  // Artifact Analysis vulnerability occurrences via
  // containeranalysis.projects.occurrences.list (kind="VULNERABILITY"). Needs
  // containeranalysis.occurrences.list (roles/containeranalysis.occurrences.viewer;
  // none of the per-service viewer roles carry it) and the Container Scanning
  // API enabled.
  vulnerabilities: {
    label: "Artifact Analysis",
    consoleUrl: "https://console.cloud.google.com/artifacts",
    requiresElevatedCredential: true,
  },
  // Scheduled BigQuery SQL importer for business metrics (unit-cost
  // denominators). Needs BigQuery Job User on the picked project and Data
  // Viewer on the data the query reads.
  businessMetricSource: gcpBusinessMetricSource,
  statusFeed,
  priceCatalog: gcpPriceCatalog,
  preflight: gcpPreflight,
  // Published transfer rates, for pricing a Kubernetes cluster's traffic on
  // this provider's network. A price list, not a capability: schedules nothing.
  transferRates: GCP_TRANSFER_RATES,
  // Just-in-time access: project IAM bindings with a time-bound IAM Condition.
  // Needs resourcemanager.projects.getIamPolicy/setIamPolicy on each target
  // project (Project IAM Admin), iam.roles.list for the picker and
  // resourcemanager.projects.list to offer more than the key's own project.
  jitAccess: GCP_JIT_ACCESS,
  // CI jobs on a fresh Compute Engine instance, a Cloud Run job or a Cloud
  // Build build per job, none of them holding a useful credential. Needs
  // the compute.instances.*, run.jobs.* or cloudbuild.builds.* permissions
  // `ciPreflight` names, and, for Cloud Run and Cloud Build, actAs on the
  // `infrawrench-ci-runner` service account. See `ci-executor.ts`.
  ciExecutor: GCP_CI_EXECUTOR,
  // An access token for a CI job's `connections:`, never the key. See
  // `ci-credential.ts`.
  ciCredential: GCP_CI_CREDENTIAL,
  // Hosted services on Cloud Run, reached by the router with a Google ID
  // token for a per-connection account that may only invoke them. Needs the
  // permissions `deployPreflight` names. See `deploy-cloud-run.ts`.
  deployTarget: GCP_DEPLOY_TARGET,
} satisfies PluginManifest;

export type Credentials = CredentialsOf<typeof manifest>;

const resourceTypes: ResourceTypeDefinition[] = [
  // Projects
  GcpProjectResourceType,
  // Compute
  GceInstanceResourceType,
  GceDiskResourceType,
  InstanceTemplateResourceType,
  InstanceGroupResourceType,
  // Kubernetes
  GkeClusterResourceType,
  // Databases
  CloudSqlInstanceResourceType,
  SpannerInstanceResourceType,
  SpannerDatabaseResourceType,
  SpannerBackupResourceType,
  BigtableInstanceResourceType,
  FirestoreDatabaseResourceType,
  MemorystoreRedisResourceType,
  MemorystoreMemcachedResourceType,
  MemorystoreValkeyResourceType,
  AlloyDbClusterResourceType,
  AlloyDbInstanceResourceType,
  // Storage & Messaging
  GcsBucketResourceType,
  FilestoreInstanceResourceType,
  PubSubTopicResourceType,
  PubSubSubscriptionResourceType,
  // Serverless
  CloudRunServiceResourceType,
  CloudRunJobResourceType,
  CloudFunctionResourceType,
  AppEngineServiceResourceType,
  // Networking & Security
  VpcNetworkResourceType,
  SubnetResourceType,
  FirewallRuleResourceType,
  StaticIpResourceType,
  CloudRouterResourceType,
  CloudNatResourceType,
  CloudArmorPolicyResourceType,
  // Load Balancing
  BackendServiceResourceType,
  ForwardingRuleResourceType,
  HealthCheckResourceType,
  SslCertificateResourceType,
  SslPolicyResourceType,
  // Certificates
  CertificateManagerCertificateResourceType,
  CaPoolResourceType,
  CertificateAuthorityResourceType,
  // DNS
  CloudDnsZoneResourceType,
  CloudDnsRecordSetResourceType,
  // Data & Analytics
  BigQueryDatasetResourceType,
  BigQueryTableResourceType,
  DataflowJobResourceType,
  // CI/CD
  CloudBuildTriggerResourceType,
  CloudDeployPipelineResourceType,
  // Scheduling & Orchestration
  CloudSchedulerJobResourceType,
  CloudTasksQueueResourceType,
  WorkflowResourceType,
  ComposerEnvironmentResourceType,
  // AI/ML
  VertexAiEndpointResourceType,
  VertexGeminiModelResourceType,
  // Developer Tools
  ArtifactRegistryRepoResourceType,
  // IAM
  ServiceAccountResourceType,
  // Secrets & Encryption
  SecretManagerSecretResourceType,
  KmsKeyRingResourceType,
  KmsKeyResourceType,
  // Observability
  LogSinkResourceType,
  AlertPolicyResourceType,
];

export const plugin = definePlugin({
  manifest,
  resourceTypes,
  createClient: (credentials, services) => new GcpClient(credentials, resourceTypes, services),
  testCredentials: {
    serviceAccountJson: JSON.stringify({
      type: "service_account",
      project_id: "test",
      private_key_id: "test-key-id",
      private_key: "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n",
      client_email: "test@test.iam.gserviceaccount.com",
      client_id: "1234567890",
      auth_uri: "https://accounts.google.com/o/oauth2/auth",
      token_uri: "https://oauth2.googleapis.com/token",
    }),
    project: "test-project",
  },
  parseStatusFeed,
  policyTemplate: buildGcpPolicyTemplate,
  terraformExport: gcpTerraformExport,
  remediationCommands: gcpRemediationCommands,
});
