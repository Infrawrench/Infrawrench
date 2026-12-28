const assert = require("node:assert/strict");
const fixture = require("./tools.json");

module.exports = () => {
  let active = false,
    deny = true;
  const probes = structuredClone(fixture["/probes"].probes);
  const writes = [],
    ranges = [];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.slice("/api/org/green".length);
    if (path === "/status-pages") return Response.json(fixture[path]);
    if (!path.startsWith("/probes")) return;
    if (req.method === "GET") {
      if (path.endsWith("/metrics"))
        ranges.push(
          Number(url.searchParams.get("endMs")) - Number(url.searchParams.get("startMs")),
        );
      return Response.json(path === "/probes" ? { probes } : fixture[path]);
    }
    const body = await req.text(),
      data = body ? JSON.parse(body) : null;
    writes.push({ method: req.method, path, data });
    if (path === "/probes" && req.method === "POST") {
      if (deny) {
        deny = false;
        return Response.json({ error: "Probe limit reached" }, { status: 409 });
      }
      const row = { ...probes[1], ...data, id: "new-" + writes.length };
      probes.push(row);
      return Response.json(row);
    }
    if (path === "/probes/edge" && req.method === "PUT")
      return Response.json(Object.assign(probes[0], data));
    if (path === "/probes/edge" && req.method === "DELETE") {
      probes.shift();
      return new Response(null, { status: 204 });
    }
    return Response.json({ error: "Unexpected mutation" }, { status: 400 });
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { field, press, check } = require("./ui-replay.cjs")(evaluate, "probes");
    active = true;
    if (!(await evaluate(`!!${button("Probes")}`))) await click("Observability");
    await click("Probes");
    await require("./probes-replay.cjs")(evaluate, async (state) => {
      if (state.endsWith("-declare")) {
        await ready("declare-title", "Ingress is down");
        await ready("declare-summary", "HTTP 503");
      }
    });
    assert.deepEqual(ranges, [86400000]);
    assert.equal(writes.length, 0);
    await ready("probe-name", "Object store");
    await field("probe-interval", "5");
    await check("bounds", "Use an interval");
    await field("probe-interval", "120");
    await field("probe-method", "HEAD");
    await press("Create probe");
    await check("retry", "Probe limit reached");
    assert.deepEqual(writes.at(-1).data, {
      name: "Object store",
      url: "https://store.example.test/",
      method: "HEAD",
      intervalSeconds: 120,
      timeoutMs: 10000,
      failureThreshold: 3,
      resourceId: "storage",
      outputKey: "endpoint",
    });
    await field("probe-url", "https://other.example.test");
    await press("Create probe");
    await check("new", "https://other.example.test/");
    assert.equal(writes.at(-1).data.resourceId, undefined);
    assert.equal(writes.at(-1).data.outputKey, undefined);
    await press("Ingress", true);
    await wait(
      'document.querySelector(`[aria-label*="latency sparkline"]`)!==null',
      "Collapsed sparkline missing",
    );
    await press("Disable");
    await check("disabled", "Enable", "Declare incident");
    assert.deepEqual(writes.at(-1), {
      path: "/probes/edge",
      method: "PUT",
      data: { enabled: false },
    });
    await press("Enable");
    await check("enabled", "Declare incident");
    await press("Edit");
    await ready("probe-method", "GET");
    await field("probe-method", "OPTIONS");
    await field("probe-threshold", "1");
    await check("singular", "1 consecutive failure raises an alert.");
    await press("Save changes");
    await check("edited", "OPTIONS https://api.example.test/health");
    assert.equal(writes.at(-1).data.failureThreshold, 1);
    await press("Website", true);
    await check("no samples", "No latency samples");
    const count = writes.length;
    await press("Delete");
    await press("Cancel");
    assert.equal(writes.length, count);
    await press("Delete");
    await press("Delete");
    await check("deleted", "Website", "Ingress");
    assert.equal(writes.at(-1).method, "DELETE");
    active = false;
    console.log(
      "Browser probes, latency, source attribution, recovery, interval bounds, editing and deletion passed",
    );
  }
  return { route, replay };
};
