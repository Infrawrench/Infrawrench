const assert = require("node:assert/strict");

// This fixture only handles the isolated green organization. Every status
// update is local to this suite and credentials never enter a GET response.
module.exports = () => {
  const base = "/api/org/green";
  const data = structuredClone(require("./issues.json"));
  const tools = require("./tools.json");
  const installation = {
    ...data["/github-issues"].installations[0],
    contents: "read",
    checks: "write",
    pullRequests: "read",
    manageUrl: "https://example.invalid/manage",
    suspended: false,
  };
  const link = {
    id: "link",
    sourceKind: "cost_anomaly",
    sourceId: "weekly-spend",
    issueUrl: "https://example.invalid/ops/1",
    createdAt: "2026-12-01T07:00:00Z",
    assignee: "Casey",
    statusCategory: "in_progress",
    status: "In review",
  };
  const now = "2026-12-15T10:00:00Z";
  Object.assign(data, {
    "/jira": { integration: null },
    "/linear": { integration: null },
    "/jira/links": [{ ...link, issueKey: "OPS-1" }],
    "/linear/links": [{ ...link, issueIdentifier: "ENG-7" }],
    "/github-issues/links": [
      {
        ...link,
        repo: "example/checkout",
        issueNumber: 8,
        autoFiled: true,
        pullRequestNumber: 21,
        pullRequestUrl: "https://example.invalid/pr/21",
      },
    ],
    "/github-issues": {
      appConfigured: true,
      installations: [installation],
      webhookConfigured: true,
      settings: {
        enabled: false,
        defaultRepo: null,
        labels: [],
        assignees: [],
        routes: [],
        resolveAction: "comment",
        iacSources: [],
        pullRequestsEnabled: false,
        acknowledgeOnDone: false,
        updatedAt: now,
      },
    },
    "/cost-centres": tools["/cost-centres"],
    "/iac/states": { states: [...tools["/iac/states"].states, tools["/iac/states"].states[0]] },
    "/pr-checks": { appConfigured: true, installations: [installation], repositories: [] },
    "/pr-checks/runs": [],
  });
  const writes = [];
  const reads = [];
  const failures = new Map();
  let blocked;
  let release;
  const hold = (path) => {
    blocked = path;
  };
  const resume = () => {
    release?.();
    release = undefined;
    blocked = undefined;
  };
  const fail = (method, path, message) => failures.set(method + " " + path, message);
  async function route(req) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith(base + "/")) return;
    const path = url.pathname.slice(base.length);
    const method = req.method;
    if (
      !/^\/(jira|linear|github-issues|github\/repos|cost-centres|iac\/states|pr-checks)(\/|$)/.test(
        path,
      )
    )
      return;
    const body = ["GET", "DELETE"].includes(method) ? null : await req.json().catch(() => null);
    if (method === "GET") reads.push(path);
    else writes.push({ method, path, body });
    const failure = failures.get(method + " " + path);
    if (failure) {
      failures.delete(method + " " + path);
      return Response.json({ error: failure }, { status: 503 });
    }
    if (path === blocked) {
      blocked = undefined;
      await new Promise((resolve) => {
        release = resolve;
      });
    }
    if (method === "GET") {
      if (path === "/pr-checks/runs") assert.equal(url.searchParams.get("limit"), "25");
      if (
        ["/github-issues/labels", "/github-issues/assignees", "/github-issues/branches"].includes(
          path,
        )
      ) {
        const repo = url.searchParams.get("repo");
        const id = data["/github/repos"].repos.find(
          (item) => item.fullName === repo,
        )?.installationId;
        assert.equal(url.searchParams.get("installationId"), String(id));
        if (path.endsWith("/branches"))
          return Response.json(
            repo === "review/catalog" ? ["stable", "release"] : ["main", "release"],
          );
      }
      if (Object.hasOwn(data, path)) return Response.json(data[path]);
    }
    if (path === "/jira/verify")
      return Response.json({ ok: true, displayName: "", accountId: "Ops reviewer" });
    if (path === "/linear/verify")
      return Response.json({ ok: true, id: "eng", name: "", email: "engineer@example.invalid" });
    if (path === "/jira" || path === "/linear") {
      if (method === "DELETE") {
        data[path] = { integration: null };
        return new Response(null, { status: 204 });
      }
      assert.equal(method, "PUT");
      const { apiKey, apiToken, ...fields } = body;
      const hint = path === "/jira" ? { tokenHint: "…1234" } : { keyHint: "…9876" };
      const integration = { ...data[path].integration, ...fields, ...hint, updatedAt: now };
      data[path] = { integration };
      return Response.json(integration);
    }
    if (path === "/linear/webhook/url")
      return Response.json({ url: "https://example.invalid/webhooks/linear" });
    if (path.endsWith("/webhook")) {
      const provider = path.split("/")[1];
      const config = data["/" + provider].integration;
      if (method === "DELETE") {
        config.webhook = null;
        return new Response(null, { status: 204 });
      }
      const manual = provider === "jira" || body.mode === "manual";
      const webhook = {
        mode: manual ? "manual" : "registered",
        url: "https://example.invalid/webhooks/" + provider,
        lastDeliveryAt: null,
      };
      config.webhook = webhook;
      return Response.json(
        provider === "jira"
          ? { webhook, secret: "synthetic-once", fallbackReason: "Needs a Jira admin" }
          : { webhook },
      );
    }
    if (path.endsWith("/links/refresh")) {
      const links = data[path.slice(0, -"/refresh".length)];
      links[0].status = "Released";
      return Response.json({ checked: 1, changed: 1 });
    }
    if (path === "/github-issues/settings") {
      const ids = (rows, prefix) => rows.map((row, i) => ({ id: prefix + i, ...row }));
      const settings = {
        ...body,
        routes: ids(body.routes, "r"),
        iacSources: ids(body.iacSources, "s"),
        updatedAt: now,
      };
      data["/github-issues"].settings = settings;
      return Response.json(settings);
    }
    if (path === "/pr-checks/preview") {
      return Response.json({
        title: "Review deployment",
        conclusion: "neutral",
        report: {
          changes: [
            {
              address: "aws_instance.prod",
              monthlyDelta: -12.5,
              currency: "USD",
              blastRadius: { headline: "2 dependent services" },
              warnings: [{ message: "Missing owner tag", severity: "warning" }],
            },
            { address: "aws_instance.dev", monthlyDelta: null, currency: "USD", warnings: [] },
          ],
          notes: ["One file skipped"],
        },
      });
    }
    if (path.startsWith("/pr-checks/repositories")) {
      const status = data["/pr-checks"];
      if (method === "DELETE") {
        status.repositories = status.repositories.filter((item) => !path.endsWith("/" + item.id));
        data["/pr-checks/runs"] = [];
        return new Response(null, { status: 204 });
      }
      const item = { ...body, id: "checkout", createdAt: now, updatedAt: now };
      status.repositories = [item];
      data["/pr-checks/runs"] = [
        {
          id: "posted",
          repo: item.repo,
          pullNumber: 21,
          pullTitle: "Update infrastructure",
          status: "complete",
          conclusion: "neutral",
          createdAt: now,
          checkRunUrl: "https://example.invalid/check/21",
          pullUrl: "https://example.invalid/pull/21",
          report: { totals: { currency: "USD", monthlyDelta: 30.25, partial: true } },
        },
      ];
      return Response.json(item);
    }
    return Response.json(
      { error: "Tracker fixture does not handle " + method + " " + path },
      { status: 404 },
    );
  }
  return { route, writes, reads, fail, hold, resume, pending: () => Boolean(release) };
};
