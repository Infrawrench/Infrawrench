// Local package entry points use the same compiler targets as web CI.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const command = process.argv[2];
if (!["build", "start", "dev"].includes(command)) {
  throw new Error("Expected build, start or dev");
}
const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new URL("../dist/server/", import.meta.url);
if (command !== "start") {
  const run = (tool, ...args) => execFileSync(tool, args, { cwd: root, stdio: "inherit" });
  run(process.execPath, "pog/scripts/link-dependencies.mjs");
  const build = (name, ...extra) =>
    run("pog", "workspace", "build", ".", "--filter", name, "--target", "ts", "--force", ...extra);
  build("@infrawrench/pog-web", "--platform", "web");
  build("@infrawrench/pog-api-app");
  run(process.execPath, "pog/scripts/package-server.mjs");
}
if (command !== "build") {
  process.env.PORT ||= "3000";
  process.env.INFRAWRENCH_POLLER = "off";
  process.env.INFRAWRENCH_WEB_ROOT = fileURLToPath(new URL("web/", server));
  process.env.INFRAWRENCH_WORKFLOW_RUNNER = fileURLToPath(new URL("workflow-runner.mjs", server));
  process.env.INFRAWRENCH_WORKFLOW_RUNTIME = "node";
  await import(new URL("server.mjs", server));
}
