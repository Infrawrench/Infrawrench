/**
 * Ejection planner and Terraform HCL export for moving a hosted repository
 * from Infrawrench's managed Cloudflare / Neon / AWS accounts to the user's
 * own connected Infrawrench accounts.
 *
 * The OCI container registry (`registry.ombud.io`) is NEVER ejected: keeping
 * container storage on Ombud's R2-backed registry avoids ECR/registry IAM
 * drift, egress fees, and multi-account push token complexity.
 */
import type { HostingLimits, HostingRuntime } from "@infrawrench/client-core";
import type { DeployDurableObjectBinding, DeployDurableObjectMigration } from "./config";

export interface EjectionTargetSelection {
  /** Target Infrawrench `accounts.id` for Cloudflare Workers, Hyperdrive, and SaaS domains, or null to keep managed. */
  readonly cloudflareAccountId: string | null;
  /** Target Infrawrench `accounts.id` for Neon Postgres, or null to keep managed. */
  readonly neonAccountId: string | null;
  /** Target Infrawrench `accounts.id` for AWS Lambda SnapStart, or null to keep managed. */
  readonly awsAccountId: string | null;
}

export interface EjectionAccountInfo {
  readonly id: string;
  readonly pluginId: "cloudflare" | "neon" | "aws";
  readonly displayName: string;
}

export interface EjectionPlanStep {
  readonly id: string;
  readonly provider: "cloudflare" | "neon" | "aws" | "registry";
  readonly action: "migrate" | "keep_managed" | "skip";
  readonly title: string;
  readonly detail: string;
  readonly targetAccountName?: string;
}

export interface EjectionPlan {
  readonly projectSlug: string;
  readonly runtime: HostingRuntime;
  readonly resultingStatus: "managed" | "partial" | "ejected";
  /** Container registry always stays on Ombud's managed R2 registry. */
  readonly containerRegistryPolicy: "retained_managed";
  readonly containerRegistryNote: string;
  readonly steps: ReadonlyArray<EjectionPlanStep>;
  readonly warnings: ReadonlyArray<string>;
  readonly terraformHcl: string;
}

export const CONTAINER_REGISTRY_RETAINED_NOTE =
  "The Ombud OCI container registry stays managed on Ombud's R2 backend ($0 egress) and is never ejected. Your ejected AWS Lambda SnapStart functions pull built images using a scoped read token.";

