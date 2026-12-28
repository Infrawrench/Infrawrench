// Exercise the actual native worker protocol without granting it a database,
// cloud credentials or a real egress proxy.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

const [binary] = process.argv.slice(2);
assert.ok(binary);
const env = { PATH: "/usr/bin:/bin" };
const secret = "private-test-value";
const refused = {
  "metric.get": "",
  "carbon.estimate": "",
  "kv.get": "Access refused",
  fetch: "",
  log: "",
  output: "",
};

async function run(source, handle = () => assert.fail("Unexpected host call")) {
  const child = spawn(binary, ["--workflow"], { env, timeout: 30000, killSignal: "SIGKILL" });
  const closed = once(child, "close");
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  const lines = createInterface({ input: child.stdout });
  const logs = [];
  const seen = new Set();
  try {
    send({ do: "workflow", source, refused, event: { kind: "cron" }, secrets: { API: secret } });
    for await (const line of lines) {
      assert.ok(!line.includes(secret), "Secret in worker response");
      const message = JSON.parse(line);
      if (message.done) return { ...message.done, emitted: logs };
      if (message.failed) return { failed: message.failed };
      if (message.log) {
        logs.push(message.log);
        continue;
      }
      const { ask, target, method, args } = message;
      assert.equal(typeof ask, "string");
      assert.equal(target, "infra");
      assert.ok(!seen.has(ask));
      seen.add(ask);
      if (method === "listPlugins") send({ answer: ask, value: [] });
      else if (method === "listMetrics") send({ answer: ask, value: {} });
      else
        handle({
          method,
          args,
          answer: (value) => send({ answer: ask, value }),
          reject: (error) => send({ answer: ask, error }),
          stop: () => send({ stop: true }),
        });
    }
    assert.fail("Worker exited without a result");
  } finally {
    lines.close();
    child.kill();
    await closed;
  }
}

// Reply to simultaneous calls in reverse order.
const pending = [];
const good = await run(
  `const n: number = 42;
  console.log("redact ${secret}");
  const metrics = await Promise.all(["a","b"].map(key => __host("metric.get", JSON.stringify({key}))));
  const carbon = await infra.carbon.estimate({windowDays: 7});
  await infra.output([n, ...metrics, carbon.value, typeof process.env.DATABASE_URL, "${secret}"]);`,
  ({ method, args, answer }) => {
    if (method === "carbonEstimate") {
      assert.deepEqual(args, [7]);
      return answer({ value: 17 });
    }
    assert.equal(method, "getMetric");
    pending.push(() => answer(args[0] === "a" ? 1 : 2));
    if (pending.length === 2) pending.reverse().forEach((send) => send());
  },
);
assert.equal(good.status, "success", good.error?.message);
assert.deepEqual(good.output, [42, "1", "2", 17, "undefined", "[REDACTED]"]);
assert.equal(good.emitted[0].message, "redact [REDACTED]");
assert.deepEqual(good.logs, good.emitted);
for (const time of [good.startedAt, good.finishedAt, good.durationMs, good.logs[0].at]) {
  assert.ok(Number.isSafeInteger(time), "Expected integer milliseconds");
}

// A burst must queue inside the guest. Hold replies briefly, then return
// each batch in reverse order to catch missing calls or mismatched IDs.
const batch = [];
let peak = 0;
let total = 0;
const burst = await run(
  `const values = await Promise.all(Array.from({length: 384}, (_, i) =>
    __host("metric.get", JSON.stringify({key: String(i)}))));
  await infra.output(values.map(Number));`,
  ({ method, args, answer }) => {
    assert.equal(method, "getMetric");
    total++;
    batch.push(() => answer(Number(args[0])));
    peak = Math.max(peak, batch.length);
    if (batch.length === 1)
      setTimeout(
        () =>
          batch
            .splice(0)
            .reverse()
            .forEach((send) => send()),
        30,
      );
  },
);
assert.equal(burst.status, "success", burst.error?.message);
assert.deepEqual(
  burst.output,
  Array.from({ length: 384 }, (_, i) => i),
);
assert.equal(total, 384);
assert.ok(peak > 1 && peak <= 64, "Unexpected concurrency: " + peak);

