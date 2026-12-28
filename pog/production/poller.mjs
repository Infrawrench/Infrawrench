// ECS injects the same app-env secret as Lambda. Load it before importing
// the compiled server and keep the scheduler's role out of the shared secret.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function loadSettings(env) {
  let settings;
  try {
    settings = JSON.parse(env.INFRAWRENCH_POLLER_APP_ENV ?? "");
  } catch {
    // JSON parser errors can include part of the secret.
    throw new Error("Invalid poller application settings");
  } finally {
    delete env.INFRAWRENCH_POLLER_APP_ENV;
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("Expected a map of application settings");
  }
  for (const [name, value] of Object.entries(settings)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name) || typeof value !== "string" || value.includes("\0")) {
      throw new Error("Invalid application setting");
    }
    if (/^(?:AWS_|NODE_|LD_|DYLD_|PATH$|HOME$|INFRAWRENCH_POLLER_APP_ENV$)/.test(name)) continue;
    env[name] = value;
  }
  for (const name of [
    "DATABASE_URL",
    "ENCRYPTION_MASTER_KEY",
    "WORKOS_COOKIE_PASSWORD",
    "WORKOS_CLIENT_ID",
    "WORKOS_API_KEY",
    "WORKFLOW_FETCH_PROXY_URL",
    "WORKFLOW_FETCH_PROXY_TOKEN",
    "APP_URL",
  ]) {
    if (!settings[name]?.trim()) throw new Error("Missing production setting " + name);
  }
  if (!/^postgres(ql)?:\/\//.test(env.DATABASE_URL)) throw new Error("PostgreSQL is required");
  if (env.WORKOS_API_HTTPS === "false") throw new Error("WorkOS requires HTTPS");
}

loadSettings(process.env);
for (const name of [
  "POD_IP",
  "INTERNAL_RELAY_SECRET",
  "LAMBDA_GATEWAY_SECRET",
  "LAMBDA_GATEWAY_URL",
]) {
  delete process.env[name];
}
const release = readFileSync(new URL("./release", import.meta.url), "utf8").trim();
if (!/^(local|pog-[0-9a-f]{40}-[0-9]+-[0-9]+)$/.test(release)) throw new Error("Invalid release");
Object.assign(process.env, {
  NODE_ENV: "production",
  INFRAWRENCH_POG_RELEASE: release,
  INFRAWRENCH_AUTO_BOOTSTRAP: "false",
  INFRAWRENCH_POLLER: "only",
  INFRAWRENCH_POLLER_HEALTH_PORT: "9181",
  INFRAWRENCH_WORKFLOW_RUNNER: fileURLToPath(new URL("./workflow-runner.mjs", import.meta.url)),
  INFRAWRENCH_WORKFLOW_RUNTIME: "node",
});
console.log(JSON.stringify({ event: "poller.start", release }));
await import("./api.mjs");