export function buildEjectionPlan(params: {
  readonly projectSlug: string;
  readonly runtime: HostingRuntime;
  readonly hasNeonDatabase: boolean;
  readonly hasHyperdrive: boolean;
  readonly durableObjects?: ReadonlyArray<DeployDurableObjectBinding>;
  readonly durableObjectMigrations?: ReadonlyArray<DeployDurableObjectMigration>;
  readonly customDomains: readonly string[];
  readonly limits: HostingLimits;
  readonly selection: EjectionTargetSelection;
  readonly accounts: ReadonlyArray<EjectionAccountInfo>;
}): EjectionPlan {
  const {
    projectSlug,
    runtime,
    hasNeonDatabase,
    hasHyperdrive,
    durableObjects = [],
    durableObjectMigrations = [],
    customDomains,
    limits,
    selection,
    accounts,
  } = params;

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const steps: EjectionPlanStep[] = [];
  const warnings: string[] = [];

  const cfAccount = selection.cloudflareAccountId
    ? accountById.get(selection.cloudflareAccountId)
    : undefined;
  const neonAccount = selection.neonAccountId
    ? accountById.get(selection.neonAccountId)
    : undefined;
  const awsAccount = selection.awsAccountId ? accountById.get(selection.awsAccountId) : undefined;

  if (selection.cloudflareAccountId && (!cfAccount || cfAccount.pluginId !== "cloudflare")) {
    throw new Error("Selected Cloudflare account was not found in this organization");
  }
  if (selection.neonAccountId && (!neonAccount || neonAccount.pluginId !== "neon")) {
    throw new Error("Selected Neon account was not found in this organization");
  }
  if (selection.awsAccountId && (!awsAccount || awsAccount.pluginId !== "aws")) {
    throw new Error("Selected AWS account was not found in this organization");
  }

  // 1. Cloudflare Workers + Durable Objects + Hyperdrive + Custom Domains
  const hasDurableObjects = durableObjects.length > 0;
  if (cfAccount) {
    steps.push({
      id: "eject-cloudflare",
      provider: "cloudflare",
      action: "migrate",
      title: `Move Cloudflare Workers${hasDurableObjects ? ", Durable Objects" : ""}${hasHyperdrive ? " & Hyperdrive" : ""} to ${cfAccount.displayName}`,
      detail: `Provisions Worker script "${projectSlug}"${
        hasDurableObjects
          ? `, ${durableObjects.length} Durable Object binding(s) (${durableObjects.map((b) => b.className).join(", ")})`
          : ""
      }${hasHyperdrive ? ", Hyperdrive pooler config" : ""}${
        customDomains.length > 0 ? `, and ${customDomains.length} custom hostname(s)` : ""
      } inside your connected Cloudflare account. Infrawrench Workers metering stops immediately after cutover.`,
      targetAccountName: cfAccount.displayName,
    });
    if (hasDurableObjects) {
      warnings.push(
        "Cloudflare Durable Object storage does not transfer between Cloudflare accounts automatically; Durable Object namespaces start fresh in your connected Cloudflare account after cutover.",
      );
    }
  } else {
    steps.push({
      id: "keep-cloudflare",
      provider: "cloudflare",
      action: "keep_managed",
      title: "Keep Cloudflare Workers on Infrawrench managed hosting",
      detail:
        "Edge compute and preview routing continue running on Infrawrench's managed Cloudflare account.",
    });
  }

  // 2. Neon Postgres
  if (hasNeonDatabase) {
    if (neonAccount) {
      steps.push({
        id: "eject-neon",
        provider: "neon",
        action: "migrate",
        title: `Migrate Neon Postgres to ${neonAccount.displayName}`,
        detail: `Creates a Neon project (${limits.neonMinCu}-${limits.neonMaxCu} CU, ${limits.neonRegion}) in your connected Neon account, streams a consistent logical backup from managed Neon, updates Hyperdrive/DATABASE_URL, and disables the in-settings SQL console (use Infrawrench's main SQL editor for your Neon account instead).`,
        targetAccountName: neonAccount.displayName,
      });
      warnings.push(
        "Ejecting Neon disables the built-in SQL console in Ombud repository settings; manage and query the ejected database from your Infrawrench Neon account.",
      );
    } else {
      steps.push({
        id: "keep-neon",
        provider: "neon",
        action: "keep_managed",
        title: "Keep Neon Postgres on Infrawrench managed hosting",
        detail:
          "Database branches, Hyperdrive pooling, and the built-in Settings SQL console remain active.",
      });
    }
  } else {
    steps.push({
      id: "skip-neon",
      provider: "neon",
      action: "skip",
      title: "No managed Neon database to eject",
      detail: "This project has no managed Neon database attached.",
    });
  }

  // 3. AWS Lambda SnapStart
  if (runtime === "hybrid") {
    if (awsAccount) {
      steps.push({
        id: "eject-aws",
        provider: "aws",
        action: "migrate",
        title: `Move AWS Lambda SnapStart to ${awsAccount.displayName}`,
        detail: `Provisions Lambda function "${projectSlug}" (${limits.awsMemoryMb} MB, ${limits.awsTimeoutSeconds}s timeout, SnapStart ${
          limits.awsSnapStartEnabled ? "enabled" : "disabled"
        }) in ${limits.awsRegion} with versioned aliases for skew protection.`,
        targetAccountName: awsAccount.displayName,
      });
    } else {
      steps.push({
        id: "keep-aws",
        provider: "aws",
        action: "keep_managed",
        title: "Keep AWS Lambda SnapStart on Infrawrench managed hosting",
        detail: "Native module fallback continues running on Infrawrench's managed AWS account.",
      });
    }
  } else {
    steps.push({
      id: "skip-aws",
      provider: "aws",
      action: "skip",
      title: "No AWS Lambda fallback configured",
      detail: `Runtime is "${runtime}", which runs entirely on Cloudflare Workers.`,
    });
  }

  // 4. Container registry (never ejected)
  steps.push({
    id: "keep-registry",
    provider: "registry",
    action: "keep_managed",
    title: "Container registry remains managed on Ombud",
    detail: CONTAINER_REGISTRY_RETAINED_NOTE,
  });

  // Determine overall eject status
  const ejectableCount = 1 + (hasNeonDatabase ? 1 : 0) + (runtime === "hybrid" ? 1 : 0);
  const ejectedCount =
    (cfAccount ? 1 : 0) +
    (hasNeonDatabase && neonAccount ? 1 : 0) +
    (runtime === "hybrid" && awsAccount ? 1 : 0);

  const resultingStatus: EjectionPlan["resultingStatus"] =
    ejectedCount === 0 ? "managed" : ejectedCount === ejectableCount ? "ejected" : "partial";

  const terraformHcl = exportEjectedTerraform({
    projectSlug,
    runtime,
    hasNeonDatabase,
    hasHyperdrive,
    durableObjects,
    durableObjectMigrations,
    customDomains,
    limits,
    includeCloudflare: Boolean(cfAccount),
    includeNeon: Boolean(hasNeonDatabase && neonAccount),
    includeAws: Boolean(runtime === "hybrid" && awsAccount),
  });

  return {
    projectSlug,
    runtime,
    resultingStatus,
    containerRegistryPolicy: "retained_managed",
    containerRegistryNote: CONTAINER_REGISTRY_RETAINED_NOTE,
    steps,
    warnings,
    terraformHcl,
  };
}

