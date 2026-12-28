const assert = require("node:assert/strict");
const fixture = require("./tools.json");

module.exports = () => {
  let active = false,
    deny = true,
    freeze = null;
  const { slos } = structuredClone(fixture["/slos"]);
  const writes = [];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.slice("/api/org/green".length);
    if (path === "/starred/slo/availability") {
      writes.push({ path, method: req.method });
      return Response.json({
        ok: true,
        item: { id: "availability", kind: "slo", name: "Checkout availability" },
      });
    }
    if (!path.startsWith("/slos")) return;
    const id = path.split("/")[2],
      slo = slos.find((s) => s.id === id);
    const fail = (error) => Response.json({ error }, { status: 409 });
    if (req.method === "GET") {
      if (path === "/slos") return Response.json({ slos });
      if (path === "/slos/sources") return Response.json(fixture[path]);
      if (!slo) return fail("Missing objective");
      return Response.json({ slo, buckets: fixture[path]?.buckets ?? [], activeFreeze: freeze });
    }
    const raw = await req.text(),
      data = raw ? JSON.parse(raw) : null;
    writes.push({ path, method: req.method, data });
    if (path === "/slos" && req.method === "POST") {
      const added = { ...fixture["/slos/duration"].slo, ...data, id: "fresh" };
      slos.push(added);
      return Response.json(added);
    }
    if (path === "/slos/availability/freeze" && req.method === "POST") {
      if (deny) {
        deny = false;
        return fail("Freeze limit reached");
      }
      freeze = { id: "freeze", name: "Deployment hold", endsAt: null };
      return Response.json(freeze);
    }
    if (slo && req.method === "PUT") {
      Object.assign(slo, data);
      slo.probeName =
        fixture["/slos/sources"].probes.find((p) => p.id === slo.probeId)?.name ?? null;
      return Response.json(slo);
    }
    if (slo && req.method === "DELETE") {
      slos.splice(slos.indexOf(slo), 1);
      return new Response(null, { status: 204 });
    }
    return fail("Unexpected mutation");
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { field, press, check, run } = require("./ui-replay.cjs")(evaluate, "slos");
    active = true;
    if (!(await evaluate(`!!${button("SLOs")}`))) await click("Observability");
    await click("SLOs");
    await require("./slos-replay.cjs")(evaluate, async (state) => {
      if (state.endsWith("-latency")) await ready("slo-name", "Ingress");
      if (state.endsWith("-edit")) await ready("slo-target", "99.9");
      if (state.endsWith("-detail")) await check("stat", "10000 minutes measured");
    });
    assert.equal(writes.length, 0);
    await press("Create SLO");
    await check("threshold", "The threshold must be a number");
    await field("Threshold", "10.1");
    await field("slo-target", "100");
    await press("Create SLO");
    await check("target", "The target must be between");
    await field("slo-target", "99.5");
    await field("Rolling window", "7");
    await check("budget", "bad minutes per 7 days");
    assert.equal(writes.length, 0);
    await field("Alert on burn rate", "");
    await press("Create SLO");
    await check("saved", "Alerts are off", "Create SLO");
    assert.deepEqual(writes.at(-1), {
      method: "POST",
      path: "/slos",
      data: {
        name: "Ingress",
        description: null,
        enabled: true,
        alertsEnabled: false,
        suggestFreeze: true,
        sliKind: "metric_threshold",
        threshold: 10.1,
        metricKey: "Latency",
        resourceId: "primary",
        comparator: "<",
        probeId: null,
        latencyThresholdMs: null,
        windowDays: 7,
        targetPercent: 99.5,
      },
    });
    await press("Disable");
    await check("disabled", "Disabled");
    assert.deepEqual(writes.at(-1), {
      method: "PUT",
      path: "/slos/fresh",
      data: { enabled: false },
    });
    await press("Edit");
    await field("Measure", "probe_latency");
    await field("Probe", "edge");
    await field("slo-latency", "180");
    await field("Name", "Response time");
    await press("Save");
    await check("edited", "within 180 ms", "Edit SLO");
    assert.equal(writes.at(-1).data.metricKey, null);
    assert.equal(writes.at(-1).data.resourceId, null);
    assert.equal(writes.at(-1).data.enabled, false);
    await press("Delete");
    await press("Cancel");
    assert.equal(writes.length, 3);
    await press("Delete");
    await press("Delete");
    await check("removed", "New SLO", "Response time");
    assert.equal(writes.at(-1).method, "DELETE");
    await press("Checkout availability", true);
    await check("exhaustion", "Start a change freeze");
    await press("Star Checkout availability");
    await wait(
      "!!document.querySelector('[aria-label=\"Unstar Checkout availability\"]:not([disabled])')",
      "saved star",
    );
    await press("Unstar Checkout availability");
    await press("Start a change freeze");
    await field("Duration", "none");
    await field("slo-freeze-reason", " Restore first ");
    await press("Start freeze");
    await check("denied", "Freeze limit reached");
    await ready("slo-freeze-duration", "none");
    await press("Start freeze");
    await check("frozen", "Change freeze in effect: Deployment hold", "Start a change freeze");
    assert.deepEqual(writes.at(-1), {
      method: "POST",
      path: "/slos/availability/freeze",
      data: { reason: "Restore first", durationHours: null },
    });
    active = false;
    console.log(
      "Browser SLO budgets, sources, recovery, chart detail, stars and change freeze passed",
    );
  }
  return { route, replay };
};
