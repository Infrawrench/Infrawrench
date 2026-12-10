/**
 * Resolves Cloudflare, Neon, and AWS credentials for a hosted repository.
 *
 * - Managed mode (`*_account_id` is null): reads Infrawrench's managed hosting
 *   credentials from environment variables.
 * - Ejected mode (`*_account_id` is set): decrypts the organization's connected
 *   Infrawrench `accounts` row directly using AES-256-GCM AAD decryption
 *   (no plugin loader import, so it runs safely inside Cloudflare Workers too).
 */
import { and, eq, isNull } from "drizzle-orm";

import { db } from "../db/client.js";
import { accounts } from "../db/core-schema.js";
import { buildAad, decrypt } from "../encryption.js";
import type { AwsHostingAuth, CloudflareHostingAuth, NeonHostingAuth } from "./provider-clients.js";

export interface HostingPlatformEnv {
  readonly HOSTING_CF_API_TOKEN?: string | undefined;
  readonly HOSTING_CF_ACCOUNT_ID?: string | undefined;
  readonly HOSTING_CF_SAAS_ZONE_ID?: string | undefined;
  readonly HOSTING_CF_DISPATCH_NAMESPACE?: string | undefined;
  readonly HOSTING_NEON_API_KEY?: string | undefined;
  readonly HOSTING_AWS_ACCESS_KEY_ID?: string | undefined;
  readonly HOSTING_AWS_SECRET_ACCESS_KEY?: string | undefined;
  readonly HOSTING_AWS_REGION?: string | undefined;
  readonly HOSTING_AWS_LAMBDA_ROLE_ARN?: string | undefined;
  readonly HOSTING_AWS_ECR_REGISTRY?: string | undefined;
  readonly HOSTING_PREVIEW_SIGNING_KEY?: string | undefined;
  readonly HOSTING_PREVIEW_DOMAIN?: string | undefined;
  readonly HOSTING_REGISTRY_HOST?: string | undefined;
}

function readEnv(env?: HostingPlatformEnv): HostingPlatformEnv {
  return {
    HOSTING_CF_API_TOKEN: env?.HOSTING_CF_API_TOKEN ?? process.env["HOSTING_CF_API_TOKEN"],
    HOSTING_CF_ACCOUNT_ID: env?.HOSTING_CF_ACCOUNT_ID ?? process.env["HOSTING_CF_ACCOUNT_ID"],
    HOSTING_CF_SAAS_ZONE_ID: env?.HOSTING_CF_SAAS_ZONE_ID ?? process.env["HOSTING_CF_SAAS_ZONE_ID"],
    HOSTING_CF_DISPATCH_NAMESPACE:
      env?.HOSTING_CF_DISPATCH_NAMESPACE ?? process.env["HOSTING_CF_DISPATCH_NAMESPACE"],
    HOSTING_NEON_API_KEY: env?.HOSTING_NEON_API_KEY ?? process.env["HOSTING_NEON_API_KEY"],
    HOSTING_AWS_ACCESS_KEY_ID:
      env?.HOSTING_AWS_ACCESS_KEY_ID ?? process.env["HOSTING_AWS_ACCESS_KEY_ID"],
    HOSTING_AWS_SECRET_ACCESS_KEY:
      env?.HOSTING_AWS_SECRET_ACCESS_KEY ?? process.env["HOSTING_AWS_SECRET_ACCESS_KEY"],
    HOSTING_AWS_REGION: env?.HOSTING_AWS_REGION ?? process.env["HOSTING_AWS_REGION"],
    HOSTING_AWS_LAMBDA_ROLE_ARN:
      env?.HOSTING_AWS_LAMBDA_ROLE_ARN ?? process.env["HOSTING_AWS_LAMBDA_ROLE_ARN"],
    HOSTING_AWS_ECR_REGISTRY:
      env?.HOSTING_AWS_ECR_REGISTRY ?? process.env["HOSTING_AWS_ECR_REGISTRY"],
    HOSTING_PREVIEW_SIGNING_KEY:
      env?.HOSTING_PREVIEW_SIGNING_KEY ?? process.env["HOSTING_PREVIEW_SIGNING_KEY"],
    HOSTING_PREVIEW_DOMAIN: env?.HOSTING_PREVIEW_DOMAIN ?? process.env["HOSTING_PREVIEW_DOMAIN"],
    HOSTING_REGISTRY_HOST: env?.HOSTING_REGISTRY_HOST ?? process.env["HOSTING_REGISTRY_HOST"],
  };
}

async function readConnectedAccountCreds(
  organizationId: string,
  accountId: string,
  expectedPlugin: "cloudflare" | "neon" | "aws",
): Promise<Record<string, string>> {
  const [account] = await db
    .select({
      id: accounts.id,
      pluginId: accounts.pluginId,
      encryptedCredentials: accounts.encryptedCredentials,
      credentialsIv: accounts.credentialsIv,
    })
    .from(accounts)
    .where(
      and(
        eq(accounts.id, accountId),
        eq(accounts.organizationId, organizationId),
        eq(accounts.pluginId, expectedPlugin),
        isNull(accounts.deletedAt),
      ),
    )
    .limit(1);

  if (!account) {
    throw new Error(`Connected ${expectedPlugin} account ${accountId} is no longer available`);
  }
  const plaintext = await decrypt(
    account.encryptedCredentials,
    account.credentialsIv,
    buildAad("account", account.id, "credentials"),
  );
  return JSON.parse(plaintext) as Record<string, string>;
}