// A thrown error must reach the scheduler even when no host call answers.
const saturated = await run(
  `for (let i = 0; i < 256; i++) void __host("metric.get", "{}");
   console.log("busy");
   throw new Error("failed while busy");`,
  () => {},
);
assert.equal(saturated.status, "failure");
assert.equal(saturated.error.message, "failed while busy");
assert.equal(saturated.emitted[0].message, "busy");

// console.* and infra.output are often called without awaiting the result.
const logged = await run(
  `for (let i = 0; i < 256; i++) console.log(String(i));
   infra.output(1);
   infra.output(2);`,
);
assert.equal(logged.status, "success", logged.error?.message);
assert.deepEqual(
  logged.logs.map((entry) => entry.message),
  Array.from({ length: 256 }, (_, i) => String(i)),
);
assert.deepEqual(logged.logs, logged.emitted);
assert.equal(logged.output, 2);

const fetched = await run(
  'const res = await fetch("https://example.invalid/", { timeoutMs: 60000 }); await infra.output(await res.text());',
  ({ method, args: [req], answer }) => {
    assert.equal(method, "fetch");
    assert.equal(req.url, "https://example.invalid/");
    assert.equal(req.method, "GET");
    assert.equal(req.timeoutMs, 60000);
    assert.equal(req.maxBytes, 5 * 1024 * 1024);
    answer({
      status: 200,
      statusText: "OK",
      url: req.url,
      headers: {},
      redirected: false,
      bodyBase64: "NDI=",
    });
  },
);
assert.equal(fetched.output, "42");

// Even promises that settle immediately take space in a large Promise.all.
// Over-budget attempts must reject locally without reaching the host.
let fetches = 0;
const wide = await run(
  `const failures = [];
   let ok = 0;
   async function probe(i) {
     if (i >= 54000) return;
     const start = Date.now();
     try {
       const response = await fetch("https://example.invalid/", {method: "GET", headers: {}});
       if (response.ok) ok++;
     } catch (error) {
       if (!error.message.includes("maximum of 250 fetch() calls")) throw error;
       failures.push(Date.now() - start);
     }
   }
   const tasks = Array.from({length: 180000}, (_, i) => probe(i));
   await Promise.all(tasks);
   await infra.output([tasks.length, ok, failures.length]);`,
  ({ method, answer }) => {
    assert.equal(method, "fetch");
    assert.ok(++fetches <= 250);
    answer({ status: 200, url: "https://example.invalid/", headers: {}, bodyBase64: "" });
  },
);
assert.equal(wide.status, "success", wide.error?.message);
assert.deepEqual(wide.output, [180000, 250, 53750]);
assert.equal(fetches, 250);

for (const [source, why] of [
  ['await __host("kv.get", "{}")', /Access refused/],
  ['await __host("unknown", "{}")', /Unknown workflow operation/],
  [
    'await fetch("https://example.invalid/", {headers: {"proxy-authorization": "no"}})',
    /proxy-authorization/,
  ],
]) {
  const result = await run(source);
  assert.equal(result.status, "failure");
  assert.match(result.error.message, why);
}
const failed = await run('await __host("metric.get", "{}")', ({ reject }) => reject("Unavailable"));
assert.equal(failed.status, "failure");
assert.match(failed.error.message, /Unavailable/);
const stopped = await run('void __host("metric.get", "{}"); while (true) {}', ({ stop }) => stop());
assert.equal(stopped.failed, "Workflow stopped");

// Startup fails closed, including accidental inheritance of parent secrets.
for (const [args, settings] of [
  [[], { INFRAWRENCH_POLLER_APP_ENV: "{" + secret }],
  [[], { INFRAWRENCH_POLLER_APP_ENV: JSON.stringify({ DATABASE_URL: secret }) }],
  [["--workflow"], { DATABASE_URL: secret }],
  [["--workflow"], { INFRAWRENCH_POLLER_APP_ENV: secret }],
]) {
  const result = spawnSync(binary, args, {
    env: { ...env, ...settings },
    timeout: 5000,
    encoding: "utf8",
  });
  assert.ifError(result.error);
  assert.ok(result.status !== 0);
  assert.ok(!(result.stdout + result.stderr).includes(secret));
}
console.log("Verified native workflow calls, permissions, redaction, isolation and cancellation.");
