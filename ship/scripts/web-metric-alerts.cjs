const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const fixture = require("./tools.json");

module.exports = () => {
  let active = false,
    deny = true;
  const rules = structuredClone(fixture["/metric-alerts"]);
  const writes = [],
    reads = [];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.slice("/api/org/green".length);
    if (path === "/status-pages") return Response.json(fixture[path]);
    if (!path.startsWith("/metric-alerts")) return;
    if (req.method === "GET") {
      reads.push(path + url.search);
      if (path.endsWith("selector-preview")) {
        const tag = url.searchParams.get("tagValue");
        if (tag === "slow") await delay(1150);
        if (tag && tag !== "search")
          return Response.json({
            matchingResourceCount: 1,
            sampleResourceNames: [tag + " preview"],
          });
      }
      return Response.json(path === "/metric-alerts" ? rules : fixture[path]);
    }
    const body = await req.text(),
      data = body ? JSON.parse(body) : null;
    writes.push({ method: req.method, path, data });
    if (path === "/metric-alerts" && req.method === "POST") {
      if (deny) {
        deny = false;
        return Response.json({ error: "Rule limit reached" }, { status: 409 });
      }
      const row = { ...rules[1], ...data, id: "new" };
      rules.push(row);
      return Response.json(row);
    }
    if (path === "/metric-alerts/cpu" && req.method === "PUT")
      return Response.json(Object.assign(rules[0], data));
    if (path === "/metric-alerts/cpu" && req.method === "DELETE") {
      rules.shift();
      return new Response(null, { status: 204 });
    }
    return Response.json({ error: "Unexpected mutation" }, { status: 400 });
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { field, press, check, run } = require("./ui-replay.cjs")(evaluate, "metric-alerts");
    active = true;
    if (!(await evaluate(`!!${button("Alerts")}`))) await click("Observability");
    await click("Alerts");
    await require("./metric-alerts-replay.cjs")(evaluate, async (state) => {
      if (state.endsWith("-incident")) {
        await ready("declare-title", "High CPU firing on Search index");
        await ready("declare-summary", 'Metric alert "High CPU" fired at 95.77.');
      }
    });
    assert.ok(reads.includes("/metric-alerts/events?limit=50"));
    assert.ok(reads.includes("/metric-alerts/metric-keys?pluginId=cloud&resourceTypeId=vm"));
    await field("Provider", "");
    assert.equal(await run(() => document.getElementById("metric-type").value), "");
    assert.ok(await run(() => document.getElementById("metric-type").disabled));
    await field("Tag key", "team");
    await field("Tag value", "slow");
    await delay(410);
    await field("Tag value", "R&D");
    await check("fresh", "1 resource right now: R&D preview");
    await delay(950);
    await check("late", "R&D preview", "slow preview");
    assert.ok(reads.includes("/metric-alerts/selector-preview?tagKey=team&tagValue=R%26D"));
    await field("Threshold", "");
    await press("Save");
    await check("invalid", "Enter a numeric threshold");
    assert.equal(writes.length, 0);
    await field("Name", " Reporting ");
    await field("Threshold", "75.25");
    await field("Condition", "<=");
    await field("For (minutes)", "1");
    await field("Enabled", "");
    await press("Save");
    await check("rejected", "Rule limit reached");
    await ready("metric-name", " Reporting ");
    await press("Save");
    await check("created", "Reporting", "Metric alert rule");
    assert.deepEqual(writes.at(-1), {
      path: "/metric-alerts",
      method: "POST",
      data: {
        name: "Reporting",
        pluginId: null,
        resourceTypeId: null,
        metricKey: "CPU",
        comparator: "<=",
        threshold: 75.25,
        forMinutes: 5,
        cooldownMinutes: 60,
        tagKey: "team",
        tagValue: "R&D",
        enabled: false,
      },
    });
    await press("Disable");
    await check("disabled", "Enable", "Disable");
    assert.equal(writes.at(-1).data.enabled, false);
    assert.equal(writes.at(-1).data.threshold, 91.5);
    assert.equal(writes.at(-1).data.firingCount, undefined);
    await press("Edit");
    await field("Name", "Storage");
    await field("Tag key", "");
    await press("Save");
    await check("updated", "Storage", "Metric alert rule");
    assert.equal(writes.at(-1).data.tagValue, null);
    await press("Delete");
    await press("Cancel");
    assert.equal(writes.length, 4);
    await press("Delete");
    await press("Delete");
    await check("deleted", "Reporting", "Storage");
    assert.deepEqual(writes.at(-1), { path: "/metric-alerts/cpu", method: "DELETE", data: null });
    active = false;
    console.log(
      "Browser metric alert editor, preview races, incident seed, validation and CRUD passed",
    );
  }
  return { route, replay };
};
