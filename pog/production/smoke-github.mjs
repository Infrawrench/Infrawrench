// Run the production poller against PostgreSQL and a loopback GitHub App.
// All installation IDs, keys, repository data and host tokens are disposable.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/pog_smoke");
assert.equal(url.search, "");
const sql = postgres(url.href, { max: 1, connect_timeout: 5 });
const name = "github-test-" + process.pid;
const installation = 16000000 + process.pid;
const repo = "sample/app";
const branch = "release/v1";
const old = "a".repeat(40);
const head = "b".repeat(40);
const now = new Date().toISOString();
const token = "installation-" + process.pid;
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const calls = new Map();
let failure;
const api = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    const reply = (data, status = 200) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (path === "/fetch") {
      return reply({
        response: { status: 200, headers: {}, bodyBase64: Buffer.from("{}").toString("base64") },
      });
    }
    const route = req.method + " " + path;
    calls.set(route, (calls.get(route) ?? 0) + 1);
    const auth = req.headers.authorization ?? "";
    if (route === "POST /app/installations/" + installation + "/access_tokens") {
      assert.ok(auth.startsWith("Bearer "));
      const [header, payload, signature] = auth.slice(7).split(".");
      assert.ok(
        verify(
          "RSA-SHA256",
          Buffer.from(header + "." + payload),
          publicKey,
          Buffer.from(signature, "base64url"),
        ),
      );
      const claims = JSON.parse(Buffer.from(payload, "base64url"));
      assert.equal(claims.iss, "12345");
      assert.ok(claims.iat <= Date.now() / 1000 && claims.exp > Date.now() / 1000);
      return reply({ token, expires_at: new Date(Date.now() + 3600000).toISOString() }, 201);
    }
    assert.ok(auth === "Bearer " + token, "expected installation credentials");
    let data = "";
    for await (const part of req) data += part;
    const body = data ? JSON.parse(data) : {};
    switch (route) {
      case "GET /installation/repositories":
        return reply({ repositories: [{ full_name: repo, pushed_at: now }] });
      case "GET /repos/sample/app":
        return reply({ default_branch: "main" });
      case "GET /repos/sample/app/git/ref/heads/main":
      case "GET /repos/sample/app/git/ref/heads/release/v1":
        return reply({ object: { type: "commit", sha: head } });
      case "GET /repos/sample/app/git/trees/" + head:
        return reply({ tree: [], truncated: false });
      case "GET /repos/sample/app/pulls":
        return reply([{ number: 1, title: "Readme", head: { sha: head }, base: { sha: old } }]);
      case "GET /repos/sample/app/pulls/1/files":
        return reply([]);
      case "GET /repos/sample/app/compare/" + old + "..." + head:
        return reply({ merge_base_commit: { sha: old } });
      case "POST /repos/sample/app/check-runs":
        assert.equal(body.head_sha, head);
        assert.equal(body.status, "in_progress");
        return reply({ id: 31, html_url: "https://example.invalid/check" }, 201);
      case "PATCH /repos/sample/app/check-runs/31":
        assert.equal(body.status, "completed");
        assert.equal(body.conclusion, "success");
        return reply({ id: 31 });
      case "GET /repos/sample/app/deployments":
        return reply([{ id: 50, sha: head, environment: "production", created_at: now }]);
      case "GET /repos/sample/app/deployments/50/statuses":
        return reply([{ state: "success", created_at: now }]);
      case "GET /repos/sample/app/commits/" + head:
        return reply({ commit: { committer: { date: now }, author: { date: now } } });
      default:
        throw new Error("Unexpected GitHub request " + route);
    }
  } catch (error) {
    failure ??= error;
    res.writeHead(500).end();
  }
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
const origin = "http://127.0.0.1:" + api.address().port;
const settings = {
  GITHUB_APP_API_URL: origin,
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: privateKey
    .export({ type: "pkcs8", format: "pem" })
    .replaceAll("\n", "\\n"),
  DATABASE_URL: url.href + "?sslmode=disable",
  ENCRYPTION_MASTER_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  WORKOS_COOKIE_PASSWORD: "local-only-0123456789abcdef0123456789abcdef",
  WORKOS_CLIENT_ID: "client_test",
  WORKOS_API_KEY: "sk_test",
  WORKFLOW_FETCH_PROXY_URL: origin,
  WORKFLOW_FETCH_PROXY_TOKEN: "test",
  APP_URL: "https://app.example.invalid",
};

