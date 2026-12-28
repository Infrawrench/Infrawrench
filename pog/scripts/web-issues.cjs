const assert = require("node:assert/strict");

module.exports = (enabled) => {
  const fixtures = structuredClone(require("./issues.json"));
  const tools = require("./tools.json");
  const [first, second, third] = tools["/posture"].findings;
  const writes = [];
  const reads = [];
  let testing = false;
  let denied = true;
  let permission = true;
  let wrongLink = true;
  let pause = "";
  let resume;
  let failedRead = "";
  async function route(req) {
    if (!enabled) return;
    const root = "/api/org/green";
    const url = new URL(req.url);
    if (!url.pathname.startsWith(root + "/")) return;
    const path = url.pathname.slice(root.length);
    // The workspace preloads connection state. Pickers belong exclusively to this replay.
    if (!testing && !/^\/(jira|linear|github-issues)(\/links)?$/.test(path)) return;
    if (testing && pause === req.method + " " + path) {
      pause = "";
      await new Promise((resolve) => {
        resume = resolve;
      });
    }
    if (req.method === "GET") {
      if (testing) reads.push(path + url.search);
      if (testing && path === failedRead) {
        failedRead = "";
        return Response.json({ error: "Unavailable picker" }, { status: 502 });
      }
      if (Object.hasOwn(fixtures, path)) return Response.json(fixtures[path]);
      if (testing && ["/posture", "/leaked-secrets"].includes(path))
        return Response.json(tools[path]);
      return;
    }
    if (!testing || !path.endsWith("/issues")) return;
    const body = await req.json();
    writes.push({ path, body });
    if (denied) {
      denied = false;
      return Response.json({ error: "Tracker unavailable" }, { status: 503 });
    }
    const link = { sourceKind: body.sourceKind, sourceId: body.sourceId };
    if (path === "/jira/issues")
      return Response.json({
        link: {
          ...link,
          issueKey: "SEC-123",
          issueUrl: "https://example.invalid/sec/123",
          status: "In review",
          statusCategory: "in_progress",
        },
      });
    if (path === "/linear/issues") {
      const sourceId = wrongLink ? "obsolete" : body.sourceId;
      wrongLink = false;
      return Response.json({
        link: {
          ...link,
          sourceId,
          issueIdentifier: "ENG-17",
          issueUrl: "https://example.invalid/eng/17",
          statusCategory: "todo",
          assignee: "Avery",
        },
      });
    }
    if (path === "/github-issues/issues") {
      if (permission) {
        permission = false;
        return Response.json(
          {
            code: "github_permission_required",
            error: "Permission denied",
            installationId: 17,
            permissions: ["issues"],
            accountLogin: "example",
            manageUrl: "https://example.invalid/installations/17",
          },
          { status: 409 },
        );
      }
      return Response.json({
        link: {
          ...link,
          issueUrl: "https://example.invalid/72",
          issueNumber: 72,
          repo: body.repo.fullName,
          state: "open",
          status: "Awaiting review",
          statusCategory: "in_progress",
        },
      });
    }
    return Response.json({ error: "Unexpected issue destination" }, { status: 404 });
  }
  async function replay(evaluate, waitFor) {
    const { click, button, ready } = require("./web-cards.cjs")(evaluate, waitFor);
    const { check, press, field, run, wait, delay } = require("./ui-replay.cjs")(
      evaluate,
      "issues",
    );
    const value = (id) => run((id) => document.getElementById(id)?.value, id);
    const disabled = (label) => evaluate(button(label) + ".disabled");
    const block = (key) => {
      pause = key;
      resume = undefined;
    };
    const paused = () => wait("Pending " + pause, () => !!resume);
    const unlock = () => {
      resume?.();
      resume = undefined;
    };
    const source = (finding) => ({
      sourceKind: "posture_finding",
      sourceId: finding.resourceId + ":" + finding.ruleId,
    });
    const escape = () =>
      run(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
    const choose = async (id, label) => {
      await press(id);
      await field(id + "-query", label);
      await wait("Option " + label, () =>
        run(
          (id, label) =>
            [...document.querySelectorAll("#" + id + "-list [role=option]")].some(
              (row) => row.textContent.trim() === label,
            ),
          id,
          label,
        ),
      );
      await run(
        (id) =>
          document
            .getElementById(id + "-query")
            .dispatchEvent(
              new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
            ),
        id,
      );
      await delay(100);
      await press(id);
    };
    testing = true;
    try {
      if (!(await evaluate("!!" + button("Posture")))) await click("Security");
      await click("Posture");
      await require("./issues-replay.cjs")(evaluate);
      assert.equal(writes.length, 0, "Preview and cancellation must be read only");
      assert.deepEqual(
        await run(() =>
          [...document.querySelectorAll('[aria-label="Leak status"] [role=tab]')].map((tab) =>
            tab.getAttribute("aria-label"),
          ),
        ),
        ["Open (1)", "Rotated (0)", "Dismissed (0)", "Resolved upstream (0)"],
      );
      assert.deepEqual(
        await run(() =>
          [...document.querySelectorAll('[role=table][aria-label$=" findings"]')].map((table) => [
            table.getAttribute("aria-label"),
            ...[...table.querySelectorAll("[role=row]")].map((row) =>
              row.getAttribute("aria-label"),
            ),
          ]),
        ),
        [
          ["Critical findings", "Public bucket on Web assets"],
          ["High findings", "World-open ingress on Web ingress", "Unencrypted storage on Database"],
        ],
      );

      await press("File an issue");
      await press("Linear");
      await ready("issue-team", "team-1");
      await field("Title", "Cancelled draft");
      await escape();
      await check("escape", "File an issue", "Create issue");
      assert.equal(writes.length, 0);
      await press("File an issue");
      block("GET /jira/projects/OPS/issue-types");
      await press("Jira");
      await paused();
      await ready("issue-project", "OPS");
      assert.equal(await disabled("Create issue"), true);
      assert.equal(await value("issue-summary"), "Posture finding: Public bucket: Web assets");
      await field("Project", "SEC");
      await ready("issue-type", "task");
      unlock();
      await delay(150);
      assert.equal(
        await value("issue-type"),
        "task",
        "A stale issue-type response overwrote the active project",
      );
      await field("Summary", "  ");
      assert.equal(await disabled("Create issue"), true);
      await field("Summary", "Review public bucket");
      await field("Description", "A local test finding.");
      await press("Create issue");
      await check("failed", "Tracker unavailable");
      assert.equal(await value("issue-summary"), "Review public bucket");
      block("POST /jira/issues");
      await press("Create issue");
      await paused();
      assert.equal(await disabled("Cancel"), true);
      assert.equal(await disabled("Filing…"), true);
      await escape();
      assert.equal(await value("issue-body"), "A local test finding.");
      unlock();
      await check("linked", "SEC-123", "Tracker unavailable");
      await check("status", "In review", "Create issue");
      assert.deepEqual(
        writes,
        Array(2).fill({
          path: "/jira/issues",
          body: {
            ...source(first),
            projectKey: "SEC",
            issueTypeId: "task",
            summary: "Review public bucket",
            description: "A local test finding.",
            labels: ["infrawrench", "posture-finding"],
          },
        }),
      );

      await press("File an issue");
      failedRead = "/linear/teams";
      await press("Linear");
      await check("teams-failed", "Unavailable picker");
      assert.equal(await disabled("Create issue"), true);
      await press("Jira");
      await ready("issue-type", "bug");
      await press("Linear");
      await ready("issue-team", "team-1");
      await field("Team", "");
      assert.equal(await disabled("Create issue"), true);
      await field("Team", "team-1");
      await field("Title", "Review ingress");
      await field("Description", "Local Linear test.");
      await press("Create issue");
      await check("wrong-link", "The tracker did not return a link for this finding.");
      assert.equal(await value("issue-summary"), "Review ingress");
      await press("Create issue");
      await check("linear", "ENG-17", "Create issue");
      await check("linear-status", "To do");
      assert.deepEqual(
        writes.slice(2),
        Array(2).fill({
          path: "/linear/issues",
          body: {
            ...source(second),
            teamId: "team-1",
            title: "Review ingress",
            description: "Local Linear test.",
          },
        }),
      );

      await press("File an issue");
      failedRead = "/github-issues/assignees";
      block("GET /github-issues/route");
      await press("GitHub");
      await paused();
      await ready("issue-repo", "");
      await field("Repository", "17:example/checkout");
      assert.equal(await disabled("Create issue"), true);
      unlock();
      await check("github-defaults", "posture-finding");
      await press("issue-assignees");
      await press("Retry");
      await check("assignees", "reviewer");
      await press("issue-assignees");
      await press("issue-labels");
      await check("extra-labels", "3 selected");
      assert.equal(
        await run(() =>
          [...document.querySelectorAll("#issue-labels-list [role=option]")].some((row) =>
            row.textContent.includes("posture-finding"),
          ),
        ),
        true,
      );
      await press("issue-labels");
      await choose("issue-labels", "security");
      await choose("issue-assignees", "reviewer");
      await press("Remove operations");
      await field("Title", "Review storage");
      await field("issue-body", "  ");
      await press("Create issue");
      await check("permissions", "Review permissions on GitHub");
      assert.equal(await disabled("Create issue"), true);
      assert.equal(await value("issue-summary"), "Review storage");
      const request = {
        path: "/github-issues/issues",
        body: {
          ...source(third),
          title: "Review storage",
          repo: { installationId: 17, fullName: "example/checkout" },
          details: [
            { label: "Resource", value: third.displayName },
            { label: "Type", value: third.resourceTypeName },
            { label: "Provider", value: third.pluginName },
            { label: "Account", value: third.accountName },
            { label: "Rule", value: third.ruleId },
            { label: "Severity", value: "High" },
            { label: "Category", value: third.category },
          ],
          labels: ["infrawrench", "posture-finding", "security"],
          assignees: ["demo", "reviewer"],
        },
      };
      assert.deepEqual(writes.at(-1), request);
      await field("Repository", "");
      assert.equal(await disabled("Create issue"), true);
      await field("Repository", "17:example/checkout");
      await check("restored", "File a GitHub issue", "Review permissions on GitHub");
      await field("issue-body", "A local GitHub test.");
      await press("Create issue");
      await check("github", "#72", "Create issue");
      await check("github-status", "Awaiting review", "File an issue");
      assert.deepEqual(writes.at(-1), {
        path: request.path,
        body: { ...request.body, note: "A local GitHub test." },
      });
      assert.equal(writes.length, 6);
      for (const field of ["labels", "assignees"])
        assert.ok(
          reads.includes("/github-issues/" + field + "?installationId=17&repo=example%2Fcheckout"),
        );
      await click("Home");
      console.log(
        "Browser issue destinations, preview, stale selectors, cancellation, retries, permissions and linked statuses passed",
      );
    } finally {
      unlock();
      testing = false;
      enabled = false;
    }
  }
  return { route, replay };
};
