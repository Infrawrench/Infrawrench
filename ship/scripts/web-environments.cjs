const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
module.exports = () => {
  const data = structuredClone(require("./tools.json")),
    prefix = "/api/org/green";
  const templates = data["/environments/templates"].templates;
  const instances = data["/environments/instances"].instances;
  const base = "/environments/templates/" + templates[0].id;
  const made = [],
    removed = [],
    previewed = [],
    stamped = [],
    limits = [],
    estimates = [];
  let active = false,
    deny = true,
    stale = false,
    noPrice = false,
    freeze = true;
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith(prefix)) return;
    const path = url.pathname.slice(prefix.length);
    if (path === "/accounts") return Response.json(require("./environment-accounts.json"));
    if (!path.startsWith("/environments/")) return;
    if (req.method === "GET") {
      if (path === "/environments/instances" && deny) {
        deny = false;
        return Response.json({ error: "Unavailable" }, { status: 503 });
      }
      return Response.json(data[path]);
    }
    if (req.method === "DELETE") {
      const rows = path.startsWith("/environments/instances/") ? instances : templates;
      const idx = rows.findIndex((row) => path.endsWith("/" + row.id));
      assert.ok(idx >= 0);
      removed.push(rows.splice(idx, 1)[0].name);
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/teardown")) {
      const instance = instances.find((r) => path.endsWith("/" + r.id + "/teardown"));
      assert.ok(instance);
      if (freeze) {
        freeze = false;
        return Response.json({ error: "Changes frozen" }, { status: 409 });
      }
      instance.status = "deleted";
      return Response.json(instance);
    }
    const body = await req.json();
    if (path === "/environments/settings") {
      assert.equal(req.method, "PUT");
      limits.push(body);
      return Response.json((data[path] = body));
    }
    assert.equal(req.method, "POST");
    if (path === "/environments/capture") {
      previewed.push(body);
      return Response.json(data["POST " + path]);
    }
    if (path === "/environments/templates") {
      made.push(body);
      const row = { ...body, id: "new-template" };
      templates.push(row);
      return Response.json(row, { status: 201 });
    }
    if (path === base + "/estimate") {
      estimates.push(body);
      if (noPrice) return Response.json({ error: "Price unavailable" }, { status: 502 });
      const old = stale && body.parameters.copies === "3";
      if (old) await delay(900);
      return Response.json({ ...data["POST " + path], monthlyAmount: old ? 998 : 73 });
    }
    assert.equal(path, base + "/instantiate");
    stamped.push(body);
    const instance = {
      ...instances[0],
      id: "new",
      name: body.name,
      status: "creating",
      error: null,
    };
    instances.push(instance);
    return Response.json(instance, { status: 201 });
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { run, check, press, field, text } = require("./ui-replay.cjs")(evaluate, "environments");
    const disabled = (label) => evaluate(button(label) + ".disabled");
    active = true;
    if (!(await evaluate("!!" + button("Environments")))) await click("Delivery");
    await click("Environments");
    await check("load-error", "Failed to load environments");
    await press("Retry");
    await require("./environments-replay.cjs")(evaluate);
    assert.deepEqual(previewed[0], {
      accountId: require("./environment-accounts.json")[1].id,
      tagKey: "team",
      tagValue: "mobile",
    });
    assert.equal(made.length + stamped.length, 0);
    await press("Capture template");
    await press("Preview capture");
    await check("preview", "What should vary?");
    await field("Tag key (optional)", "env");
    assert.ok(!(await text()).includes("What should vary?"));
    await press("Preview capture");
    await check("preview", "What should vary?");
    await field("Size");
    await field("Staging stack", "  Team stack  ");
    await press("Save template");
    await check("saved", "Team stack", "Preview capture");
    assert.equal(made.length, 1);
    assert.equal(made[0].name, "Team stack");
    assert.deepEqual(
      made[0].parameters.map((p) => p.key),
      ["copies", "region"],
    );
    assert.deepEqual(made[0].members[1].fields, {
      network: { kind: "member-id", member: "network" },
      size: { kind: "literal", value: "small" },
      copies: { kind: "parameter", parameter: "copies" },
    });
    assert.ok(made[0].members.every((row) => !("fieldMeta" in row)));
    await press("Stamp out");
    await field("pr-482", "pr-600");
    await check("cost", "73.00/month");
    await field("Replicas", "");
    await check("required", 'Parameter "Replicas" is required.');
    assert.ok(await disabled("Create environment"));
    stale = true;
    await field("Replicas", "3");
    await delay(300);
    assert.ok(await disabled("Create environment"));
    await field("Replicas", "4");
    await check("changed", "73.00/month");
    await delay(850);
    assert.ok(!(await text()).includes("998"));
    assert.ok(estimates.some((b) => b.parameters.copies === "3"));
    noPrice = true;
    await field("Region", "west");
    await check("outage", "doesn't mean it's free");
    await field("Time to live in hours", "0");
    assert.ok(await disabled("Create environment"));
    await press("4 hours");
    await field("Note (optional)", "  Demo  ");
    await press("Create environment");
    await check("created", "pr-600", "Create environment");
    assert.deepEqual(stamped, [
      {
        name: "pr-600",
        parameters: { size: "small", copies: "4", region: "west" },
        ttlHours: 4,
        note: "Demo",
      },
    ]);
    await field("Maximum TTL (hours)", "23");
    assert.ok(await disabled("Save limits"));
    await field("Default TTL (hours)", "6");
    await press("Save limits");
    await check("saved-limits", "at most 23 hours and defaults to 6");
    assert.deepEqual(limits, [{ maxTtlHours: 23, defaultTtlHours: 6 }]);
    await press("Stamp out");
    await check("presets", "at most 23h", "1 day");
    await press("Cancel");
    await press("Tear down");
    await check("confirm", "This deletes its 2 resources");
    await press("Cancel");
    assert.ok(freeze);
    await press("Tear down");
    await press("Tear down");
    await check("frozen", "Changes frozen");
    await press("Tear down");
    await check("removed", "Torn down · 1/2", "Changes frozen");
    await press("Forget");
    await check("forgot", "pr-426", "pr-482");
    await press("Delete");
    await check("confirm-template", "keep running and keep their TTL");
    await press("Delete template");
    await check("deleted", "Team stack", "Stamp out “");
    assert.deepEqual(removed, ["pr-482", "Review stack"]);
    await press("pr-600", true);
    await press("pr-482-network");
    await wait("location.pathname.endsWith('/network')", "Environment resource link");
    active = false;
    console.log(
      "Browser Environments capture, estimates, expiry limits, create, teardown, removal and navigation passed",
    );
  }
  return { route, replay };
};