/** Resolve Cloudflare credentials (managed or ejected Infrawrench account). */
export async function resolveCloudflareHostingAuth(params: {
  readonly organizationId: string | null;
  readonly cloudflareAccountId: string | null;
  readonly env?: HostingPlatformEnv;
}): Promise<{
  readonly auth: CloudflareHostingAuth;
  readonly managed: boolean;
  readonly dispatchNamespace: string | null;
} | null> {
  const cfg = readEnv(params.env);
  if (params.cloudflareAccountId && params.organizationId) {
    const creds = await readConnectedAccountCreds(
      params.organizationId,
      params.cloudflareAccountId,
      "cloudflare",
    );
    const apiToken = creds["apiToken"];
    if (!apiToken) throw new Error("Connected Cloudflare account is missing apiToken");
    return {
      auth: { apiToken, saasZoneId: cfg.HOSTING_CF_SAAS_ZONE_ID },
      managed: false,
      dispatchNamespace: null,
    };
  }
  if (!cfg.HOSTING_CF_API_TOKEN) return null;
  return {
    auth: {
      apiToken: cfg.HOSTING_CF_API_TOKEN,
      accountId: cfg.HOSTING_CF_ACCOUNT_ID,
      saasZoneId: cfg.HOSTING_CF_SAAS_ZONE_ID,
    },
    managed: true,
    dispatchNamespace: cfg.HOSTING_CF_DISPATCH_NAMESPACE ?? "ombud-hosting",
  };
}

/** Resolve Neon credentials (managed or ejected Infrawrench account). */
export async function resolveNeonHostingAuth(params: {
  readonly organizationId: string | null;
  readonly neonAccountId: string | null;
  readonly env?: HostingPlatformEnv;
}): Promise<{ readonly auth: NeonHostingAuth; readonly managed: boolean } | null> {
  const cfg = readEnv(params.env);
  if (params.neonAccountId && params.organizationId) {
    const creds = await readConnectedAccountCreds(
      params.organizationId,
      params.neonAccountId,
      "neon",
    );
    const apiKey = creds["apiKey"];
    if (!apiKey) throw new Error("Connected Neon account is missing apiKey");
    return { auth: { apiKey }, managed: false };
  }
  if (!cfg.HOSTING_NEON_API_KEY) return null;
  return { auth: { apiKey: cfg.HOSTING_NEON_API_KEY }, managed: true };
}

/** Resolve AWS Lambda SnapStart credentials (managed or ejected Infrawrench account). */
export async function resolveAwsHostingAuth(params: {
  readonly organizationId: string | null;
  readonly awsAccountId: string | null;
  readonly preferredRegion?: string | undefined;
  readonly env?: HostingPlatformEnv | undefined;
}): Promise<{
  readonly auth: AwsHostingAuth;
  readonly managed: boolean;
  readonly ecrRegistry?: string | undefined;
} | null> {
  const cfg = readEnv(params.env);
  if (params.awsAccountId && params.organizationId) {
    const creds = await readConnectedAccountCreds(
      params.organizationId,
      params.awsAccountId,
      "aws",
    );
    const accessKeyId = creds["accessKeyId"];
    const secretAccessKey = creds["secretAccessKey"];
    if (!accessKeyId || !secretAccessKey) {
      throw new Error("Connected AWS account is missing accessKeyId or secretAccessKey");
    }
    return {
      auth: {
        accessKeyId,
        secretAccessKey,
        region: params.preferredRegion ?? creds["region"] ?? "us-east-2",
        roleArn: cfg.HOSTING_AWS_LAMBDA_ROLE_ARN,
      },
      managed: false,
      ecrRegistry: cfg.HOSTING_AWS_ECR_REGISTRY,
    };
  }
  if (!cfg.HOSTING_AWS_ACCESS_KEY_ID || !cfg.HOSTING_AWS_SECRET_ACCESS_KEY) return null;
  return {
    auth: {
      accessKeyId: cfg.HOSTING_AWS_ACCESS_KEY_ID,
      secretAccessKey: cfg.HOSTING_AWS_SECRET_ACCESS_KEY,
      region: params.preferredRegion ?? cfg.HOSTING_AWS_REGION ?? "us-east-2",
      roleArn: cfg.HOSTING_AWS_LAMBDA_ROLE_ARN,
    },
    managed: true,
    ecrRegistry: cfg.HOSTING_AWS_ECR_REGISTRY,
  };
}

/** List an organization's connected Cloudflare, Neon, and AWS accounts eligible for hosting ejection. */
export async function listEjectableOrgAccounts(organizationId: string): Promise<
  Array<{
    readonly id: string;
    readonly pluginId: "cloudflare" | "neon" | "aws";
    readonly displayName: string;
  }>
> {
  const rows = await db
    .select({
      id: accounts.id,
      pluginId: accounts.pluginId,
      displayName: accounts.displayName,
    })
    .from(accounts)
    .where(and(eq(accounts.organizationId, organizationId), isNull(accounts.deletedAt)));

  return rows.filter(
    (r): r is { id: string; pluginId: "cloudflare" | "neon" | "aws"; displayName: string } =>
      r.pluginId === "cloudflare" || r.pluginId === "neon" || r.pluginId === "aws",
  );
}
