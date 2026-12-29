const { openPage } = require("./browser-fixture.cjs");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

// Only this window's in-memory protocol handles HTTPS. No network, account or
// authentication cookies from the developer's browser are used.
module.exports = async function checkSession(browser, dist, only) {
  const origin = "https://app.infrawrench.com";
  const logout =
    "https://auth-api.infrawrench.com/user_management/sessions/logout?session_id=session_test";
  const calls = [];
  const suiteNames = [
    // Exercise filing before tracker settings disconnects the synthetic integrations.
    "profile",
    "team",
    "hosting",
    "freezes",
    "currency",
    "account-detail",
    "account-new",
    "oauth",
    "issues",
    "tracker-settings",
    "notifications",
    "ai-attribution",
    "organization-settings",
    "access-settings",
    "cost-visibility",
    "spend",
    "findings",
    "info",
    "costreports",
    "chat-models",
    "canvases",
    "invoices",
    "catalog",
    "heartbeats",
    "incidents",
    "probes",
    "status-pages",
    "metric-alerts",
    "slos",
    "query-monitors",
    "wallboard",
    "logs",
    "runbooks",
    "calendar",
    "changes",
    "moment",
    "iac",
    "quotas",
    "dns",
    "posture",
    "expiring",
    "vulnerabilities",
    "compliance",
    "access-review",
    "jit-access",
    "offboarding",
    "backups",
    "delivery",
    "environment-diff",
    "tag-policy",
    "policies",
    "forge",
    "environments",
    "env-files",
    "ci",
    "agents",
    "terminal",
    "keys",
    "efficiency",
    "widgets",
  ];
  // Reproduce interactions between related screens without resetting the
  // organization, mounted tabs or pending requests between replays.
  const selected = new Set(only ? only.split(",") : []);
  const requested = (name) => !selected.size || selected.has(name);
  const available = new Set([
    ...suiteNames,
    "reports",
    "migration",
    "services",
    "resource",
    "fanout",
    "dashboard",
  ]);
  for (const name of selected) {
    if (!available.has(name)) throw new Error("Unknown web suite " + name);
  }
  const suites = suiteNames.map((name) => ({
    name,
    ...require("./web-" + name + ".cjs")(requested(name)),
  }));
  const reports = require("./web-reports.cjs")();
  const migration = require("./web-migration.cjs")();
  const services = require("./web-services.cjs")();
  const fanout = require("./web-fanout.cjs")();
  const resources = require("./web-resource.cjs")();
  const dashboard = require("./web-dashboard.cjs")();
  const issues = [];
  let release;
  const page = await openPage(browser, issues, async (req) => {
    const { origin: target, pathname } = new URL(req.url);
    if (req.url === logout && req.method === "GET" && !req.headers.has("authorization")) {
      return new Response("<!doctype html><body>Signed out</body>", {
        headers: { "content-type": "text/html" },
      });
    }
    if (["https://hedgehogs.infrawrench.com", "https://us-assets.i.posthog.com"].includes(target)) {
      if (pathname.endsWith(".js"))
        return new Response("", { headers: { "content-type": "text/javascript" } });
      return Response.json(
        {},
        { headers: { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "*" } },
      );
    }
    if (target === origin && pathname === "/favicon.ico")
      return new Response(null, { status: 204 });
    if (target !== origin || req.headers.has("authorization")) {
      issues.push("Unexpected transport for " + pathname);
      return Response.json({}, { status: 400 });
    }
    const appRoute = pathname === "/" || pathname.startsWith("/org/");
    if (
      appRoute ||
      pathname === "/main.js" ||
      pathname === "/pog-terminal.html" ||
      /^\/pog-(?:worker-\d+|chunk-[a-z0-9]+)\.js$/i.test(pathname)
    ) {
      if (pathname.includes("worker")) calls.push(pathname);
      const file = appRoute ? "index.html" : pathname.slice(1);
      let content = fs.readFileSync(path.join(dist, "web", file));
      if (file.startsWith("pog-worker-") && content.includes("ssh:open")) {
        content = require("./web-terminal.cjs").gateway + "\n" + content.toString("utf8");
      }
      return new Response(content, {
        headers: { "Content-Type": file.endsWith("html") ? "text/html" : "text/javascript" },
      });
    }
    const key = req.method + " " + pathname;
    calls.push(key);
    if (key === "GET /api/auth/me")
      return Response.json({ userId: "test-user", email: "test@example.org" });
    if (key === "GET /api/auth/orgs")
      return Response.json([
        { id: "blue", displayName: "Blue Org", role: "owner" },
        { id: "green", displayName: "Green Org", role: "admin" },
      ]);
    if (key === "POST /api/auth/sign-out") return Response.json({ ok: true, logoutUrl: logout });
    if (req.method === "GET" && key.endsWith("/products"))
      return Response.json({ disabled: pathname.includes("/blue/") ? ["costs"] : [] });
    if (key.endsWith("/team/me")) return Response.json({ permissions: ["*"] });
    if (key === "GET /api/org/blue/dashboards") {
      await new Promise((resolve) => {
        release = resolve;
      });
      return Response.json([{ id: "stale", name: "Stale Dashboard", isDefault: true }]);
    }
    if (key === "GET /api/org/green/workflows")
      return Response.json([
        {
          id: "synced",
          name: "Account sync",
          enabled: true,
          source: "infra.log(42)",
          trigger: { kind: "manual" },
          metricDefs: [{ key: "count", label: "Count", type: "number" }],
        },
      ]);
    // Exercise a response that arrives after the user's first keystrokes.
    if (key === "GET /api/org/green/workflows/synced/typings") {
      await new Promise((r) => setTimeout(r, 600));
      return Response.json({
        dts: "declare const infra:{log:(arg:unknown)=>void; metrics:InfraMetrics; output:(value:any)=>Promise<void>};",
      });
    }
    const fanoutReply = await fanout.route(req);
    if (fanoutReply) return fanoutReply;
    if (
      key === "GET /api/org/green/ssh-keys" &&
      calls.includes("GET /api/org/green/ssh-fanout/targets")
    )
      return Response.json(require("./tools.json")["/ssh-keys"]);
    for (const suite of [...suites, reports, migration, services, resources, dashboard]) {
      const reply = await suite.route(req);
      if (reply) return reply;
    }
    return Response.json([]);
  });
  const debug = await page.context().newCDPSession(page);
  const evaluate = (code) => page.evaluate(code);
  const wait = async (code, label) => {
    for (let i = 0; i < 150; i++) {
      if (await evaluate(code)) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw Error(
      label +
        " " +
        JSON.stringify({
          calls: calls.slice(-12),
          issues: issues.slice(0, 4),
          page: await evaluate("document.body.innerText.slice(0,340)"),
          editor: await evaluate(
            'Array.from(document.querySelectorAll("textarea")).map(el=>[el.id,el.value.slice(-30),el.selectionStart,el.getAttribute("aria-controls"),el.getAttribute("aria-invalid"),el===document.activeElement])',
          ),
        }),
    );
  };
  const click = async (label) => {
    const selector = `Array.from(document.querySelectorAll("button")).find(el=>el.innerText.trim().startsWith(${JSON.stringify(label)}))`;
    await wait(`!!${selector}`, "Missing " + label);
    await evaluate(`${selector}.click()`);
  };
  try {
    await page.goto(origin + "/");
    await debug.send("Emulation.setFocusEmulationEnabled", { enabled: true });

    await wait('document.body.innerText.includes("Blue Org")', "Cookie session did not restore");
    // Exercise the consent UI when enabled. The fixed banner can cover the
    // controls on compact viewports during the following pointer replays.
    const consent = page.getByRole("region", { name: "Cookie preferences" });
    if (await consent.isVisible()) {
      await consent.getByRole("button", { name: "Decline", exact: true }).click();
      await consent.waitFor({ state: "hidden" });
    }
    assert.equal(calls.filter((x) => x === "GET /api/auth/me").length, 1);
    for (let i = 0; i < 75 && !release; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(release, "Dashboard loading did not begin");
    await click("Blue Org");
    await Promise.all([
      page.waitForURL((url) => url.pathname.startsWith("/org/green"), { timeout: 10000 }),
      click("Green Org"),
    ]);

    await wait('document.body.innerText.includes("Green Dashboard")', "Switch failed");
    assert.equal(calls.filter((x) => x === "GET /api/auth/me").length, 2);
    release();
    await wait('location.pathname === "/org/green/home"', "Wrong organization in the URL");
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(await evaluate('document.body.innerText.includes("Stale Dashboard")'), false);
    assert.equal(await evaluate('document.body.innerText.includes("Green Dashboard")'), true);
    for (const suite of suites) {
      if (requested(suite.name)) await suite.replay(evaluate, wait, debug, page);
    }
    if (requested("dashboard")) await dashboard.replay(evaluate, wait);
    if (requested("resource")) {
      if (
        !(await evaluate(
          'Array.from(document.querySelectorAll("button")).some(el=>el.innerText.trim()==="Graph")',
        ))
      )
        await click("Infrastructure");
      await click("Graph");
      await require("./graph-replay.cjs")(evaluate);
      console.log(
        "Browser graph selection, Escape, filtering, grouping and resource navigation passed",
      );
      await resources.replay(evaluate, wait, calls, page, debug);
    }
    if (requested("fanout")) {
      if (
        !(await evaluate(
          'Array.from(document.querySelectorAll("button")).some(el=>el.innerText.trim()==="Fan-out")',
        ))
      )
        await click("Infrastructure");
      await click("Fan-out");
      await fanout.replay(evaluate);
    }
    if (requested("services")) {
      if (
        !(await evaluate(
          'Array.from(document.querySelectorAll("button")).some(el=>el.innerText.trim()==="Services")',
        ))
      )
        await click("Infrastructure");
      await click("Services");
      await services.replay(evaluate);
    }
    if (requested("reports")) {
      if (
        !(await evaluate(
          'Array.from(document.querySelectorAll("button")).some(el=>el.innerText.trim()==="Resource reports")',
        ))
      )
        await click("Infrastructure");
      await click("Resource reports");
      await reports.replay(evaluate);
    }
    if (requested("migration")) {
      if (
        !(await evaluate(
          'Array.from(document.querySelectorAll("button")).some(el=>el.innerText.trim()==="Migration estimates")',
        ))
      )
        await click("Costs");
      await click("Migration estimates");
      await migration.replay(evaluate, async (key, shift = false) => {
        const windowsVirtualKeyCode = { Tab: 9, Escape: 27 }[key];
        for (const type of ["keyDown", "keyUp"])
          await debug.send("Input.dispatchKeyEvent", {
            type,
            key,
            code: key,
            windowsVirtualKeyCode,
            modifiers: shift ? 8 : 0,
          });
      });
    }
    await Promise.all([
      page.waitForURL((url) => url.pathname.startsWith("/org/green"), { timeout: 10000 }),
      click("Green Org"),
    ]);

    await Promise.all([page.waitForURL(logout, { timeout: 10000 }), click("Sign out")]);
    await wait(
      'document.body?.innerText === "Signed out"',
      "Sign out did not leave the workspace for AuthKit",
    );
    assert.equal(page.url(), logout);
    assert.equal(calls.filter((x) => x === "POST /api/auth/sign-out").length, 1);
    assert.ok(!calls.includes("GET /api/auth/sign-in"));
    assert.deepEqual(issues, []);
    console.log("Browser cookie login, organization switch and sign-out passed");
  } catch (error) {
    console.error(
      "Failure near",
      calls.slice(-8),
      issues.slice(-6),
      await evaluate("document.body.innerText.slice(-480)"),
    );
    throw error;
  } finally {
    release?.();
    await page.context().close();
  }
};
