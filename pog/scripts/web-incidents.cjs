const assert = require("node:assert/strict");
const data = require("./tools.json");
const { setTimeout: delay } = require("node:timers/promises");
module.exports = () => {
  const detail = structuredClone(data["/incidents/checkout"]);
  const pager = structuredClone(data["/paging-incidents"].incidents[0]);
  const timeline = structuredClone(data["/incidents/checkout/timeline"]);
  const writes = [];
  const queries = [];
  const error = (message) => Response.json({ error: message }, { status: 409 });
  let active = false,
    refuseNote = true,
    refuseDeclaration = true,
    stale = false;
  async function route(req) {
    const url = new URL(req.url);
    if (!active || !url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.slice("/api/org/green".length);
    if (!/^\/(incidents|status-pages|paging-incidents|heartbeats)(\/|$)/.test(path)) return;
    if (req.method === "GET") {
      queries.push(path + url.search);
      if (path === "/paging-incidents") return Response.json({ incidents: [pager] });
      if (path === "/incidents") {
        const mode = url.searchParams.get("status");
        const rows = [detail.incident, data[path].incidents[1]];
        if (mode === "open") await delay(650);
        return Response.json({ incidents: rows.filter((r) => !mode || r.status === mode) });
      }
      if (path === "/incidents/checkout") return Response.json(detail);
      if (path === "/incidents/resolved")
        return Response.json({ incident: data["/incidents"].incidents[1], notes: [] });
      if (path === "/incidents/resolved/timeline")
        return Response.json({ ...timeline, incidentId: "resolved", entries: [] });
      if (path === "/incidents/checkout/timeline") {
        if (stale) {
          stale = false;
          await delay(850);
        }
        return Response.json(timeline);
      }
      return data[path] ? Response.json(data[path]) : error("Unexpected route " + path);
    }
    const content = await req.text();
    const body = content ? JSON.parse(content) : null;
    writes.push({ method: req.method, path, body });
    if (path === "/paging-incidents/pd/acknowledge") {
      Object.assign(pager, {
        canAcknowledge: false,
        status: "acknowledged",
        statusLabel: "Acknowledged",
      });
      return Response.json(pager);
    }
    if (path === "/paging-incidents/pd/resolve") {
      Object.assign(pager, { canResolve: false, status: "resolved", statusLabel: "Resolved" });
      return Response.json(pager);
    }
    if (path === "/incidents/checkout" && req.method === "PATCH") {
      detail.incident.status = body.status;
      return Response.json(detail.incident);
    }
    if (path === "/incidents/checkout/retry-artifacts") {
      detail.incident.artifacts[1].status = "created";
      return Response.json(detail.incident);
    }
    if (path === "/incidents/checkout/notes") {
      if (refuseNote) {
        refuseNote = false;
        return error("Cannot post yet");
      }
      const note = { ...detail.notes[0], id: "extra", body: body.body };
      detail.notes.push(note);
      timeline.entries.push({ ...timeline.entries[2], id: note.id, title: body.body });
      return Response.json(note);
    }
    if (path === "/incidents" && req.method === "POST") {
      if (refuseDeclaration) {
        refuseDeclaration = false;
        return error("Missing incident role");
      }
      return Response.json(detail.incident);
    }
    return error("Unexpected action " + path);
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, check, run } = require("./ui-replay.cjs")(evaluate, "incidents");
    const selectIncident = async (title) => {
      await run(
        (title) =>
          Array.from(document.querySelectorAll("button"))
            .find((b) => b.innerText.includes(title))
            .click(),
        title,
      );
      await check("open", "All incidents");
    };
    active = true;
    if (!(await evaluate(`!!${button("Incidents")}`))) await click("Incident response");
    await click("Incidents");
    await check("first", "Checkout unavailable");
    await press("Open");
    await press("Resolved");
    await check("resolved", "Worker saturation", "Checkout unavailable");
    await delay(720);
    await check("retained", "Worker saturation", "Checkout unavailable");
    assert.ok(queries.includes("/incidents?status=resolved"));
    await press("All");
    await check("paging", "Acknowledge");
    await press("Acknowledge");
    await check("ack", "Acknowledged", "Acknowledge\n");
    assert.equal(writes.at(-1).path, "/paging-incidents/pd/acknowledge");
    await run(() =>
      [...document.querySelectorAll("button")]
        .filter((b) => b.innerText.trim() === "Declare incident")
        .at(-1)
        .click(),
    );
    await ready("declare-title", "Queue delay");
    await ready("declare-summary", "PD-42 · On-call · https://example.test/pd");
    await press("Cancel");
    await press("Resolve");
    await check("resolved provider", "Worker saturation", "Acknowledged");
    assert.equal(writes.at(-1).path, "/paging-incidents/pd/resolve");
    await require("./incidents-replay.cjs")(evaluate);
    assert.equal(writes.length, 2);
    await ready("incident-postmortem", data["/incidents/checkout/postmortem"].markdown);
    await press("Close");
    await press("Retry these");
    await check("fixed", "Slack · created", "Retry these");
    assert.equal(writes.at(-1).path, "/incidents/checkout/retry-artifacts");
    await field("incident-note", " Back to normal ");
    await press("Add");
    await check("error", "Cannot post yet");
    await ready("incident-note", " Back to normal ");
    await press("Add");
    await check("posted", "2 notes on this incident");
    assert.deepEqual(writes.at(-1).body, { body: "Back to normal" });
    await press("Mark mitigated");
    await check("mitigated", "Mitigated", "Mark mitigated");
    assert.deepEqual(writes.at(-1), {
      method: "PATCH",
      path: "/incidents/checkout",
      body: { status: "mitigated" },
    });
    await press("Resolve");
    await check("resolved", "Reopen");
    await press("Reopen");
    await check("open", "Mark mitigated");
    await press("All incidents");
    await check("list", "Worker saturation");
    stale = true;
    await selectIncident("Checkout unavailable");
    await check("loaded", "Mark mitigated");
    await press("All incidents");
    await check("list", "Worker saturation");
    await selectIncident("Worker saturation");
    await delay(950);
    await check("no leak", "Nothing else was recorded", "Back to normal");
    await press("All incidents");
    await check("new", "Declare incident");
    await press("Declare incident");
    await check("form", "Tell the public");
    await field("declare-title", " Service failure ");
    await press("SEV3");
    await field("declare-postSlack", "");
    await field("declare-page", "main");
    await press("Edge");
    await press("Declare");
    await check("retry", "Missing incident role");
    assert.deepEqual(writes.at(-1).body, {
      title: "Service failure",
      summary: null,
      severity: "sev3",
      actions: {
        postSlack: false,
        pinMoment: true,
        openFreeze: false,
        statusPageId: "main",
        statusPageComponentIds: ["edge"],
      },
    });
    await field("declare-page", "");
    await press("Declare");
    await check("redirect", "Mark mitigated");
    assert.deepEqual(writes.at(-1).body.actions, {
      postSlack: false,
      pinMoment: true,
      openFreeze: false,
      statusPageId: null,
    });
    if (!(await evaluate(`!!${button("Heartbeats")}`))) await click("Observability");
    await click("Heartbeats");
    await check("heartbeat", "Usage rollup");
    await press("Declare incident");
    await ready("declare-title", "Usage rollup failed");
    await press("Declare");
    await check("opened from job", "Mark mitigated");
    assert.equal(writes.at(-1).body.startedAt, data["/heartbeats"].heartbeats[0].lastStateChangeAt);
    active = false;
    console.log(
      "Browser incident filters, pager, declaration, seeded navigation, actions, timeline, retry, notes and postmortem passed",
    );
  }
  return { route, replay };
};
