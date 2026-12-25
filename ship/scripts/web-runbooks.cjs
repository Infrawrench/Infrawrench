const assert = require("node:assert/strict");
module.exports = () => {
  const data = structuredClone(require("./tools.json"));
  const { runbooks } = data["/runbooks"],
    { runs } = data["/runbooks/runs"];
  const writes = [];
  let active = false,
    fail = true;
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/runbooks")) return;
    const path = url.pathname.slice("/api/org/green".length);
    if (req.method === "GET") return Response.json(data[path]);
    const raw = await req.text(),
      body = raw ? JSON.parse(raw) : null;
    writes.push({ method: req.method, path, body });
    if (path.endsWith("/close")) {
      const run = runs.find((r) => path.includes("/" + r.id + "/"));
      return Response.json(Object.assign(run, body));
    }
    if (path.includes("/steps/")) {
      if (fail) {
        fail = false;
        return Response.json({ error: "Run changed" }, { status: 409 });
      }
      const run = runs.find((r) => path.includes("/" + r.id + "/"));
      const step = run.steps.find((s) => s.stepId === path.split("/").at(-1));
      Object.assign(step, body);
      return Response.json(run);
    }
    if (path.endsWith("/runs")) {
      runs.unshift({ ...runs[0], id: "new", runbookName: "Started checklist", status: "running" });
      return Response.json(runs[0]);
    }
    if (req.method === "DELETE") {
      runbooks.shift();
      return new Response(null, { status: 204 });
    }
    if (req.method === "PATCH") return Response.json(Object.assign(runbooks[0], body));
    runbooks.push({ ...body, id: "extra", runCount: 0 });
    return Response.json(runbooks.at(-1));
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, check } = require("./ui-replay.cjs")(evaluate, "runbooks");
    active = true;
    if (!(await evaluate(`!!${button("Runbooks")}`))) await click("Incident response");
    await click("Runbooks");
    await require("./runbooks-replay.cjs")(evaluate, async (key) => {
      if (key.endsWith("-order")) await ready("step-title-1", "Promote the standby");
    });
    assert.equal(writes.length, 0);
    await field("Note (optional)", "  Retry next Friday ");
    await press("Failed");
    await check("conflict", "Run changed");
    await press("Failed");
    await check("saved", "Retry next Friday", "Run changed");
    assert.deepEqual(writes.at(-1), {
      method: "PATCH",
      path: "/runbooks/runs/" + runs[0].id + "/steps/check",
      body: { status: "failed", note: "Retry next Friday" },
    });
    await field("Note (optional)", "  ");
    await press("Skipped");
    await check("skip", "1 skipped");
    assert.deepEqual(writes.at(-1).body, { status: "skipped" });
    assert.equal(runs[0].steps[0].note, "Retry next Friday");
    await press("Complete");
    await check("complete", "Last drill", "Complete\nAbandon");
    assert.deepEqual(writes.at(-1).body, { status: "completed", summary: null });
    await press("Runbooks (2)");
    await press("Edit");
    await press("Move step down");
    await field("Workflow", "synced");
    await field("Name", "Updated checklist");
    await press("Save");
    await check("edit", "Updated checklist", "Offer this runbook");
    assert.equal(writes.at(-1).method, "PATCH");
    assert.deepEqual(writes.at(-1).body.resourceTypeIds, ["database"]);
    assert.deepEqual(
      writes.at(-1).body.steps.map((s) => s.id),
      ["restore", "check"],
    );
    assert.equal(writes.at(-1).body.steps[0].workflowId, "synced");
    await press("New runbook");
    await field("Name", "Safety checklist");
    await press("Add step");
    await field("What to do", "Read the guide");
    await field("Step kind", "link");
    await field("https://", "http://invalid.test/");
    await press("Save");
    await check("link", "https");
    assert.equal(writes.at(-1).method, "PATCH");
    await field("https://", "https://example.org/guide");
    await press("Save");
    await check("add", "Safety checklist", "Offer this runbook");
    assert.deepEqual(writes.at(-1).body.steps, [
      { kind: "link", title: "Read the guide", body: "", url: "https://example.org/guide" },
    ]);
    await press("Run");
    await check("live", "Started checklist");
    assert.equal(writes.at(-1).path, "/runbooks/" + runbooks[0].id + "/runs");
    await press("Abandon");
    await check("end", "Abandoned");
    await press("Runbooks (3)");
    await press("Delete");
    await check("delete", "Runbooks (2)", "Updated checklist");
    assert.equal(writes.at(-1).method, "DELETE");
    active = false;
    console.log(
      "Browser runbook editor, history, workflow links, step identity, notes and transitions passed",
    );
  }
  return { route, replay };
};