let child;
let exited;
let log = "";
try {
  await sql.begin(async (tx) => {
    await tx`INSERT INTO organizations(id,display_name) VALUES (${name},'GitHub smoke')`;
    await tx`INSERT INTO users(id,email) VALUES (${name},${name + "@example.invalid"})`;
    await tx`INSERT INTO organization_members(id,organization_id,user_id,role) VALUES (${name},${name},${name},'owner')`;
    await tx`INSERT INTO github_installations(id,organization_id,installation_id) VALUES (${name},${name},${installation})`;
    await tx`INSERT INTO pr_check_repositories(id,organization_id,installation_id,repo,enabled,comment_enabled) VALUES (${name},${name},${installation},${repo},true,false)`;
    await tx`INSERT INTO code_crypto_repositories(id,organization_id,installation_id,repo,enabled) VALUES (${name},${name},${installation},${repo},true)`;
    for (const [label, seen] of [
      ["changed", old],
      ["new", null],
      ["same", head],
    ]) {
      const trigger = { kind: "git", installationId: installation, repo, branch };
      await tx`INSERT INTO workflows(id,organization_id,name,source,trigger,enabled,git_last_sha,source_author_user_id,created_by_user_id)
        VALUES (${name + label},${name},${label},'await infra.output(42);',${tx.json(trigger)},true,${seen},${name},${name})`;
    }
  });
  child = spawn(
    "docker",
    [
      "run",
      "--init",
      "--rm",
      "--name",
      name,
      "--read-only",
      "--tmpfs",
      "/tmp",
      "--network",
      "host",
      "--cap-drop",
      "ALL",
      "--dns",
      "127.0.0.1",
      "-e",
      "INFRAWRENCH_POLLER_APP_ENV",
      "pog-poller:build",
    ],
    { env: { ...process.env, INFRAWRENCH_POLLER_APP_ENV: JSON.stringify(settings) } },
  );
  exited = once(child, "close");
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (part) => {
      log += part;
    });
  // The second pass sees the same heads and the same pull request.
  const deadline = Date.now() + 100000;
  while (
    (calls.get("GET /repos/sample/app/git/ref/heads/release/v1") ?? 0) < 6 ||
    (calls.get("GET /repos/sample/app/pulls") ?? 0) < 2
  ) {
    if (failure) throw failure;
    if (child.exitCode !== null || Date.now() > deadline)
      throw new Error("GitHub polling did not complete");
    await delay(250);
  }
  assert.equal(spawnSync("docker", ["kill", "-s", "TERM", name]).status, 0);
  const [code] = await Promise.race([exited, delay(25000, [-1], { ref: false })]);
  if (failure) throw failure;
  assert.equal(code, 0);
  const workflows = await sql`SELECT git_last_sha FROM workflows WHERE organization_id=${name}`;
  assert.equal(workflows.length, 3);
  assert.ok(workflows.every((item) => item.git_last_sha === head));
  const runs =
    await sql`SELECT workflow_id,status,trigger_source,output FROM workflow_runs WHERE organization_id=${name}`;
  assert.deepEqual(
    [...runs],
    [{ workflow_id: name + "changed", status: "success", trigger_source: "git", output: 42 }],
  );
  const checks =
    await sql`SELECT status,head_sha,conclusion FROM pr_check_runs WHERE organization_id=${name}`;
  assert.deepEqual([...checks], [{ status: "completed", head_sha: head, conclusion: "success" }]);
  assert.equal(calls.get("POST /repos/sample/app/check-runs"), 1);
  assert.equal(calls.get("PATCH /repos/sample/app/check-runs/31"), 1);
  const deployments =
    await sql`SELECT status,commit_sha,repository FROM deploy_events WHERE organization_id=${name} AND source='github'`;
  assert.deepEqual([...deployments], [{ status: "success", commit_sha: head, repository: repo }]);
  const scans =
    await sql`SELECT status,commit_sha FROM code_crypto_scans WHERE organization_id=${name}`;
  assert.deepEqual([...scans], [{ status: "done", commit_sha: head }]);
  assert.ok(!log.includes(token) && !log.includes("BEGIN PRIVATE KEY"));
  console.log(
    "Verified GitHub App authentication, branch transitions, pull checks, deployments and repository scans.",
  );
} catch (error) {
  console.error([...calls], log.slice(-4000).replaceAll(token, "[redacted]"));
  throw error;
} finally {
  if (child && child.exitCode === null) {
    spawnSync("docker", ["rm", "-f", name]);
    await exited;
  }
  api.close();
  api.closeAllConnections();
  await sql.end({ timeout: 1 });
}
