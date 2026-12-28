// Exercise the packaged scheduler against a migrated, disposable database.
// Run with a local image name in CI or --local to use the packaged Node entry.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const entry = new URL("../dist/server/server.mjs", import.meta.url);
const postgres = createRequire(entry)("postgres");
const image = process.argv[2];
const local = image === "--local";
assert.ok(local || image === "pog-poller:build");
const db = new URL(process.env.DATABASE_URL);
assert.equal(db.hostname, "127.0.0.1");
assert.ok(db.pathname === "/pog_smoke" || (local && db.pathname === "/pollersmoke"));
assert.equal(db.searchParams.size, 0);
const sql = postgres(db.href, { max: 1, connect_timeout: 5 });
const name = "poller-test-" + process.pid;
const host = fileURLToPath(new URL("smoke-poller-host.mjs", import.meta.url));
const settings = {
  DATABASE_URL: db.href,
  ENCRYPTION_MASTER_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  WORKOS_COOKIE_PASSWORD: "local-only-0123456789abcdef0123456789abcdef",
  WORKOS_CLIENT_ID: "client_test",
  WORKOS_API_KEY: "sk_test",
  WORKFLOW_FETCH_PROXY_URL: "https://proxy.invalid",
  WORKFLOW_FETCH_PROXY_TOKEN: "smoke",
  APP_URL: "https://app.example.invalid",
  INFRAWRENCH_POLLER: "off",
  INFRAWRENCH_AUTO_BOOTSTRAP: "true",
};
const base = "http://127.0.0.1:9181";
let child, exited;
let logs = "";
const waitUntil = async (predicate, what, timeout = 40000) => {
  const deadline = Date.now() + timeout;
  do {
    if (child.exitCode !== null) throw new Error("Poller exited before " + what);
    if (await predicate()) return;
    await delay(200);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for " + what);
};
const health = async () => {
  try {
    return (await fetch(base + "/healthz", { signal: AbortSignal.timeout(2000) })).status;
  } catch {
    return 0;
  }
};
const stop = () => {
  if (local) child.kill("SIGTERM");
  else assert.equal(spawnSync("docker", ["kill", "-s", "TERM", name]).status, 0);
};

try {
  const [existing] =
    await sql`SELECT count(*)::int AS n FROM replica_session_owners WHERE id = 'background:work'`;
  assert.equal(existing.n, 0);
  await sql.begin(async (tx) => {
    await tx`INSERT INTO organizations(id,display_name) VALUES (${name},'smoke')`;
    await tx`INSERT INTO users(id,email) VALUES (${name},${name + "@example.invalid"})`;
    await tx`INSERT INTO organization_members(id,organization_id,user_id,role) VALUES (${name},${name},${name},'owner')`;
    await tx`INSERT INTO replica_session_owners (id,kind,owner_address,claimed_at,heartbeat_at) VALUES ('background:work','background',${name},now(),now())`;
    // Four jobs fit immediately. Keep the first one running past the next
    // tick, then check the queued fifth job gets the free slot.
    for (let i = 0; i < 5; ++i) {
      const source =
        i === 0
          ? 'const res = await fetch("https://example.invalid/", {timeoutMs: 60000}); await infra.output(Number(await res.text()));'
          : "await infra.output(42);";
      await tx`INSERT INTO workflows (id,organization_id,name,source,trigger,enabled,next_run_at,source_author_user_id,created_by_user_id)
         VALUES (${name + i},${name},${"test" + i},${source},'{"kind":"cron","expression":"0 0 * * *"}',true,now()-interval '1 minute',${name},${name})`;
    }
  });
  const env = {
    PATH: process.env.PATH,
    INFRAWRENCH_POLLER_APP_ENV: JSON.stringify(settings),
    NODE_OPTIONS: "--import=" + (local ? host : "/smoke-host.mjs"),
  };
  child = local
    ? spawn(process.execPath, [fileURLToPath(entry)], { env })
    : spawn(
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
          "--mount",
          "type=bind,source=" + host + ",target=/smoke-host.mjs,readonly",
          "-e",
          "INFRAWRENCH_POLLER_APP_ENV",
          "-e",
          "NODE_OPTIONS",
          image,
        ],
        { env: { ...process.env, ...env } },
      );
  exited = once(child, "close");
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (data) => {
      logs += data;
    });
  await waitUntil(async () => (await health()) === 503, "standby");
  assert.equal((await fetch(base + "/api/health")).status, 404);
  assert.equal((await sql`SELECT id FROM workflow_runs WHERE organization_id=${name}`).length, 0);
  await sql`UPDATE replica_session_owners SET heartbeat_at=now()-interval '2 minutes' WHERE owner_address=${name}`;
  await waitUntil(async () => (await health()) === 200, "lease takeover");
  await waitUntil(() => logs.includes("Smoke workflow is waiting for shutdown"), "first workflow");
  await waitUntil(
    async () => (await sql`SELECT id FROM workflow_runs WHERE organization_id=${name}`).length >= 4,
    "four jobs",
  );
  const [fifth] = await sql`SELECT next_run_at < now() AS due FROM workflows WHERE id=${name + 4}`;
  assert.equal(fifth.due, true);
  await sql`UPDATE workflows SET next_run_at=now()-interval '1 minute' WHERE id=${name + 0}`;
  await waitUntil(
    async () =>
      (await sql`SELECT id FROM workflow_runs WHERE organization_id=${name} AND status='success'`)
        .length === 4,
    "queued job",
  );
  const [busy] = await sql`SELECT next_run_at < now() AS due FROM workflows WHERE id=${name + 0}`;
  assert.equal(busy.due, true);
  stop();
  const [code] = await Promise.race([exited, delay(25000, [-1], { ref: false })]);
  assert.equal(code, 0);
  const runs = await sql`SELECT status,output FROM workflow_runs WHERE organization_id=${name}`;
  assert.equal(runs.length, 5);
  assert.ok(runs.every((r) => r.status === "success" && r.output === 42));
  assert.equal(
    (await sql`SELECT id FROM replica_session_owners WHERE id = 'background:work'`).length,
    0,
  );
  assert.match(logs, /"event":"poller.minute"/);
  assert.match(logs, /"activeWorkflows":0/);
  assert.doesNotMatch(
    logs,
    /tick failed|uncaught error|API listening|Maximum call stack size exceeded/,
  );
  console.log("Verified standby, takeover, bounded cron, no overlap, draining and lease release.");
} catch (error) {
  console.error(logs.slice(-5000));
  throw error;
} finally {
  if (child && child.exitCode === null) {
    if (local) child.kill("SIGKILL");
    else spawnSync("docker", ["rm", "-f", name]);
    await exited;
  }
  await sql.end({ timeout: 1 });
}
