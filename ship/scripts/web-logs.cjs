const assert = require("node:assert/strict");
const fixture = require("./tools.json");

module.exports = () => {
  let active = false,
    deny = true,
    failed = false,
    extended = false;
  const queries = structuredClone(fixture["/log-workspaces"].queries);
  const writes = [],
    polls = [];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.slice("/api/org/green".length);
    const fail = (error) => Response.json({ error }, { status: 409 });
    if (path.endsWith("/logs") && req.method === "POST") {
      const data = await req.json();
      polls.push(data);
      if (failed) return fail("Temporary tail failure");
      const sample = fixture["POST " + path];
      if (!sample) return fail("Unknown source");
      if (data.container === "server")
        return Response.json({ ...sample, text: "Replacement container\n" });
      if (extended) return Response.json({ ...sample, text: sample.text + "New activity\n" });
      return Response.json(sample);
    }
    if (!path.startsWith("/log-workspaces")) return;
    if (req.method === "GET")
      return Response.json(path === "/log-workspaces" ? { queries } : fixture[path]);
    const raw = await req.text(),
      data = raw ? JSON.parse(raw) : null;
    writes.push({ method: req.method, path, data });
    if (req.method === "POST" && path === "/log-workspaces") {
      if (deny) {
        deny = false;
        return fail("Choose another name");
      }
      const row = { ...queries[0], id: "extra", ...data };
      queries.push(row);
      return Response.json(row);
    }
    if (path === "/log-workspaces/extra" && req.method === "PUT")
      return Response.json(Object.assign(queries[1], data));
    if (path === "/log-workspaces/extra" && req.method === "DELETE") {
      queries.pop();
      return new Response(null, { status: 204 });
    }
    return fail("Unexpected mutation");
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, check, run, delay } = require("./ui-replay.cjs")(evaluate, "logs");
    active = true;
    if (!(await evaluate(`!!${button("Logs")}`))) await click("Observability");
    await click("Logs");
    await require("./logs-replay.cjs")(evaluate, async (step) => {
      if (step.endsWith("-saved")) {
        await ready("logs-name", "Deployment warnings");
        await check("status", "No matches yet");
      }
    });
    assert.ok(
      polls.some(
        (p) => p.container === "agent" && p.resourceId === "job1" && p.parentResourceId === "prod",
      ),
    );
    assert.equal(writes.length, 0);
    await field("Query name", " Gateway ");
    await field("Search across all streams", "retrying");
    await field("Alert on match", "");
    await press("Save query");
    await check("reject", "Choose another name");
    await press("Save query");
    await check("created", "Save as new…");
    assert.deepEqual(writes.at(-1), {
      method: "POST",
      path: "/log-workspaces",
      data: {
        name: "Gateway",
        search: "retrying",
        alertEnabled: true,
        resources: [
          { accountId: "example", resourceId: "network", resourceTypeId: "vpc", pluginId: "aws" },
        ],
      },
    });
    await field("Alert on match", "");
    await field("Query name", "Copy");
    await press("Save");
    await ready("logs-query", "extra");
    assert.equal(writes.at(-1).method, "PUT");
    assert.equal(writes.at(-1).data.alertEnabled, false);
    await press("Delete");
    await check("deleted", "Save query", "Save as new…");
    assert.equal(writes.at(-1).method, "DELETE");
    await field("Add a log stream", "cluster:prod:job1");
    await field("Search across all streams", "");
    await check("added", "Indexer ready");
    await field("Container for Indexer", "server");
    await check("changed", "Replacement container", "Indexer ready");
    assert.equal(polls.at(-1).container, "server");
    await press("Remove Indexer");
    await field("Tail lines per stream", "1000");
    extended = true;
    await press("Clear");
    await check("cleared", "New activity");
    assert.equal(polls.at(-1).tailLines, 1000);
    const count = polls.length;
    await delay(3250);
    assert.equal(polls.length, count);
    failed = true;
    await press("Resume");
    await check("error", "Temporary tail failure");
    failed = false;
    await check("recovered", "New activity", "Temporary tail failure");
    const text = await run(() => document.body.innerText);
    assert.equal(text.split("Listening on port").length, 2);
    await press("Interleaved");
    await press("Gateway");
    await wait('location.pathname.includes("/resource/example/network")', "log resource click");
    active = false;
    console.log(
      "Browser log streams, queries, sidecars, pause, re-poll, container changes and resource navigation passed",
    );
  }
  return { route, replay };
};
