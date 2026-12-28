const assert = require("node:assert/strict");

module.exports = () => {
  const data = structuredClone(require("./tools.json"));
  const writes = [],
    policies = data["/backups/policies"].policies;
  let active = false,
    denyRead = true,
    denyWrite = true;
  async function route(req) {
    const url = new URL(req.url),
      prefix = "/api/org/green";
    if (!active || !url.pathname.startsWith(prefix + "/backups")) return;
    const path = url.pathname.slice(prefix.length),
      method = req.method;
    if (method === "GET") {
      assert.ok(data[path], path);
      if (denyRead && path === "/backups/drills") {
        denyRead = false;
        return Response.json({ error: "No access to restore drills" }, { status: 403 });
      }
      return Response.json(data[path]);
    }
    const body = method === "DELETE" ? undefined : await req.json();
    writes.push({ method, path, body });
    if (denyWrite) {
      denyWrite = false;
      return Response.json({ error: "Recording a drill was denied" }, { status: 403 });
    }
    if (path === "/backups/drills") return Response.json({ ...body, id: "drill-1" });
    if (path === "/backups/policies") {
      const policy = { ...policies[0], ...body, id: "new" };
      policies.unshift(policy);
      return Response.json(policy);
    }
    assert.ok(path.startsWith("/backups/policies/"));
    const index = policies.findIndex((p) => p.id === path.split("/").at(-1));
    assert.ok(index >= 0);
    if (method === "DELETE") {
      policies.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    Object.assign(policies[index], body);
    return Response.json(policies[index]);
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { check, press, field, run } = require("./ui-replay.cjs")(evaluate, "backups");
    active = true;
    if (!(await evaluate("!!" + button("Backups")))) await click("Security");
    await click("Backups");
    await check("denied", "No access to restore drills");
    await press("Retry");
    await require("./backups-replay.cjs")(evaluate);
    assert.equal(writes.length, 0);
    await field("Restored from", "  db-163 ");
    await field("What you checked, or what went wrong", " No access ");
    await press("Save drill");
    await check("failure", "Recording a drill was denied");
    const { performedAt, ...payload } = writes.at(-1).body;
    assert.ok(Number.isFinite(Date.parse(performedAt)));
    assert.deepEqual(payload, {
      resourceId: "db",
      outcome: "blocked",
      rtoMinutes: null,
      restoredFrom: "db-163",
      notes: "No access",
    });
    await field("What happened", "verified");
    await field("Minutes to restore", "10081");
    await press("Save drill");
    await check("limit", "A drill taking more than a week");
    assert.equal(writes.length, 1);
    await field("Minutes to restore", "18");
    await press("Save drill");
    await check("drill", "A verified drill counts", "Save drill");
    assert.equal(writes.at(-1).body.rtoMinutes, 18);
    assert.equal(writes.at(-1).body.outcome, "verified");
    assert.equal(writes.at(-1).path, "/backups/drills");
    await press("Policies (2)");
    await press("Add a policy");
    await field("Name", "Snapshots");
    await field("Minimum retention (days)", "10");
    await field("Tag key (optional)", "env");
    await field("Tag value (optional)", "production");
    await press("Database");
    await press("Create policy");
    await check("created", "Policies (3)");
    assert.deepEqual(writes.at(-1), {
      method: "POST",
      path: "/backups/policies",
      body: {
        name: "Snapshots",
        minRetentionDays: 10,
        tagKey: "env",
        tagValue: "production",
        maxRpoHours: 24,
        resourceTypeIds: ["database"],
      },
    });
    await press("Edit");
    await field("Maximum RPO (hours)", "6");
    await press("Volume");
    await press("Save changes");
    await check("updated", "Database, Volume");
    assert.equal(writes.at(-1).body.maxRpoHours, 6);
    assert.equal(writes.at(-1).path, "/backups/policies/new");
    await press("Turn off");
    assert.deepEqual(writes.at(-1), {
      method: "PATCH",
      path: "/backups/policies/new",
      body: { enabled: false },
    });
    await press("Turn on");
    assert.deepEqual(writes.at(-1).body, { enabled: true });
    denyRead = true;
    await press("Delete");
    await check("stale", "showing the last loaded coverage");
    assert.equal(writes.at(-1).method, "DELETE");
    await press("Retry");
    await check("removed", "Policies (2)", "Snapshots");
    await press("Coverage (4)");
    await run(() => {
      const row = document.querySelector('[role=row][tabindex="0"]');
      row.focus();
      row.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
      );
    });
    await wait(
      "location.href.includes('/production/db?plugin=aws&type=database')",
      "Missing backup resource route",
    );
    active = false;
    console.log(
      "Browser backup coverage, keyboard navigation, policy CRUD, restore evidence, validation and retry passed",
    );
  }
  return { route, replay };
};
