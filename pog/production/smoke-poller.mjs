// Exercise the packaged scheduler against a migrated, disposable database.
// Run with a local image name in CI or --local to use a local dist/poller/pog-poller binary.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import postgres from "postgres";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("../dist/poller/", import.meta.url));
const image = process.argv[2];
const local = image === "--local";
assert.ok(local || image === "pog-poller:build");
const db = new URL(process.env.DATABASE_URL);
assert.equal(db.hostname, "127.0.0.1");
assert.ok(db.pathname === "/pog_smoke" || (local && db.pathname === "/pollersmoke"));
assert.equal(db.searchParams.size, 0);
const sql = postgres(db.href, { max: 1, connect_timeout: 5 });
const name = "poller-test-" + process.pid;
// A loopback egress proxy keeps one guest suspended until the parent drains.
// This exercises the real HTTP transport and the child process protocol.
let finish;
let requests = 0;
const burstSize = 192;
const fetched = new Set();
let failure;
const draining = new Promise((resolve) => {
  finish = resolve;
});
const proxy = createServer(async (request, response) => {
  try {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/fetch");
    assert.equal(request.headers.authorization, "Bearer smoke");
    let body = "";
    for await (const data of request) body += data;
    const wanted = JSON.parse(body);
    // Status feed refreshes use the same proxy. Answer them locally and
    // hold only the synthetic workflow request open during shutdown.
    const workflow = wanted.url === "https://example.invalid/";
    const item = /^https:\/\/example\.invalid\/batch\/(\d+)$/.exec(wanted.url);
    if (workflow) {
      assert.equal(wanted.timeoutMs, 60000);
      requests++;
      await draining;
    } else if (item) {
      assert.ok(!fetched.has(item[1]), "Duplicate request");
      fetched.add(item[1]);
      await delay(Number(item[1]) % 7);
    }
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        response: {
          status: 200,
          statusText: "OK",
          url: wanted.url,
          headers: {},
          redirected: false,
          bodyBase64: Buffer.from(workflow ? "42" : item ? item[1] : '{"incidents":[]}').toString(
            "base64",
          ),
        },
      }),
    );
  } catch (error) {
    failure = error;
    response.writeHead(500).end();
  }
});
proxy.listen(0, "127.0.0.1");
await once(proxy, "listening");
const settings = {
  DATABASE_URL: db.href + "?sslmode=disable",
  ENCRYPTION_MASTER_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  WORKOS_COOKIE_PASSWORD: "local-only-0123456789abcdef0123456789abcdef",
  WORKOS_CLIENT_ID: "client_test",
  WORKOS_API_KEY: "sk_test",
  WORKFLOW_FETCH_PROXY_URL: `http://127.0.0.1:${proxy.address().port}`,
  WORKFLOW_FETCH_PROXY_TOKEN: "smoke",
  APP_URL: "https://app.example.invalid",
  INFRAWRENCH_POLLER: "off",
  INFRAWRENCH_POLLER_HEALTH_PORT: "9999",
  INFRAWRENCH_WORKFLOW_RUNNER: "/does/not/exist",
  INFRAWRENCH_WORKFLOW_RUNTIME: "node",
  NODE_OPTIONS: "--invalid-option",
  PATH: "/invalid",
  POD_IP: "127.0.0.1",
  INTERNAL_RELAY_SECRET: "smoke-relay",
  INFRAWRENCH_AUTO_BOOTSTRAP: "true",
};
const base = "http://127.0.0.1:9181";
const probe = readFileSync(
  new URL("../../infra/terraform/pog-poller-health.sh", import.meta.url),
  "utf8",
);
function checkProbe(status) {
  if (local) return;
  const result = spawnSync("docker", ["exec", name, "/bin/bash", "-ec", probe], { timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, status);
}
let child, exited;
let logs = "";
const waitUntil = async (predicate, what, timeout = 40000) => {
  const deadline = Date.now() + timeout;
  do {
    if (failure) throw failure;
    if (await predicate()) return;
    if (child.exitCode !== null || child.signalCode)
      throw new Error("Poller exited before " + what);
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
    const burst = `const values = await Promise.all(Array.from({length: ${burstSize}}, async (_, i) => {
      const response = await fetch("https://example.invalid/batch/" + i);
      return Number(await response.text());
    }));
    if (values.some((value, i) => value !== i)) throw new Error("Wrong response");
    // Bypass the guest fetch wrapper to prove that the parent enforces the
    // same per-run quota for raw, concurrent calls through the pipe.
    const extra = await Promise.all(Array.from({length: 100}, (_, i) =>
      __host("fetch", JSON.stringify({request: {url: "https://example.invalid/batch/" + (i + ${burstSize})}}))
        .then(() => 1, e => {
          if (!e.message.includes("maximum of 250 fetch() calls")) throw e;
          return 0;
        })));
    if (extra.reduce((n, value) => n + value, 0) !== 250 - ${burstSize}) throw new Error("Wrong quota");
    await infra.output(values[42]);`;
    for (let i = 0; i < 5; ++i) {
      const source =
        i === 0
          ? 'const res = await fetch("https://example.invalid/", {timeoutMs: 60000}); await infra.output(Number(await res.text()));'
          : i === 1
            ? burst
            : "const x: number = 42; await infra.output(x);";
      await tx`INSERT INTO workflows (id,organization_id,name,source,trigger,enabled,next_run_at,source_author_user_id,created_by_user_id)
         VALUES (${name + i},${name},${"test" + i},${source},'{"kind":"cron","expression":"0 0 * * *"}',true,now()-interval '1 minute',${name},${name})`;
    }
  });
  const env = {
    PATH: process.env.PATH,
    INFRAWRENCH_POLLER_APP_ENV: JSON.stringify(settings),
  };
  child = local
    ? spawn("./pog-poller", [], { cwd: root, env })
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
          "--cap-drop",
          "ALL",
          "--dns",
          "127.0.0.1",
          "-e",
          "INFRAWRENCH_POLLER_APP_ENV",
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
  checkProbe(1);
  assert.equal((await fetch(base + "/api/health")).status, 404);
  assert.equal((await sql`SELECT id FROM workflow_runs WHERE organization_id=${name}`).length, 0);
  await sql`UPDATE replica_session_owners SET heartbeat_at=now()-interval '2 minutes' WHERE owner_address=${name}`;
  await waitUntil(async () => (await health()) === 200, "lease takeover");
  checkProbe(0);
  assert.match(logs, /"runtime":"rust"/);
  await waitUntil(() => requests > 0, "first workflow");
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
  await waitUntil(() => logs.includes("[poller] stopping"), "shutdown");
  finish();
  const [code] = await Promise.race([exited, delay(25000, [-1], { ref: false })]);
  assert.equal(code, 0);
  assert.equal(requests, 1);
  assert.equal(fetched.size, 250);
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
    /tick failed|uncaught error|API listening|Maximum call stack size exceeded|bind message supplies|incorrect number of (?:bindings|parameters)|invalid input syntax for type integer|too many simultaneous host calls/i,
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
  finish();
  proxy.close();
  proxy.closeAllConnections();
  await sql.end({ timeout: 1 });
}
