const assert = require("node:assert/strict");

// Isolated fixture for web-session's green organization. All mutations are in memory.
module.exports = function organizationSettingsFixture() {
  const prefix = "/api/org/green";
  const members = [
    { id: "ada", displayName: "Ada Chen", email: "ada@example.invalid" },
    { id: "lee", displayName: null, email: "lee@example.invalid" },
  ];
  const person = { userId: "ada", name: "Ada Chen" };
  const shift = { ...person, startsAt: "2027-05-01T09:00:00Z", endsAt: "2027-05-08T09:00:00Z" };
  const settings = {
    inboundEnabled: true,
    webhookConfigured: false,
    webhookUrl: "https://example.invalid/events",
  };
  const request = {
    status: "pending",
    active: false,
    createdAt: "2026-12-15T09:00:00Z",
    expiresAt: "2027-01-01T10:00:00Z",
    permissions: ["resources:write"],
    durationMinutes: 120,
    userName: "Ada Chen",
  };
  const approvals = structuredClone(require("./organization.json")["/workflow-approvals"]);
  approvals.push({ ...approvals[0], id: "retry/1", title: "Check budget" });
  const records = {
    "/team/members": members,
    "/access-requests": [
      { ...request, id: "pending/1", reason: "Repair the staging database" },
      { ...request, id: "pending/2", reason: "Validate a customer restoration" },
      {
        ...request,
        id: "live",
        reason: "Read the incident trace",
        active: true,
        status: "approved",
        grantExpiresAt: shift.endsAt,
      },
      {
        ...request,
        id: "history",
        reason: "Past request",
        status: "denied",
        decidedByName: "Lee",
        decisionNote: "Duplicate",
      },
    ],
    "/access-requests/catalog": {
      minGrantMinutes: 30,
      maxGrantMinutes: 120,
      permissions: ["resources:read", "resources:write"],
      held: ["resources:read"],
    },
    "/workflow-approvals": approvals,
    "/on-call/now": {
      onCall: [
        {
          scheduleId: "ops/1",
          scheduleName: "Platform",
          enabled: true,
          shift: { ...shift, source: "override" },
          next: { email: members[1].email },
        },
      ],
    },
    "/on-call/schedules": {
      schedules: [
        {
          id: "ops/1",
          name: "Platform",
          timezone: "Europe/London",
          handoffTime: "09:00",
          rotationDays: 7,
          startDate: "2027-05-01",
          enabled: true,
          participants: [person],
        },
      ],
    },
    "/on-call/schedules/ops%2F1/shifts": { shifts: [shift] },
    "/on-call/overrides": { overrides: [] },
    "/paging-providers": {
      accounts: [
        {
          accountId: "demo/1",
          displayName: "Demo responder",
          settings,
          incidents: { label: "Incidents" },
          webhookMode: "manual",
          onCallSourceLabel: "Escalation",
        },
      ],
    },
    "/paging-providers/destinations": {
      accounts: [
        {
          accountId: "demo/1",
          onCallSources: [
            { id: "stale", name: "Stale" },
            { id: "ops/a", name: "Production" },
          ],
        },
      ],
    },
    "/paging-providers/events": {
      events: [
        {
          id: "test",
          accountId: "demo/1",
          title: "Page responder",
          pendingAction: "trigger",
          attempts: 3,
          updatedAt: shift.startsAt,
        },
      ],
    },
    "/paging-providers/demo%2F1/on-call/stale": { people: [{ name: "Stale responder" }] },
    "/paging-providers/demo%2F1/on-call/ops%2Fa": {
      people: [{ name: "Weekend responder", level: 2 }],
    },
  };
  const reads = [],
    writes = [];
  let release;
  let rejectAccess = true,
    rejectSecret = true;
  const fail = (error, status = 403) => Response.json({ error }, { status });
  async function route(req) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith(prefix + "/")) return;
    const path = url.pathname.slice(prefix.length);
    if (
      !/^\/(access-requests|workflow-approvals|credential-hygiene|on-call|paging-providers|team\/members)(\/|$)/.test(
        path,
      )
    )
      return;
    const method = req.method;
    if (method === "GET") {
      reads.push(path + url.search);
      if (path === "/credential-hygiene") {
        const days = Number(url.searchParams.get("windowDays"));
        assert.ok([30, 90, 180, 365].includes(days));
        if (days === 30) return fail("Audit report unavailable", 503);
        if (days === 365)
          return Response.json({
            windowDays: days,
            counts: { total: 0 },
            findings: [],
            permissionFindingsWithheld: true,
            auditHistoryDays: null,
          });
        return Response.json({
          windowDays: days,
          counts: { total: 3, high: 1, medium: 1, low: 1 },
          findings: [
            {
              id: "finding",
              severity: "high",
              title: "Review the " + days + "-day report",
              detail: "No use recorded",
              recommendation: "Review membership",
              entityType: "member",
            },
            {
              id: "api",
              severity: "medium",
              title: "Unused API key",
              detail: "No use recorded",
              recommendation: "Review API keys",
              entityType: "api-key",
            },
            {
              id: "ssh",
              severity: "low",
              title: "Unused SSH key",
              detail: "No references",
              recommendation: "Review SSH keys",
              entityType: "ssh-key",
            },
          ],
        });
      }
      if (path.endsWith("/stale"))
        await new Promise((resolve) => {
          release = resolve;
        });
      if (!records[path]) return fail("Unexpected fixture path " + path, 404);
      return Response.json(records[path]);
    }
    const body = await req.json().catch(() => null);
    writes.push({ method, path, body });
    if (path === "/access-requests") {
      if (rejectAccess) {
        rejectAccess = false;
        return fail("Request rejected");
      }
      records[path].push({ ...request, ...body, id: "own", userName: "You" });
    } else if (path.startsWith("/access-requests/")) {
      const rows = records["/access-requests"];
      const row = rows.find((x) => x.id === decodeURIComponent(path.split("/")[2]));
      if (!row) return fail("Request missing", 404);
      records["/access-requests"] = rows.filter((x) => x.id !== row.id);
    } else if (path.startsWith("/workflow-approvals/")) {
      const id = decodeURIComponent(path.split("/")[2]);
      records["/workflow-approvals"] = records["/workflow-approvals"].filter((x) => x.id !== id);
      if (id === "review-17") return fail("Already decided", 409);
    } else if (path === "/on-call/schedules" || path === "/on-call/schedules/ops%2F1") {
      const bucket = records["/on-call/schedules"];
      if (method === "DELETE") bucket.schedules = [];
      else {
        const row = {
          ...body,
          id: method === "POST" ? "second" : "ops/1",
          participants: body.participantUserIds.map((userId) => ({ userId })),
        };
        if (method === "POST") bucket.schedules.push(row);
        else bucket.schedules[0] = row;
      }
    } else if (path === "/on-call/overrides")
      records[path].overrides = [{ id: "cover/1", ...body, userName: "Weekend cover" }];
    else if (path === "/on-call/overrides/cover%2F1") records["/on-call/overrides"].overrides = [];
    else if (path === "/paging-providers/demo%2F1/settings") {
      if (body.webhookSecret && rejectSecret) {
        rejectSecret = false;
        return fail("Secret rejected");
      }
      settings.inboundEnabled = body.inboundEnabled;
      if ("webhookSecret" in body) settings.webhookConfigured = !!body.webhookSecret;
    } else if (path === "/paging-providers/demo%2F1/sync") return Response.json({ synced: 2 });
    else return fail("Unexpected fixture write " + path, 404);
    return Response.json({ ok: true });
  }
  return {
    route,
    reads,
    writes,
    pending: () => !!release,
    resume: () => {
      release?.();
      release = undefined;
    },
  };
};
