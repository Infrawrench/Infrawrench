#!/usr/bin/env node
// Provisions the Cloudflare resources required for Ombud one-click hosting
// and the managed OCI container registry:
//   1. R2 bucket `infrawrench-git-registry` (for `registry.ombud.io`)
//   2. Workers for Platforms dispatch namespace `ombud-hosting`
//   3. Cloudflare for SaaS fallback origin (`fallback.ombudpreviews.com`) on `ombudpreviews.com`
//
// Usage:
//   node infra/hosting/setup.mjs --dry-run
//   node infra/hosting/setup.mjs [--zone ombudpreviews.com] [--namespace ombud-hosting]
//
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.

const API = (process.env.CLOUDFLARE_API_BASE_URL ?? "https://api.cloudflare.com/client/v4").replace(
  /\/$/,
  "",
);

const options = {
  dryRun: false,
  zone: "ombudpreviews.com",
  namespace: "ombud-hosting",
  bucket: "infrawrench-git-registry",
  fallbackOrigin: "fallback.ombudpreviews.com",
};

for (let args = process.argv.slice(2); args.length > 0;) {
  const arg = args.shift();
  if (arg === "--dry-run") options.dryRun = true;
  else if (arg === "--zone") options.zone = args.shift() ?? options.zone;
  else if (arg === "--namespace") options.namespace = args.shift() ?? options.namespace;
  else if (arg === "--bucket") options.bucket = args.shift() ?? options.bucket;
  else if (arg === "--fallback-origin")
    options.fallbackOrigin = args.shift() ?? options.fallbackOrigin;
  else {
    console.error(`Unknown argument: ${arg}`);
    process.exit(2);
  }
}

const token = process.env.CLOUDFLARE_API_TOKEN;
const accountId =
  process.env.CLOUDFLARE_ACCOUNT_ID ?? (options.dryRun ? "$CLOUDFLARE_ACCOUNT_ID" : "");

if (!options.dryRun && (!token || !accountId)) {
  console.error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (or pass --dry-run).");
  process.exit(2);
}

async function cf(method, path, body) {
  if (options.dryRun) {
    console.log(`[dry-run] ${method} ${API}${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
    return null;
  }
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success === false) {
    const msg = data?.errors?.map((e) => e.message).join("; ") ?? `HTTP ${res.status}`;
    throw new Error(`${method} ${path} failed: ${msg}`);
  }
  return data?.result;
}

async function main() {
  console.log("1. Ensuring R2 bucket for managed OCI container registry...");
  try {
    await cf("POST", `/accounts/${accountId}/r2/buckets`, {
      name: options.bucket,
      locationHint: "enam",
    });
    console.log(`   Created R2 bucket ${options.bucket}`);
  } catch (err) {
    if (String(err).includes("already exists") || String(err).includes("10004")) {
      console.log(`   R2 bucket ${options.bucket} already exists`);
    } else {
      throw err;
    }
  }

  console.log("2. Ensuring Workers for Platforms dispatch namespace...");
  try {
    await cf("POST", `/accounts/${accountId}/workers/dispatch/namespaces`, {
      name: options.namespace,
    });
    console.log(`   Created dispatch namespace ${options.namespace}`);
  } catch (err) {
    if (String(err).includes("already exists") || String(err).includes("10000")) {
      console.log(`   Dispatch namespace ${options.namespace} already exists`);
    } else {
      throw err;
    }
  }

  console.log(`3. Configuring Cloudflare for SaaS fallback origin on ${options.zone}...`);
  if (options.dryRun) {
    await cf("GET", `/zones?name=${encodeURIComponent(options.zone)}`);
    await cf("PUT", `/zones/$ZONE_ID/custom_hostnames/fallback_origin`, {
      origin: options.fallbackOrigin,
    });
  } else {
    const zones = await cf("GET", `/zones?name=${encodeURIComponent(options.zone)}`);
    const zoneId = zones?.[0]?.id;
    if (!zoneId) {
      throw new Error(`Cloudflare zone ${options.zone} not found in account ${accountId}`);
    }
    await cf("PUT", `/zones/${zoneId}/custom_hostnames/fallback_origin`, {
      origin: options.fallbackOrigin,
    });
    console.log(`   Set fallback origin ${options.fallbackOrigin} on zone ${zoneId}`);
    console.log(`   Set HOSTING_CF_SAAS_ZONE_ID=${zoneId} in app_env.`);
  }

  console.log("Done.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
