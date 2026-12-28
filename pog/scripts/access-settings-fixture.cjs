const assert = require("node:assert/strict");

// One in-memory organization, scoped to web-session.cjs's intercepted origin.
module.exports = function accessSettingsFixture() {
  const root = "/api/org/green";
  const reads = [];
  const writes = [];
  const errors = new Map();
  let blocked, release;
  const hold = (uri) => {
    blocked = uri;
  };
  const resume = () => {
    release?.();
    release = undefined;
    blocked = undefined;
  };
  const fail = (key, problem) => errors.set(key, problem);
  const stamp = "2026-12-01T10:00:00Z";
  const pins = [
    {
      id: "pin/example",
      host: "build.example.invalid",
      port: 2222,
      fingerprint: "SHA256:FixtureOnly",
      createdAt: stamp,
    },
  ];
  const bastions = [
    {
      id: "route/example",
      name: "Test gateway",
      tokenPrefix: "example",
      connected: true,
      accountCount: 3,
      agentVersion: "1.2.3",
      lastSeenAt: stamp,
    },
  ];
  const recordings = [
    {
      id: "tape/example",
      username: "ops",
      host: "build.example.invalid",
      userName: "Casey",
      status: "complete",
      startedAt: stamp,
      outputBytes: 1536,
      durationMs: 12000,
      cols: 80,
      rows: 24,
      hopCount: 2,
      hasInput: false,
    },
  ];
  const policy = { enabled: false, captureInput: false, retentionDays: 30 };
  const cast = [
    JSON.stringify({ version: 2, width: 80, height: 24 }),
    JSON.stringify([0, "o", "Start\r\n"]),
    JSON.stringify([1, "m", "annotation"]),
    JSON.stringify([3, "r", "85x26"]),
    JSON.stringify([4, "o", "Build finished\r\n"]),
    JSON.stringify([12, "o", "End"]),
  ].join("\n");
  const audit = Array.from({ length: 26 }, (_, i) => ({
    id: "entry-" + i,
    action: i === 25 ? "member.invite" : "resource.sync",
    createdAt: stamp,
    entityType: i === 25 ? "member" : "resource",
    entityId: "id-" + i,
    apiKeyId: i === 0 ? "deleted/key" : i === 1 ? "metrics" : null,
    apiKeyName: i === 1 ? "Release metrics" : null,
    apiKeyPrefix: i === 1 ? "example" : null,
    userName: i === 0 ? "Casey" : null,
  }));
  async function route(req) {
    const { pathname, search, searchParams: params } = new URL(req.url);
    if (!pathname.startsWith(root + "/")) return;
    const path = pathname.slice(root.length);
    if (!/^\/(api-keys|audit-logs|bastions|ssh-host-keys|session-recordings)(\/|$)/.test(path))
      return;
    const method = req.method;
    const body = ["POST", "PUT"].includes(method) ? await req.json() : null;
    if (method === "GET") reads.push(path + search);
    else writes.push({ method, path, body });
    const key = method + " " + path;
    if (method === "GET" && path + search === blocked) {
      blocked = undefined;
      await new Promise((resolve) => {
        release = resolve;
      });
    }
    if (errors.has(key)) {
      const error = errors.get(key);
      errors.delete(key);
      return Response.json({ error }, { status: 503 });
    }
    switch (key) {
      case "GET /api-keys":
        return Response.json([{ id: "metrics", name: "Release metrics", prefix: "example" }]);
      case "GET /audit-logs": {
        assert.equal(params.get("pageSize"), "25");
        const start = (Number(params.get("page")) - 1) * 25;
        const rows = audit.filter(
          (e) =>
            (!params.has("entityType") || params.get("entityType") === e.entityType) &&
            (!params.has("apiKeyId") || params.get("apiKeyId") === e.apiKeyId),
        );
        return Response.json({ entries: rows.slice(start, start + 25), total: rows.length });
      }
      case "GET /ssh-host-keys":
        return Response.json({ pins });
      case "DELETE /ssh-host-keys/pin%2Fexample":
        pins.length = 0;
        return Response.json({ ok: true });
      case "GET /bastions":
        return Response.json(bastions);
      case "POST /bastions": {
        const row = {
          id: "new/route",
          name: body.name,
          tokenPrefix: "iwb_fixture",
          status: "pending",
          accountCount: 0,
        };
        bastions.unshift(row);
        return Response.json({ ...row, token: "iwb_fixture_only" });
      }
      case "DELETE /bastions/new%2Froute":
        bastions.shift();
        return Response.json({ ok: true });
      case "GET /session-recordings":
        return Response.json(
          recordings.filter((row) => !params.has("status") || params.get("status") === row.status),
        );
      case "DELETE /session-recordings/tape%2Fexample":
        recordings.length = 0;
        return Response.json({ ok: true });
      case "GET /session-recordings/tape%2Fexample/cast":
        return new Response(cast, { headers: { "Content-Type": "text/plain" } });
      case "PUT /session-recordings/settings":
        Object.assign(policy, body);
      // fall through
      case "GET /session-recordings/settings":
        return Response.json({
          ...policy,
          usage: {
            recordingCount: recordings.length,
            storedBytes: recordings.length * 512,
            capturedBytes: recordings.length * 1536,
            oldestStartedAt: recordings.length ? stamp : null,
          },
        });
    }
    return Response.json({ error: "Unexpected fixture request " + key }, { status: 400 });
  }
  return { route, fail, reads, writes, hold, resume, pending: () => !!release };
};