/** Generate clean Terraform HCL representing the ejected user-account resources. */
export function exportEjectedTerraform(params: {
  readonly projectSlug: string;
  readonly runtime: HostingRuntime;
  readonly hasNeonDatabase: boolean;
  readonly hasHyperdrive: boolean;
  readonly durableObjects?: ReadonlyArray<DeployDurableObjectBinding>;
  readonly durableObjectMigrations?: ReadonlyArray<DeployDurableObjectMigration>;
  readonly customDomains: readonly string[];
  readonly limits: HostingLimits;
  readonly includeCloudflare: boolean;
  readonly includeNeon: boolean;
  readonly includeAws: boolean;
}): string {
  const {
    projectSlug,
    hasNeonDatabase,
    hasHyperdrive,
    durableObjects = [],
    durableObjectMigrations = [],
    customDomains,
    limits,
    includeCloudflare,
    includeNeon,
    includeAws,
  } = params;
  const safeId = projectSlug.replace(/[^a-z0-9_]/g, "_");
  const blocks: string[] = [
    `# Generated by Ombud Hosting Ejection for "${projectSlug}"`,
    `# Note: Container registry images remain hosted on Ombud's R2-backed OCI registry.`,
    "",
  ];

  if (includeNeon && hasNeonDatabase) {
    blocks.push(
      `resource "neon_project" "${safeId}" {`,
      `  name       = "${projectSlug}"`,
      `  region_id  = "${limits.neonRegion}"`,
      `  pg_version = 17`,
      `  default_endpoint_settings {`,
      `    autoscaling_limit_min_cu = ${limits.neonMinCu}`,
      `    autoscaling_limit_max_cu = ${limits.neonMaxCu}`,
      `    suspend_timeout_seconds  = ${limits.neonSuspendTimeoutSeconds}`,
      `  }`,
      `}`,
      "",
    );
  }

  if (includeCloudflare) {
    if (hasHyperdrive) {
      blocks.push(
        `resource "cloudflare_hyperdrive_config" "${safeId}" {`,
        `  account_id = var.cloudflare_account_id`,
        `  name       = "${projectSlug}-hyperdrive"`,
        `  origin = {`,
        `    scheme   = "postgres"`,
        `    host     = var.database_host`,
        `    port     = 5432`,
        `    database = var.database_name`,
        `    user     = var.database_user`,
        `    password = var.database_password`,
        `  }`,
        `  caching = {`,
        `    disabled = false`,
        `  }`,
        `}`,
        "",
      );
    }
    const workerLines = [
      `resource "cloudflare_workers_script" "${safeId}" {`,
      `  account_id          = var.cloudflare_account_id`,
      `  script_name         = "${projectSlug}"`,
      `  compatibility_date  = "2026-11-20"`,
      `  compatibility_flags = ["nodejs_compat"]`,
    ];
    if (durableObjects.length > 0) {
      workerLines.push(`  bindings = [`);
      for (const b of durableObjects) {
        workerLines.push(
          `    {`,
          `      type       = "durable_object_namespace"`,
          `      name       = ${JSON.stringify(b.binding)}`,
          `      class_name = ${JSON.stringify(b.className)}`,
          ...(b.scriptName ? [`      script_name = ${JSON.stringify(b.scriptName)}`] : []),
          `    },`,
        );
      }
      workerLines.push(`  ]`);
      const localClasses = durableObjects.filter((b) => !b.scriptName);
      if (durableObjectMigrations.length > 0) {
        const last = durableObjectMigrations[durableObjectMigrations.length - 1]!;
        workerLines.push(`  migrations = {`);
        workerLines.push(`    new_tag = ${JSON.stringify(last.tag)}`);
        if (durableObjectMigrations.length === 1) {
          if (last.newSqliteClasses?.length) {
            workerLines.push(`    new_sqlite_classes = ${JSON.stringify(last.newSqliteClasses)}`);
          }
          if (last.newClasses?.length) {
            workerLines.push(`    new_classes = ${JSON.stringify(last.newClasses)}`);
          }
        } else {
          workerLines.push(`    steps = [`);
          for (const step of durableObjectMigrations) {
            workerLines.push(`      {`);
            if (step.newSqliteClasses?.length) {
              workerLines.push(
                `        new_sqlite_classes = ${JSON.stringify(step.newSqliteClasses)}`,
              );
            }
            if (step.newClasses?.length) {
              workerLines.push(`        new_classes = ${JSON.stringify(step.newClasses)}`);
            }
            if (step.deletedClasses?.length) {
              workerLines.push(`        deleted_classes = ${JSON.stringify(step.deletedClasses)}`);
            }
            workerLines.push(`      },`);
          }
          workerLines.push(`    ]`);
        }
        workerLines.push(`  }`);
      } else if (localClasses.length > 0) {
        const sqliteClasses = localClasses
          .filter((b) => b.storage !== "kv")
          .map((b) => b.className);
        const kvClasses = localClasses.filter((b) => b.storage === "kv").map((b) => b.className);
        workerLines.push(`  migrations = {`);
        workerLines.push(`    new_tag = "v1"`);
        if (sqliteClasses.length > 0) {
          workerLines.push(`    new_sqlite_classes = ${JSON.stringify(sqliteClasses)}`);
        }
        if (kvClasses.length > 0) {
          workerLines.push(`    new_classes = ${JSON.stringify(kvClasses)}`);
        }
        workerLines.push(`  }`);
      }
    }
    workerLines.push(`}`, "");
    blocks.push(...workerLines);
    for (let i = 0; i < customDomains.length; i++) {
      blocks.push(
        `resource "cloudflare_custom_hostname" "${safeId}_domain_${i}" {`,
        `  zone_id  = var.cloudflare_zone_id`,
        `  hostname = "${customDomains[i]}"`,
        `  ssl = {`,
        `    method = "http"`,
        `    type   = "dv"`,
        `  }`,
        `}`,
        "",
      );
    }
  }

  if (includeAws) {
    blocks.push(
      `resource "aws_lambda_function" "${safeId}_native" {`,
      `  function_name                  = "${projectSlug}-native"`,
      `  role                           = var.aws_lambda_role_arn`,
      `  package_type                   = "Image"`,
      `  image_uri                      = var.lambda_image_uri`,
      `  memory_size                    = ${limits.awsMemoryMb}`,
      `  timeout                        = ${limits.awsTimeoutSeconds}`,
      `  reserved_concurrent_executions = ${limits.awsMaxConcurrency}`,
      `  publish                        = true`,
      ...(limits.awsSnapStartEnabled
        ? [`  snap_start {`, `    apply_on = "PublishedVersions"`, `  }`]
        : []),
      `}`,
      "",
    );
  }

  return blocks.join("\n");
}
