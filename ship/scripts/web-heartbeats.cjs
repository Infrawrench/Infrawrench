const assert = require("node:assert/strict");
const data = require("./tools.json");

module.exports = () => {
  let active = false,
    failList = true,
    failHistory = true,
    failEdit = true;
  const writes = [];
  const monitors = structuredClone(data["/heartbeats"].heartbeats);
  const error = (message) => Response.json({ error: message }, { status: 409 });
  async function route(req) {
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green(?=\/)/, "");
    if (active && path === "/status-pages") return Response.json(data[path]);
    if (!active || !path.startsWith("/heartbeats")) return;
    if (req.method === "GET") {
      if (path === "/heartbeats") {
        if (failList) {
          failList = false;
          return error("Temporary list failure");
        }
        return Response.json({ heartbeats: monitors });
      }
      if (path.endsWith("/pings") && failHistory) {
        failHistory = false;
        return error("Temporary history failure");
      }
      return data[path] ? Response.json(data[path]) : error("Unexpected request " + path);
    }
    const body = await req.text();
    writes.push({ method: req.method, path, body: body ? JSON.parse(body) : null });
    const patch = writes.at(-1).body;
    if (path === "/heartbeats/rollup/rotate-token") {
      monitors[0].pingUrl = "https://app.example.test/api/ping/new-test-url";
      return Response.json(monitors[0]);
    }
    if (path === "/heartbeats/rollup" && req.method === "PUT") {
      if (failEdit && patch.name) {
        failEdit = false;
        return error("Schedule changed, retry");
      }
      return Response.json(Object.assign(monitors[0], patch));
    }
    if (path === "/heartbeats/rollup" && req.method === "DELETE") {
      monitors.shift();
      return new Response(null, { status: 204 });
    }
    if (path === "/heartbeats" && req.method === "POST") {
      const row = {
        ...data[path].heartbeats[0],
        ...patch,
        id: "new-test",
        status: "new",
        lastPingAt: null,
        lastDurationMs: null,
      };
      monitors.push(row);
      return Response.json(row);
    }
    return error("Unexpected write " + path);
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, check, run } = require("./ui-replay.cjs")(evaluate, "heartbeats");
    active = true;
    if (!(await evaluate(`!!${button("Heartbeats")}`))) await click("Observability");
    await click("Heartbeats");
    await check("failure", "Temporary list failure");
    await press("Retry");
    await check("list", "Usage rollup", "synthetic");
    await press("Usage rollup", true);
    await check("history failure", "Failed to load pings");
    await press("Retry");
    await check("retried", "No rows available");
    await press("Usage rollup", true);
    await require("./heartbeats-replay.cjs")(evaluate);
    await check("preview", "Next runs");
    await ready("heartbeat-name", "nightly-backup");
    await field("heartbeat-timezone", "Unknown/Test");
    await check("bad timezone", "Unknown time zone");
    await field("heartbeat-timezone", "UTC");
    await check("ok", "Next runs");
    assert.equal(writes.length, 0);
    await press("Create heartbeat");
    await check("created", "Waiting for first ping");
    assert.deepEqual(writes.at(-1), {
      method: "POST",
      path: "/heartbeats",
      body: {
        name: "nightly-backup",
        resourceId: "backup",
        fieldKey: "schedule",
        scheduleKind: "cron",
        cronExpression: "0 1 * * *",
        timezone: "UTC",
        graceMinutes: 10,
      },
    });
    await press("Pause");
    await check("paused", "Resume");
    assert.deepEqual(writes.at(-1).body, { enabled: false });
    await press("Resume");
    await check("resumed", "Declare incident");
    assert.deepEqual(writes.at(-1).body, { enabled: true });
    await press("Edit");
    await ready("heartbeat-interval", "60");
    await field("heartbeat-interval", "61");
    await press("Save changes");
    await check("retry", "Schedule changed, retry");
    await press("Save changes");
    await check("edited", "Every 61 minutes");
    assert.deepEqual(writes.at(-1), {
      method: "PUT",
      path: "/heartbeats/rollup",
      body: {
        name: "Usage rollup",
        scheduleKind: "interval",
        intervalMinutes: 61,
        graceMinutes: 10,
      },
    });
    await run(() => {
      window.testClip = [];
      document.execCommand = (op) =>
        op === "copy" && !!window.testClip.push(document.activeElement.value);
    });
    try {
      await press("Copy ping URL");
      await press("Copy shell snippet");
      const copies = await evaluate("window.testClip");
      assert.equal(copies[0], monitors[0].pingUrl);
      assert.ok(copies[1].includes("/synthetic/start'"));
      assert.ok(copies[1].includes("/synthetic/fail'"));
    } finally {
      await run(() => {
        delete document.execCommand;
        delete window.testClip;
      });
    }
    const before = writes.length;
    await press("Replace URL");
    await press("Cancel");
    await press("Delete");
    await press("Cancel");
    assert.equal(writes.length, before);
    await press("Replace URL");
    await press("Replace URL");
    await check("rotated", "new-test-url", "synthetic");
    assert.equal(writes.at(-1).path, "/heartbeats/rollup/rotate-token");
    await press("Delete");
    await press("Delete");
    await check("deleted", "nightly-backup", "Usage rollup");
    assert.equal(writes.at(-1).method, "DELETE");
    await press("New heartbeat");
    await field("heartbeat-source", "__custom__");
    await field("heartbeat-name", "New custom job");
    await field("heartbeat-interval", "15");
    await press("Create heartbeat");
    await check("custom", "New custom job");
    assert.deepEqual(writes.at(-1).body, {
      name: "New custom job",
      scheduleKind: "interval",
      intervalMinutes: 15,
      graceMinutes: 10,
    });
    active = false;
    console.log(
      "Browser heartbeats, retry, schedules, history, copy, pause, rotate and delete passed",
    );
  }
  return { replay, route };
};
