const assert = require("node:assert/strict");
module.exports = () => {
  const data = structuredClone(require("./tools.json")),
    reads = [],
    writes = [];
  let active = false,
    reject = true,
    slow = false,
    denied = false,
    empty = false;
  async function route(req) {
    const url = new URL(req.url),
      prefix = "/api/org/green";
    if (!active || !url.pathname.startsWith(prefix + "/dora")) return;
    const path = url.pathname.slice(prefix.length),
      method = req.method;
    if (method === "PUT") {
      assert.equal(path, "/dora/settings");
      const body = await req.json();
      writes.push(body);
      if (reject) {
        reject = false;
        return Response.json({ error: "Delivery changes denied" }, { status: 403 });
      }
      return Response.json((data[path] = { ...data[path], ...body }));
    }
    assert.equal(method, "GET");
    assert.ok(data[path], path);
    const query = Object.fromEntries(url.searchParams);
    reads.push({ path, ...query });
    if (path === "/dora") {
      if (denied) {
        denied = false;
        return Response.json({ error: "Delivery metrics denied" }, { status: 403 });
      }
      const result = structuredClone(data[path]);
      if (slow && query.dimension === "owner") {
        await new Promise((resolve) => setTimeout(resolve, 570));
        result.eventCount = 0;
        result.summary.changeFailureRate.changes = 0;
      }
      if (empty) {
        result.eventCount = 0;
        result.summary.changeFailureRate.changes = 0;
      }
      return Response.json(result);
    }
    if (path === "/dora/changes" && query.failedOnly) {
      return Response.json({ ...data[path], changes: data[path].changes.filter((c) => c.failure) });
    }
    return Response.json(data[path]);
  }
  async function replay(evaluate, wait) {
    const { button, click } = require("./web-cards.cjs")(evaluate, wait);
    const { run, check, press, field, delay } = require("./ui-replay.cjs")(evaluate, "dora");
    active = true;
    if (!(await evaluate("!!" + button("CI")))) await click("Delivery");
    await run(() =>
      [...document.querySelectorAll("button")]
        .filter((b) => b.innerText === "Delivery")
        .at(-1)
        .click(),
    );
    await require("./delivery-replay.cjs")(evaluate);
    assert.equal(writes.length, 0);
    const reports = reads.filter((r) => r.path === "/dora");
    assert.ok(reports.some((r) => r.dimension === "repository" && !r.value));
    assert.ok(
      reports.some(
        (r) =>
          r.dimension === "repository" &&
          r.value === "web" &&
          r.groupBy === "owner" &&
          Date.parse(r.to) - Date.parse(r.from) === 7 * 86400000,
      ),
    );
    assert.ok(reports.some((r) => r.dimension === "environment" && r.value === "production"));
    assert.ok(reads.some((r) => r.path === "/dora/changes" && r.failedOnly === "true"));
    for (const r of reads.filter(
      (r) => r.path === "/dora/changes" || r.path === "/dora/restores",
    )) {
      assert.equal(r.groupBy, undefined);
      assert.ok(
        reports.some(
          (q) =>
            r.from === q.from &&
            r.to === q.to &&
            r.dimension === q.dimension &&
            r.value === q.value,
        ),
      );
    }
    const header = (label) =>
      run(
        (label) =>
          [...document.querySelector("#dora-range").parentElement.querySelectorAll("button")]
            .find((b) => b.innerText === label)
            .click(),
        label,
      );
    await header("Settings");
    await check("settings", "Production environments");
    await field("Production environments", "");
    await press("Save");
    await check("empty", "Name at least one production environment");
    await field("Production environments", " prod, Prod, live\nmain ");
    await field("Deploy pipelines", " *Release*, *release* ");
    await field("Failure window (hours)", "72");
    await field("Include a Delivery line in the weekly digest", false);
    await press("Save");
    await check("blocked", "Delivery changes denied");
    assert.deepEqual(writes, [
      {
        productionEnvironments: ["prod", "live", "main"],
        pipelinePatterns: ["*Release*"],
        failureWindowHours: 72,
        includeResourceChanges: false,
        countFailedDeploys: true,
        digestEnabled: false,
      },
    ]);
    await press("Save");
    await check("saved", "Incident resolved", "Production environments");
    assert.equal(writes.length, 2);
    const before = reads.length;
    await field("Scope", "repository");
    await delay(180);
    const slice = reads.slice(before);
    assert.deepEqual(slice.map((r) => r.path).sort(), ["/dora", "/dora/restores"]);
    assert.equal(slice[0].to, slice[1].to);
    slow = true;
    await field("Scope", "owner");
    await field("Scope", "environment");
    await delay(700);
    await check("stale", "Deployment frequency", "No deploys in this range yet.");
    denied = true;
    await header("Refresh");
    await check("denied", "Delivery metrics denied");
    empty = true;
    await press("Retry");
    await check("empty", "No deploys in this range yet.", "Delivery metrics denied");
    empty = false;
    await header("Refresh");
    await check("charts", "Deployment frequency");
    await wait(
      "document.querySelectorAll('[role=img][tabindex]').length>=3",
      "Missing interactive delivery charts",
    );
    active = false;
    console.log(
      "Browser delivery metrics, scopes, history requests, stale responses, settings and retry passed",
    );
  }
  return { route, replay };
};
