import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyScript } from "../scripts/check-web-assets.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const release = "pog-" + "a".repeat(40) + "-1-1";
const hostname = "https://pog.infrawrench.com";
const lambda = "https://example.lambda-url.us-east-2.on.aws";
const prefix = "infrawrench-prod-lambda";
const repo = "123456789012.dkr.ecr.us-east-2.amazonaws.com/" + prefix;

function sandbox(run) {
  const dir = mkdtempSync(join(tmpdir(), "pog-check-"));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("CI installs the pinned v0.1 compiler and both runtimes from the same image", () => {
  const digest = "sha256:" + "a".repeat(64);
  const run = (pin, version, token = "") =>
    sandbox((dir) => {
      const paths = join(dir, "path");
      const settings = join(dir, "env");
      const calls = join(dir, "calls");
      for (const name of ["docker", "rustup", "bun"]) {
        writeFileSync(
          join(dir, name),
          `#!/bin/bash
set -eu
echo "${name} $*" >>"$CALLS"
case "${name} $1" in
  "docker login") [[ "$(cat)" == "read-only-key" ]] || exit 1 ;;
  "docker pull") [[ -z "\${POG_REGISTRY_READ_TOKEN:-}" ]] || exit 1 ;;
  "docker create") echo container ;;
  "docker cp")
    [[ "$2" == container:/opt/pog/. ]] || exit 1
    mkdir -p "$3/bin" "$3/runtime/ts" "$3/runtime/rust"
    echo v0.1 > "$3/VERSION"
    echo ${"a".repeat(40)} > "$3/REVISION"
    echo 'channel = "1.100.1"' > "$3/rust-toolchain.toml"
    printf '#!/bin/bash\\necho "pog %s"\\n' "$VERSION" > "$3/bin/pog"
    chmod +x "$3/bin/pog" ;;
  "docker rm"|"rustup toolchain") ;;
  "bun install") [[ "$PWD" -ef "$RUNNER_TEMP/pog-v0.1/runtime/ts" ]] || exit 1 ;;
  *) exit 1 ;;
esac`,
          { mode: 0o755 },
        );
      }
      writeFileSync(calls, "");
      const result = spawnSync("/bin/bash", [join(here, "install-compiler.sh")], {
        env: {
          PATH: dir + ":" + process.env.PATH,
          CALLS: calls,
          VERSION: version,
          RUNNER_TEMP: dir,
          GITHUB_PATH: paths,
          GITHUB_ENV: settings,
          POG_COMPILER_DIGEST: pin,
          POG_REGISTRY_READ_TOKEN: token,
        },
        encoding: "utf8",
      });
      const log = readFileSync(calls, "utf8");
      expect(log + result.stdout + result.stderr).not.toContain("read-only-key");
      if (result.status === 0) {
        expect(readFileSync(paths, "utf8").trim()).toBe(join(dir, "pog-v0.1/bin"));
        expect(readFileSync(settings, "utf8").trim().split("\n")).toEqual([
          "RUSTUP_TOOLCHAIN=1.100.1",
          "POG_HOME=" + join(dir, "pog-v0.1"),
        ]);
      }
      return { status: result.status, log };
    });
  const ok = run(digest, "0.1.0", "read-only-key");
  expect(ok.status).toBe(0);
  expect(ok.log).toContain("docker login registry.ombud.io -u ci --password-stdin");
  expect(ok.log).toContain(
    "docker pull --platform linux/amd64 registry.ombud.io/infrawrench/pog/compiler:v0.1@" + digest,
  );
  expect(ok.log).toContain("bun install --frozen-lockfile");
  expect(ok.log).toContain("docker rm container");
  const anonymous = run(digest, "0.1.1");
  expect(anonymous.status).toBe(0);
  expect(anonymous.log).not.toContain("login");
  const unpinned = run("v0.1", "0.1.0");
  expect(unpinned.status).not.toBe(0);
  expect(unpinned.log).toBe("");
  const wrong = run(digest, "0.2.0");
  expect(wrong.status).not.toBe(0);
  expect(wrong.log).toContain("docker rm container");
  expect(wrong.log).not.toContain("bun install");
});

test("the session role is fixed before importing the server, including when production settings conflict", () => {
  sandbox((dir) => {
    copyFileSync(join(here, "session.mjs"), join(dir, "server.mjs"));
    writeFileSync(join(dir, "release"), release);
    writeFileSync(join(dir, "api.mjs"), "console.log(JSON.stringify(process.env));");
    const base = {
      INFRAWRENCH_POLLER: "only",
      INFRAWRENCH_AUTO_BOOTSTRAP: "true",
      LAMBDA_GATEWAY_SECRET: "private",
      LAMBDA_GATEWAY_URL: "other",
      POD_IP: "example",
      INTERNAL_RELAY_SECRET: "private",
      APP_URL: "https://app.infrawrench.com",
      NODE_ENV: "development",
      DATABASE_URL: "postgres://example/test",
      WORKOS_API_KEY: "key",
      WORKOS_CLIENT_ID: "client",
      WORKOS_COOKIE_PASSWORD: "password",
      ENCRYPTION_MASTER_KEY: "key",
    };
    const run = (settings) =>
      spawnSync("node", ["server.mjs"], {
        cwd: dir,
        env: { PATH: process.env.PATH, ...base, ...settings },
        encoding: "utf8",
      });
    const good = run({});
    expect(good.status).toBe(0);
    const env = JSON.parse(good.stdout);
    expect(env).toMatchObject({
      APP_URL: hostname,
      WORKOS_REDIRECT_URI: hostname + "/callback",
      NODE_ENV: "production",
      INFRAWRENCH_POLLER: "off",
      INFRAWRENCH_AUTO_BOOTSTRAP: "false",
      INFRAWRENCH_POG_RELEASE: release,
      HOST: "127.0.0.1",
      PORT: "3000",
      DATABASE_URL: base.DATABASE_URL,
      ENCRYPTION_MASTER_KEY: base.ENCRYPTION_MASTER_KEY,
    });
    for (const key of [
      "POD_IP",
      "INTERNAL_RELAY_SECRET",
      "LAMBDA_GATEWAY_SECRET",
      "LAMBDA_GATEWAY_URL",
    ])
      expect(env[key]).toBeUndefined();
    for (const invalid of [
      { DATABASE_URL: ":memory:" },
      { WORKOS_API_KEY: "" },
      { WORKOS_API_HTTPS: "false" },
      { ENCRYPTION_MASTER_KEY: "" },
    ]) {
      const failed = run(invalid);
      expect(failed.status).not.toBe(0);
      expect(failed.stdout).toBe("");
    }
  });
});

test("the scheduler requires the app secret and can only start the background role", () => {
  sandbox((dir) => {
    copyFileSync(join(here, "poller.mjs"), join(dir, "server.mjs"));
    writeFileSync(join(dir, "release"), release);
    writeFileSync(join(dir, "api.mjs"), "console.log(JSON.stringify(process.env));");
    const settings = {
      DATABASE_URL: "postgres://example/test",
      WORKOS_API_KEY: "key",
      WORKOS_CLIENT_ID: "client",
      WORKOS_COOKIE_PASSWORD: "password",
      ENCRYPTION_MASTER_KEY: "key",
      APP_URL: "https://app.infrawrench.com",
      WORKFLOW_FETCH_PROXY_URL: "https://proxy.invalid",
      WORKFLOW_FETCH_PROXY_TOKEN: "token",
      INFRAWRENCH_POLLER: "off",
      INFRAWRENCH_AUTO_BOOTSTRAP: "true",
      INTERNAL_RELAY_SECRET: "private",
      LAMBDA_GATEWAY_SECRET: "private",
      POD_IP: "10.0.0.1",
      NODE_OPTIONS: "overridden",
      PATH: "/invalid",
    };
    const run = (secret) =>
      spawnSync("node", ["server.mjs"], {
        cwd: dir,
        env: { PATH: process.env.PATH, INFRAWRENCH_POLLER_APP_ENV: secret },
        encoding: "utf8",
      });
    const good = run(JSON.stringify(settings));
    expect(good.status).toBe(0);
    const env = JSON.parse(good.stdout.trim().split("\n").at(-1));
    expect(env).toMatchObject({
      APP_URL: settings.APP_URL,
      NODE_ENV: "production",
      PATH: process.env.PATH,
      INFRAWRENCH_POLLER: "only",
      INFRAWRENCH_AUTO_BOOTSTRAP: "false",
      INFRAWRENCH_POG_RELEASE: release,
      INFRAWRENCH_POLLER_HEALTH_PORT: "9181",
      INFRAWRENCH_WORKFLOW_RUNTIME: "node",
      DATABASE_URL: settings.DATABASE_URL,
    });
    for (const key of [
      "INFRAWRENCH_POLLER_APP_ENV",
      "POD_IP",
      "INTERNAL_RELAY_SECRET",
      "LAMBDA_GATEWAY_SECRET",
      "NODE_OPTIONS",
    ]) {
      expect(env[key]).toBeUndefined();
    }
    for (const secret of [
      "",
      "private-invalid-json",
      "null",
      "[]",
      JSON.stringify({ ...settings, DATABASE_URL: ":memory:" }),
      JSON.stringify({ ...settings, WORKFLOW_FETCH_PROXY_TOKEN: "" }),
      JSON.stringify({ ...settings, ENCRYPTION_MASTER_KEY: "" }),
    ]) {
      const failed = run(secret);
      expect(failed.status).not.toBe(0);
      expect(failed.stdout).toBe("");
      expect(failed.stderr).not.toContain("private-invalid-json");
    }
  });
});

function simulate(action, mode = "") {
  return sandbox((dir) => {
    const calls = join(dir, "calls");
    writeFileSync(calls, "");
    const stub = (name, code) =>
      writeFileSync(
        join(dir, name),
        '#!/bin/bash\nset -eu\necho "' + name + ' $*" >>"$CALLS"\n' + code,
        { mode: 0o755 },
      );
    stub("docker", 'case "$1" in tag|push) ;; *) exit 1 ;; esac');
    stub("sleep", "exit 0");
    stub(
      "node",
      `[[ "$*" == "pog/scripts/check-web-assets.mjs ${hostname}" && "$MODE" != "missing-asset" ]]`,
    );
    stub(
      "aws",
      `
case "$1 $2" in
  "ecr describe-images")
    if [[ "$MODE" = seeded ]]; then echo '{"imageDetails":[{"imageTags":["pog-session-arm64"]}]}'
    else echo '{"imageDetails":[]}'; fi ;;
  "lambda get-function-url-config") echo "${lambda}/" ;;
  "secretsmanager get-secret-value")
    echo '{"DATABASE_URL":"private-db","LAMBDA_GATEWAY_URL":"https://wrong.example","LAMBDA_GATEWAY_SECRET":"test-key"}' ;;
  "lambda get-alias") echo '{"RevisionId":"prior","FunctionVersion":"10"}' ;;
  "lambda update-function-code") echo 11 ;;
  "lambda update-alias") echo current ;;
  "lambda wait") exit 0 ;;
  *) exit 1 ;;
esac`,
    );
    stub(
      "curl",
      `
if [[ "$*" == *".on.aws/api/health" ]]; then
  if [[ "$MODE" = broken ]]; then exit 22; fi
  [[ "$*" == *"-H @"* ]]
elif [[ "$*" == *"/healthz" ]]; then
  if [[ "$MODE" = stale ]]; then echo "x-pog-release: old"; else echo "x-pog-release: $RELEASE"; fi
  exit 0
elif [[ "$*" != *"${hostname}/"* || "$*" == *"-H @"* ]]; then exit 1; fi
if [[ "$*" == *"/api/health" ]]; then
  version=11
  if [[ "$MODE" = old-lambda || ( "$MODE" = wrong-route && "$*" == *"${hostname}/"* ) ]]; then version=10; fi
  while [[ "$1" != "--dump-header" ]]; do shift; done
  echo "X-Pog-Lambda-Version: $version" > "$2"
fi
echo '{"ok":true,"plugins":1}'`,
    );
    stub(
      "pnpm",
      `
while [[ "$1" != "--secrets-file" ]]; do shift; done
jq -e '. == {"LAMBDA_GATEWAY_SECRET":"test-key","LAMBDA_GATEWAY_URL":"${lambda}"}' "$2" >/dev/null`,
    );
    const result = spawnSync("/bin/bash", [join(here, "deploy.sh"), action], {
      env: {
        PATH: dir + ":" + process.env.PATH,
        CALLS: calls,
        MODE: mode,
        GITHUB_REF: mode === "branch" ? "refs/heads/topic" : "refs/heads/main",
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_STEP_SUMMARY: join(dir, "summary"),
        AWS_REGION: "us-east-2",
        ECR_BASE: repo,
        RELEASE: release,
        FUNCTION_PREFIX: prefix,
        CLOUDFLARE_API_TOKEN: "fake",
      },
      encoding: "utf8",
      timeout: 10000,
    });
    expect(result.error).toBeUndefined();
    const log = readFileSync(calls, "utf8");
    expect(log + result.stderr + result.stdout).not.toMatch(/private-db|test-key|wrong\.example/);
    expect(log).not.toMatch(
      /:session-arm64|lambda-web|lambda-poller|db:migrate|app\.infrawrench\.com/,
    );
    return { status: result.status, log };
  });
}

test("publishing and one-time seeding cannot move the production tags or aliases", () => {
  const images = simulate("publish");
  expect(images.status).toBe(0);
  expect(images.log).toContain("push " + repo + "-pog:" + release);
  expect(images.log).toContain("push " + repo + "-pog-session:" + release);
  expect(images.log).not.toMatch(/aws lambda|pog-session-arm64/);
  const seed = simulate("seed");
  expect(seed.status).toBe(0);
  expect(seed.log).toContain("push " + repo + "-pog-session:pog-session-arm64");
  expect(seed.log).not.toMatch(/aws lambda|wrangler/);
  const repeat = simulate("seed", "seeded");
  expect(repeat.status).not.toBe(0);
  expect(repeat.log).not.toContain("push");
  const branch = simulate("deploy", "branch");
  expect(branch.status).not.toBe(0);
  expect(branch.log).toBe("");
});

test("deployment filters secrets, restores a failed Lambda and rejects an old session host", () => {
  const success = simulate("deploy");
  expect(success.status).toBe(0);
  expect(success.log).toContain("update-function-code --function-name " + prefix + "-pog ");
  expect(success.log).toContain("wrangler deploy");
  expect(success.log).toContain(hostname + "/api/health");
  expect(success.log).toContain("node pog/scripts/check-web-assets.mjs " + hostname);
  const missing = simulate("deploy", "missing-asset");
  expect(missing.status).not.toBe(0);
  expect(missing.log).toContain("node pog/scripts/check-web-assets.mjs " + hostname);
  const failed = simulate("deploy", "broken");
  expect(failed.status).not.toBe(0);
  expect(failed.log).toContain("--function-version 10 --revision-id current");
  expect(failed.log).not.toMatch(/wrangler deploy|docker push/);
  const old = simulate("deploy", "old-lambda");
  expect(old.status).not.toBe(0);
  expect(old.log).toContain("--function-version 10 --revision-id current");
  expect(old.log).not.toMatch(/wrangler deploy|docker push/);
  expect(simulate("deploy", "wrong-route").status).not.toBe(0);
  expect(simulate("deploy", "stale").status).not.toBe(0);
}, 20000);

test("the asset check requires the deployed JavaScript bytes, status and type", async () => {
  const url = new URL("/pog-chunk-example.js", hostname);
  const built = Buffer.from("export default 42");
  const headers = { "content-type": "text/javascript; charset=utf-8" };
  // An elapsed deadline exercises the final attempt without sleeping or using the network.
  const check = (response) => verifyScript(url, built, 0, async () => response);
  await check(new Response(built, { headers }));
  await expect(check(new Response(null, { status: 404 }))).rejects.toThrow("HTTP 404");
  await expect(check(new Response("old", { headers }))).rejects.toThrow("Contents differ");
  await expect(check(new Response(built))).rejects.toThrow("Unexpected content type");
});
