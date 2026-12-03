import type {
  TerraformExportCapability,
  TerraformExportResult,
  TerraformValue,
} from "@infrawrench/plugin-base";
import { fieldBool, fieldNumber, fieldString, tf } from "@infrawrench/plugin-base";

/**
 * Terraform mapping for Google Cloud: provider `hashicorp/google`.
 *
 * The listers do not retain GCE boot disks/images or Cloud Run revision
 * containers, so those resource types cannot produce valid Terraform. Firewall
 * allow/deny protocol blocks are likewise not retained in a structured form.
 * Cloud Run jobs are the exception among Cloud Run types: the lister keeps
 * the job's image and task settings, which is everything the block requires.
 */
export const gcpTerraformExport: TerraformExportCapability = {
  provider: { name: "google", source: "hashicorp/google", version: "~> 7.0" },
  providerConfig: {
    credentials: tf.ref("var.gcp_credentials"),
    project: tf.ref("var.gcp_project"),
  },
  variables: [
    {
      name: "gcp_credentials",
      description: "Google service account JSON credentials",
      sensitive: true,
    },
    { name: "gcp_project", description: "Google Cloud project ID" },
  ],
  supportedResourceTypeIds: [
    "gcs-bucket",
    "vpc-network",
    "subnet",
    "gke-cluster",
    "pubsub-topic",
    "cloud-dns-zone",
    "bigquery-dataset",
    "artifact-registry-repo",
    "gcp-service-account",
    "cloud-run-job",
    "memorystore-valkey",
    "ssl-policy",
  ],
  mapResource(resource): TerraformExportResult | null {
    switch (resource.resourceTypeId) {
      case "gcs-bucket": {
        const name = fieldString(resource, "name") || resource.displayName;
        const location = fieldString(resource, "location");
        if (!name || !location) return null;
        const attributes: Record<string, TerraformValue> = {
          name: tf.str(name),
          location: tf.str(location),
        };
        const storageClass = fieldString(resource, "storageClass");
        if (storageClass) attributes["storage_class"] = tf.str(storageClass);
        const publicAccessPrevention = fieldString(resource, "publicAccessPrevention");
        if (publicAccessPrevention)
          attributes["public_access_prevention"] = tf.str(publicAccessPrevention);
        return {
          resource: {
            type: "google_storage_bucket",
            name,
            attributes,
            importId: resource.externalId || name,
          },
        };
      }
      case "vpc-network": {
        const name = fieldString(resource, "name") || resource.displayName;
        if (!name) return null;
        const attributes: Record<string, TerraformValue> = { name: tf.str(name) };
        const description = fieldString(resource, "description");
        if (description) attributes["description"] = tf.str(description);
        if (fieldBool(resource, "autoCreateSubnetworks"))
          attributes["auto_create_subnetworks"] = tf.bool(true);
        const mtu = fieldNumber(resource, "mtu");
        if (mtu !== undefined) attributes["mtu"] = tf.num(mtu);
        return {
          resource: {
            type: "google_compute_network",
            name,
            attributes,
            importId: resource.externalId,
          },
        };
      }
      case "subnet": {
        const name = fieldString(resource, "name") || resource.displayName;
        const region = fieldString(resource, "region");
        const network = fieldString(resource, "network");
        const ipCidrRange = fieldString(resource, "ipCidrRange");
        if (!name || !region || !network || !ipCidrRange) return null;
        const attributes: Record<string, TerraformValue> = {
          name: tf.str(name),
          region: tf.str(region),
          network: tf.str(network),
          ip_cidr_range: tf.str(ipCidrRange),
        };
        if (fieldBool(resource, "privateIpGoogleAccess"))
          attributes["private_ip_google_access"] = tf.bool(true);
        const purpose = fieldString(resource, "purpose");
        if (purpose) attributes["purpose"] = tf.str(purpose);
        const stackType = fieldString(resource, "stackType");
        if (stackType) attributes["stack_type"] = tf.str(stackType);
        return {
          resource: {
            type: "google_compute_subnetwork",
            name,
            attributes,
            importId: resource.externalId,
          },
        };
      }
      case "gke-cluster": {
        const name = fieldString(resource, "name") || resource.displayName;
        if (!name) return null;
        const attributes: Record<string, TerraformValue> = { name: tf.str(name) };
        const location = fieldString(resource, "location");
        if (location) attributes["location"] = tf.str(location);
        const version = fieldString(resource, "version");
        if (version) attributes["min_master_version"] = tf.str(version);
        const network = fieldString(resource, "networkName");
        if (network) attributes["network"] = tf.str(network);
        const subnetwork = fieldString(resource, "subnetwork");
        if (subnetwork) attributes["subnetwork"] = tf.str(subnetwork);
        return {
          resource: {
            type: "google_container_cluster",
            name,
            attributes,
            importId: resource.externalId,
            comments: [
              "Node pool details are incomplete; import first and review the generated plan.",
            ],
          },
        };
      }
      case "pubsub-topic": {
        const name = fieldString(resource, "name") || resource.displayName;
        if (!name) return null;
        const attributes: Record<string, TerraformValue> = { name: tf.str(name) };
        const kmsKeyName = fieldString(resource, "kmsKeyName");
        if (kmsKeyName) attributes["kms_key_name"] = tf.str(kmsKeyName);
        const messageRetentionDuration = fieldString(resource, "messageRetentionDuration");
        if (messageRetentionDuration)
          attributes["message_retention_duration"] = tf.str(messageRetentionDuration);
        return {
          resource: {
            type: "google_pubsub_topic",
            name,
            attributes,
            importId: resource.externalId,
          },
        };
      }
      case "cloud-dns-zone": {
        const name = fieldString(resource, "name") || resource.displayName;
        const dnsName = fieldString(resource, "dnsName");
        if (!name || !dnsName) return null;
        const attributes: Record<string, TerraformValue> = {
          name: tf.str(name),
          dns_name: tf.str(dnsName),
        };
        const description = fieldString(resource, "description");
        if (description) attributes["description"] = tf.str(description);
        const visibility = fieldString(resource, "visibility");
        if (visibility) attributes["visibility"] = tf.str(visibility);
        return {
          resource: {
            type: "google_dns_managed_zone",
            name,
            attributes,
            importId: resource.externalId,
          },
        };
      }
      case "bigquery-dataset": {
        const datasetId = fieldString(resource, "name") || resource.displayName;
        if (!datasetId) return null;
        const attributes: Record<string, TerraformValue> = { dataset_id: tf.str(datasetId) };
        const friendlyName = fieldString(resource, "friendlyName");
        if (friendlyName) attributes["friendly_name"] = tf.str(friendlyName);
        const location = fieldString(resource, "location");
        if (location) attributes["location"] = tf.str(location);
        const description = fieldString(resource, "description");
        if (description) attributes["description"] = tf.str(description);
        const defaultTableExpirationMs = fieldNumber(resource, "defaultTableExpirationMs");
        if (defaultTableExpirationMs !== undefined)
          attributes["default_table_expiration_ms"] = tf.num(defaultTableExpirationMs);
        return {
          resource: {
            type: "google_bigquery_dataset",
            name: datasetId,
            attributes,
            importId: resource.externalId,
          },
        };
      }
      case "artifact-registry-repo": {
        const repositoryId = fieldString(resource, "name") || resource.displayName;
        const location = fieldString(resource, "location");
        const format = fieldString(resource, "format");
        if (!repositoryId || !location || !format) return null;
        const attributes: Record<string, TerraformValue> = {
          repository_id: tf.str(repositoryId),
          location: tf.str(location),
          format: tf.str(format),
        };
        const description = fieldString(resource, "description");
        if (description) attributes["description"] = tf.str(description);
        return {
          resource: {
            type: "google_artifact_registry_repository",
            name: repositoryId,
            attributes,
            importId: resource.externalId,
          },
        };
      }
      case "gcp-service-account": {
        const accountId = fieldString(resource, "name") || resource.displayName;
        if (!accountId) return null;
        const attributes: Record<string, TerraformValue> = { account_id: tf.str(accountId) };
        const displayName = fieldString(resource, "displayName");
        if (displayName) attributes["display_name"] = tf.str(displayName);
        const description = fieldString(resource, "description");
        if (description) attributes["description"] = tf.str(description);
        return {
          resource: {
            type: "google_service_account",
            name: accountId,
            attributes,
            importId: resource.externalId || fieldString(resource, "email"),
          },
        };
      }
      case "cloud-run-job": {
        const name = fieldString(resource, "name") || resource.displayName;
        const location = fieldString(resource, "region");
        const image = fieldString(resource, "image");
        if (!name || !location || !image) return null;
        const task: Record<string, TerraformValue> = {
          containers: tf.block({ image: tf.str(image) }),
        };
        const maxRetries = fieldNumber(resource, "maxRetries");
        if (maxRetries !== undefined) task["max_retries"] = tf.num(maxRetries);
        const timeoutSeconds = fieldNumber(resource, "timeoutSeconds");
        if (timeoutSeconds) task["timeout"] = tf.str(`${timeoutSeconds}s`);
        const serviceAccount = fieldString(resource, "serviceAccount");
        if (serviceAccount) task["service_account"] = tf.str(serviceAccount);
        const execution: Record<string, TerraformValue> = { template: tf.block(task) };
        const taskCount = fieldNumber(resource, "taskCount");
        if (taskCount !== undefined) execution["task_count"] = tf.num(taskCount);
        const parallelism = fieldNumber(resource, "parallelism");
        if (parallelism) execution["parallelism"] = tf.num(parallelism);
        return {
          resource: {
            type: "google_cloud_run_v2_job",
            name,
            attributes: {
              name: tf.str(name),
              location: tf.str(location),
              template: tf.block(execution),
            },
            importId: resource.externalId,
            comments: [
              "Only the first container's image is exported; env, secrets and resource limits are not.",
            ],
          },
        };
      }
      case "memorystore-valkey": {
        const instanceId = fieldString(resource, "name") || resource.displayName;
        const location = fieldString(resource, "region");
        const shardCount = fieldNumber(resource, "shardCount");
        if (!instanceId || !location || !shardCount) return null;
        const attributes: Record<string, TerraformValue> = {
          instance_id: tf.str(instanceId),
          location: tf.str(location),
          shard_count: tf.num(shardCount),
        };
        const replicaCount = fieldNumber(resource, "replicaCount");
        if (replicaCount !== undefined) attributes["replica_count"] = tf.num(replicaCount);
        for (const [field, attr] of [
          ["mode", "mode"],
          ["nodeType", "node_type"],
          ["engineVersion", "engine_version"],
          ["authorizationMode", "authorization_mode"],
          ["transitEncryptionMode", "transit_encryption_mode"],
        ] as const) {
          const value = fieldString(resource, field);
          if (value) attributes[attr] = tf.str(value);
        }
        attributes["deletion_protection_enabled"] = tf.bool(
          fieldBool(resource, "deletionProtectionEnabled"),
        );
        const network = fieldString(resource, "network");
        if (network) {
          attributes["desired_auto_created_endpoints"] = tf.block({
            // A raw expression so the project interpolates from the variable.
            network: tf.ref(`"projects/\${var.gcp_project}/global/networks/${network}"`),
            project_id: tf.ref("var.gcp_project"),
          });
        }
        return {
          resource: {
            type: "google_memorystore_instance",
            name: instanceId,
            attributes,
            importId: resource.externalId,
          },
        };
      }
      case "ssl-policy": {
        const name = fieldString(resource, "name") || resource.displayName;
        if (!name) return null;
        // Anything that is not a region name is the global resource, which is
        // also what an attribute-map probe (whose scope is a token) reads as.
        const scope = fieldString(resource, "scope");
        const region = /^[a-z]+(-[a-z]+)+\d+$/.test(scope) ? scope : "";
        const attributes: Record<string, TerraformValue> = { name: tf.str(name) };
        if (region) attributes["region"] = tf.str(region);
        for (const [field, attr] of [
          ["description", "description"],
          ["profile", "profile"],
          ["minTlsVersion", "min_tls_version"],
        ] as const) {
          const value = fieldString(resource, field);
          if (value) attributes[attr] = tf.str(value);
        }
        // DEFAULT is what leaving the attribute out means.
        const postQuantum = fieldString(resource, "postQuantumKeyExchange");
        if (postQuantum && postQuantum !== "DEFAULT") {
          attributes["post_quantum_key_exchange"] = tf.str(postQuantum);
        }
        const customFeatures = fieldString(resource, "customFeatures")
          .split(",")
          .map((feature) => feature.trim())
          .filter(Boolean);
        if (fieldString(resource, "profile") === "CUSTOM" && customFeatures.length > 0) {
          attributes["custom_features"] = tf.list(customFeatures.map((feature) => tf.str(feature)));
        }
        return {
          resource: {
            type: region ? "google_compute_region_ssl_policy" : "google_compute_ssl_policy",
            name,
            attributes,
            importId: region ? `${region}/${name}` : name,
          },
        };
      }
      default:
        return null;
    }
  },
};
