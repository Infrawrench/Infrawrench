const assert = require("node:assert/strict");

module.exports = () => {
  const data = structuredClone(require("./tools.json"));
  const settings = require("./organization.json");
  const prefix = "/api/org/green",
    base = "/jit-access";
  const actions = [],
    lookups = [];
  let active = false,
    denyNext = true,
    stale = false,
    release,
    refused = false;
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith(prefix + "/")) return;
    const path = url.pathname.slice(prefix.length);
    if (["/team/members", "/team/roles", "/on-call/schedules"].includes(path))
      return Response.json(settings[path]);
    if (!path.startsWith(base + "/")) return;
    const method = req.method;
    const denied = (error) => Response.json({ error }, { status: 403 });
    if (method === "GET") {
      lookups.push(path);
      if (path.endsWith("/roles")) assert.ok(url.searchParams.get("scopeId"));
      if (stale && path.endsWith("/incident/principal")) {
        stale = false;
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      assert.ok(data[path], path);
      return Response.json(data[path]);
    }
    const body = method === "DELETE" ? null : await req.json();
    actions.push({ method, path, body });
    if (denyNext) {
      denyNext = false;
      return denied("Request action denied");
    }
    if (path === base + "/policies" && !refused) {
      refused = true;
      return denied("Policy write rejected");
    }
    return Response.json({});
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, run, check, delay } = require("./ui-replay.cjs")(evaluate, "jit-access");
    active = true;
    if (!(await evaluate(`!!${button("Just-in-time access")}`))) await click("Security");
    await click("Just-in-time access");
    await require("./jit-access-replay.cjs")(evaluate);
    assert.equal(actions.length, 0);
    const disabled = (label) =>
      run(
        (label) =>
          [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === label)
            ?.disabled,
        label,
      );
    const create = async () => {
      await press("Request access");
      await check("matched", "Example user (team@example.org)");
      assert.ok(await disabled("Send request"));
      await field("Role / Project", "1");
      await press("2h");
      await field("Reason (required)", " save ");
      await field("Ticket (required)", " OPS-17 ");
      assert.ok(await disabled("Send request"));
      await field("Reason (required)", " Review monthly changes ");
      await press("Send request");
    };
    await create();
    await check("error", "Request action denied");
    await press("Send request");
    await check("created", "Request access", "Send request");
    assert.deepEqual(actions.at(-1), {
      method: "POST",
      path: base + "/requests",
      body: {
        policyId: "incident",
        scopeId: "platform",
        roleId: "editor",
        durationMinutes: 120,
        reason: "Review monthly changes",
        ticket: "OPS-17",
      },
    });
    stale = true;
    await press("Request access");
    try {
      await check("pending", "Looking you up");
      await field("Policy", "audit");
      await check("pick", "Pick yourself");
      await field("Pick who receives the grant", "auditor");
      assert.ok(release);
    } finally {
      release?.();
    }
    await delay(250);
    await field("Reason (required)", "Review the audit files");
    await press("Send request");
    await check("manual", "Request access", "Send request");
    assert.deepEqual(actions.at(-1).body, {
      policyId: "audit",
      scopeId: "payments",
      roleId: "reader",
      durationMinutes: 30,
      reason: "Review the audit files",
      principalId: "auditor",
    });
    const decision = async (label, id, action, body = {}, modal = false) => {
      const n = actions.length;
      await press(label);
      if (modal) {
        await press("Cancel");
        assert.equal(actions.length, n, "Cancel sent " + label);
        await press(label);
        if (body.note) await field("Denial note", body.note);
        await press(label);
      }
      assert.equal(actions.length, n + 1);
      assert.deepEqual(actions.at(-1), {
        method: "POST",
        path: base + "/requests/" + id + "/" + action,
        body,
      });
    };
    await decision("Deny", "req-1", "deny", { note: "Duplicate" }, true);
    await decision("Approve", "req-1", "approve");
    await decision("Cancel request", "req-2", "cancel");
    await decision("Extend 30m", "req-3", "extend", { minutes: 30 });
    await decision("Extend 1h", "req-3", "extend", { minutes: 60 });
    await decision("Revoke now", "req-3", "revoke", {}, true);
    await require("./jit-policies-replay.cjs")(evaluate);
    await press("New policy");
    await field("Name", " On-call ");
    await field("Description", "  ");
    await field("Project", "payments");
    await field("Role", "reader");
    await press("Add");
    await field("Role", "reader");
    await press("Add");
    assert.ok(await disabled("Save policy"));
    await field("approverRoleIds-role-admin");
    await field("Require a ticket reference");
    await field("Longest window", "30");
    assert.equal(await run(() => document.getElementById("defaultDurationMinutes").value), "30");
    await press("Save policy");
    await check("write", "Policy write rejected");
    await press("Save policy");
    await check("saved", "New policy", "Save policy");
    assert.deepEqual(actions.at(-1), {
      method: "POST",
      path: base + "/policies",
      body: {
        name: "On-call",
        description: null,
        accountId: data[base + "/accounts"][0].id,
        enabled: true,
        targets: [data[base + "/policies"][0].targets[0]],
        requireReason: true,
        requireTicket: true,
        maxDurationMinutes: 30,
        defaultDurationMinutes: 30,
        requestTimeoutMinutes: 60,
        requesterUserIds: [],
        requesterRoleIds: [],
        approverUserIds: [],
        approverRoleIds: ["role-admin"],
        approverOnCallScheduleIds: [],
        allowSelfApprovalDuringIncident: false,
      },
    });
    await press("Edit");
    await press("Remove");
    await press("Save policy");
    assert.equal(actions.at(-1).method, "PUT");
    assert.equal(actions.at(-1).path, base + "/policies/incident");
    assert.deepEqual(actions.at(-1).body.targets, [data[base + "/policies"][0].targets[1]]);
    const before = actions.length;
    await press("Delete");
    await press("Cancel");
    assert.equal(actions.length, before);
    await press("Delete");
    await press("Delete");
    assert.deepEqual(actions.at(-1), {
      method: "DELETE",
      path: base + "/policies/incident",
      body: null,
    });
    assert.ok(lookups.includes(base + "/policies/audit/principals"));
    active = false;
    console.log(
      "Browser JIT request lifecycle, stale principal, confirmation, duration caps and policy targets passed",
    );
  }
  return { route, replay };
};
