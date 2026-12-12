#!/usr/bin/env node
/**
 * One-time Cloudflare resource provisioning for Wakebox (`wakebox.io`).
 *
 * Reads resource names directly from `wakebox/packages/worker/wrangler.jsonc`
 * so this script and the Worker binding names can never drift.
 *
 * Usage:
 *   node infra/wakebox/setup.mjs --dry-run
 *   node infra/wakebox/setup.mjs
 *   node infra/wakebox/setup.mjs --only bucket,queues,hyperdrive,secrets,saas
 *
 * Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
 * Never prints any secret values.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WORKER_DIR = join(ROOT, "wakebox/packages/worker");
const STEPS = ["bucket", "queues", "hyperdrive", "secrets", "saas"];
const GENERATED_SECRETS = ["WORKOS_COOKIE_PASSWORD", "WAKEBOX_PROXY_SIGNING_KEY"];

const options = {
  dryRun: false,
  only: null,
  zone: "wakebox.io",
  location: "enam",
};

for (let args = process.argv.slice(2); args.length > 0;) {
  const arg = args.shift();
  if (arg === "--dry-run") options.dryRun = true;
  else if (arg === "--only") options.only = (args.shift() ?? "").split(",").filter(Boolean);
  else if (arg === "--zone") options.zone = args.shift() ?? options.zone;
  else if (arg === "--location") options.location = args.shift() ?? options.location;
  else if (arg === "--help" || arg === "-h") {
    console.log(
      [
        "usage: node infra/wakebox/setup.mjs [--dry-run] [--only <step,...>] [--zone wakebox.io] [--location enam]",
        `steps: ${STEPS.join(", ")}`,
      ].join("\n"),
    );
    process.exit(0);
  } else {
    console.error(`unknown argument: ${arg}`);
    process.exit(2);
  }
}

for (const step of options.only ?? []) {
  if (!STEPS.includes(step)) {
    console.error(`unknown step: ${step} (expected one of: ${STEPS.join(", ")})`);
    process.exit(2);
  }
}

function parseJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const wrangler = parseJsonc(readFileSync(join(WORKER_DIR, "wrangler.jsonc"), "utf8"));
const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "<CLOUDFLARE_ACCOUNT_ID>";
const apiToken = process.env["CLOUDFLARE_API_TOKEN"] ?? "";

if (!options.dryRun && (!apiToken || accountId.startsWith("<"))) {
  console.error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required (or pass --dry-run).");
  process.exit(1);
}

async function cf(method, path, body) {
  const url = `https://api.cloudflare.com/client/v4${path}`;
  if (options.dryRun) {
    console.log(`[dry-run] ${method} ${url}${body ? ` ${JSON.stringify(body)}` : ""}`);
    return { result: null };
  }
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(
      `Cloudflare API ${method} ${path} failed (${res.status}): ${JSON.stringify(json.errors)}`,
    );
  }
  return json;
}

const activeSteps = options.only ?? STEPS;

if (activeSteps.includes("bucket")) {
  for (const bucket of wrangler.r2_buckets ?? []) {
    console.log(`Ensuring R2 bucket: ${bucket.bucket_name}`);
    await cf("POST", `/accounts/${accountId}/r2/buckets`, {
      name: bucket.bucket_name,
      locationHint: options.location,
    }).catch((err) => {
      if (!String(err).includes("10004")) throw err;
    });
  }
}

if (activeSteps.includes("queues")) {
  const queueNames = new Set();
  for (const p of wrangler.queues?.producers ?? []) queueNames.add(p.queue);
  for (const c of wrangler.queues?.consumers ?? []) {
    queueNames.add(c.queue);
    if (c.dead_letter_queue) queueNames.add(c.dead_letter_queue);
  }
  for (const queueName of queueNames) {
    console.log(`Ensuring Cloudflare Queue: ${queueName}`);
    await cf("POST", `/accounts/${accountId}/queues`, { queue_name: queueName }).catch((err) => {
      if (!String(err).includes("11009")) throw err;
    });
  }
}

if (activeSteps.includes("hyperdrive")) {
  for (const hd of wrangler.hyperdrive ?? []) {
    console.log(`Checking Hyperdrive binding ${hd.binding} (${hd.id})`);
    await cf("GET", `/accounts/${accountId}/hyperdrive/configs/${hd.id}`);
  }
}

if (activeSteps.includes("secrets")) {
  // Check existing Worker secrets first so re-running setup in CI never rotates
  // live cookie/proxy signing keys and never fails if the Worker is brand new.
  let existing = new Set();
  if (!options.dryRun) {
    const listed = await cf(
      "GET",
      `/accounts/${accountId}/workers/scripts/${wrangler.name}/secrets`,
    ).catch(() => ({ result: [] }));
    existing = new Set((listed?.result ?? []).map((item) => item.name));
  }
  for (const secretName of GENERATED_SECRETS) {
    if (options.dryRun) {
      console.log(
        `[dry-run] ensure secret ${secretName} (generate 32-byte random secret if absent)`,
      );
      continue;
    }
    if (existing.has(secretName)) {
      console.log(`Secret ${secretName} already present; keeping existing value.`);
      continue;
    }
    const secretVal = randomBytes(32).toString("base64url");
    const run = spawnSync("pnpm", ["exec", "wrangler", "secret", "put", secretName], {
      cwd: WORKER_DIR,
      input: secretVal,
      stdio: ["pipe", "inherit", "inherit"],
    });
    if (run.status !== 0) throw new Error(`wrangler secret put ${secretName} failed`);
  }
}

if (activeSteps.includes("saas")) {
  console.log(`Ensuring Cloudflare for SaaS fallback origin connect-edge.${options.zone}`);
  const zones = await cf("GET", `/zones?name=${encodeURIComponent(options.zone)}`);
  const zoneId = zones?.result?.[0]?.id;
  if (!options.dryRun && !zoneId) {
    console.warn(`Zone ${options.zone} not found in Cloudflare account; skipping fallback origin.`);
  } else {
    await cf("PUT", `/zones/${zoneId ?? "<ZONE_ID>"}/custom_hostnames/fallback_origin`, {
      origin: `connect-edge.${options.zone}`,
    });
  }
}

console.log("Wakebox Cloudflare setup complete.");
