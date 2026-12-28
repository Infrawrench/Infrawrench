const assert = require("node:assert/strict");
const fixture = require("./tools.json");

module.exports = () => {
  let active = false,
    deny = true,
    denyDelete = true,
    orphaned = false;
  const monitors = structuredClone(fixture["/query-monitors"].monitors);
  const writes = [];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/query-monitors")) return;
    const path = url.pathname.slice("/api/org/green".length);
    const id = path.split("/")[2],
      monitor = monitors.find((m) => m.id === id);
    if (req.method === "GET") {
      if (path === "/query-monitors") return Response.json({ monitors });
      return Response.json(orphaned ? { accounts: [] } : fixture[path]);
    }
    const fail = (error) => Response.json({ error }, { status: 409 });
    const raw = await req.text(),
      data = raw ? JSON.parse(raw) : null;
    writes.push({ path, method: req.method, data });
    if (path === "/query-monitors/test") {
      if (!data.name)
        return Response.json({
          state: "unknown",
          value: null,
          durationMs: 9,
          error: "Could not compare",
          rows: [],
        });
      return Response.json(fixture["POST /query-monitors/test"]);
    }
    if (path === "/query-monitors" && req.method === "POST") {
      if (deny) {
        deny = false;
        return fail("Duplicate monitor");
      }
      const added = { ...monitors[0], ...data, id: "fresh" };
      monitors.push(added);
      return Response.json(added);
    }
    if (monitor && req.method === "PATCH") return Response.json(Object.assign(monitor, data));
    if (monitor && req.method === "DELETE") {
      if (denyDelete) {
        denyDelete = false;
        return fail("Busy monitor");
      }
      monitors.splice(monitors.indexOf(monitor), 1);
      return new Response(null, { status: 204 });
    }
    return fail("Unexpected mutation");
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, check, run } = require("./ui-replay.cjs")(evaluate, "query-monitors");
    active = true;
    if (!(await evaluate(`!!${button("Query monitors")}`))) await click("Observability");
    await click("Query monitors");
    await require("./query-monitors-replay.cjs")(evaluate, async (step) => {
      if (step.endsWith("-edit")) {
        await ready("query-target", "analytics/billing");
        const choices = await run(() =>
          Array.from(document.querySelectorAll("#query-target optgroup"), (g) => [
            g.label,
            g.children.length,
          ]),
        );
        assert.deepEqual(choices, [
          ["Warehouse", 2],
          ["Staging", 1],
        ]);
      }
    });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].data.resourceTypeId, "database");
    await press("Try it");
    await check("invalid", "Remove the extra statements");
    await press("Save");
    await check("name", "A name is required.");
    assert.equal(writes.length, 1);
    await field("query-target", "staging/");
    await field("query-sql", "SELECT 1");
    await press("Try it");
    await check("no value", "Could not compare");
    assert.equal(writes.at(-1).data.accountId, "staging");
    assert.equal(writes.at(-1).data.name, undefined);
    await field("Name", " Pending ");
    await field("query-target", "analytics/billing");
    await field("Measure", "rowCount");
    await field("Alert when", "lte");
    await field("Threshold", "10");
    await field("query-interval", "7");
    await field("query-streak", "2");
    await press("Save");
    await check("retry", "Duplicate monitor", "Could not compare");
    await ready("query-sql", "SELECT 1");
    await press("Save");
    await check("create", "Pending", "Try it");
    assert.deepEqual(writes.at(-1), {
      path: "/query-monitors",
      method: "POST",
      data: {
        name: "Pending",
        description: null,
        accountId: "analytics",
        resourceId: "billing",
        resourceTypeId: "database",
        sql: "SELECT 1",
        mode: "rowCount",
        operator: "lte",
        threshold: 10,
        intervalMinutes: 7,
        consecutiveBreaches: 2,
        enabled: true,
      },
    });
    await run(() =>
      Array.from(document.querySelectorAll("button"))
        .filter((b) => b.innerText === "Edit")[1]
        .click(),
    );
    await ready("query-target", "legacy/missing");
    await field("Name", "Archived");
    await press("Delete");
    await check("delete denied", "Busy monitor");
    await press("Save");
    await check("updated", "Archived", "Try it");
    assert.equal(writes.at(-1).path, "/query-monitors/archive");
    assert.equal(writes.at(-1).method, "PATCH");
    assert.equal(writes.at(-1).data.enabled, false);
    assert.equal(writes.at(-1).data.resourceId, "missing");
    orphaned = true;
    await press("Delete");
    await check("removed", "Connect a database account first", "Open orders");
    assert.deepEqual(writes.at(-1), {
      method: "DELETE",
      path: "/query-monitors/orders",
      data: null,
    });
    active = false;
    console.log(
      "Browser grouped accounts, query preview, warnings, orphan target, failed delete and CRUD passed",
    );
  }
  return { route, replay };
};
