// The VM agent supplies the shared production environment at container start.
// Set the parallel deployment's role before evaluating any application module.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const env = process.env;
if (!/^postgres(ql)?:\/\//.test(env.DATABASE_URL ?? "")) {
  throw new Error("A production PostgreSQL URL is required");
}
for (const name of [
  "ENCRYPTION_MASTER_KEY",
  "WORKOS_CLIENT_ID",
  "WORKOS_API_KEY",
  "WORKOS_COOKIE_PASSWORD",
]) {
  if (!env[name]?.trim()) throw new Error("Missing production setting " + name);
}
if (env.WORKOS_API_HTTPS === "false") throw new Error("WorkOS requires HTTPS");
Object.assign(env, {
  NODE_ENV: "production",
  INFRAWRENCH_POG_RELEASE: readFileSync(new URL("./release", import.meta.url), "utf8").trim(),
  APP_URL: "https://pog.infrawrench.com",
  WORKOS_REDIRECT_URI: "https://pog.infrawrench.com/callback",
  HOST: "127.0.0.1",
  PORT: "3000",
  INFRAWRENCH_AUTO_BOOTSTRAP: "false",
  INFRAWRENCH_POLLER: "off",
  INFRAWRENCH_WEB_ROOT: "/app/web",
  INFRAWRENCH_WORKFLOW_RUNNER: fileURLToPath(new URL("./workflow-runner.mjs", import.meta.url)),
  INFRAWRENCH_WORKFLOW_RUNTIME: "node",
});
// One independent session host. Never join the existing replica relay.
delete env.POD_IP;
delete env.INTERNAL_RELAY_SECRET;
delete env.LAMBDA_GATEWAY_SECRET;
delete env.LAMBDA_GATEWAY_URL;
await import("./api.mjs");
