const assert = require("node:assert/strict");

module.exports = () => {
  const data = structuredClone(require("./tools.json"));
  const root = "/api/org/green",
    base = "/compliance";
  const schedules = data[base + "/schedules"];
  const schedule = base + "/schedules/" + schedules[0].id;
  const control = base + "/controls/soc2/CC6.1";
  const writes = [],
    queries = [];
  const former = "10000000-0000-4000-8000-000000000099";
  const assigned = data[base].controls[1];
  assigned.owner = { displayName: "Former owner", isLabel: false, userId: former };
  let active = false,
    reads = 0;
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith(root + "/")) return;
    const path = url.pathname.slice(root.length),
      method = req.method;
    if (path === "/ownership/members") return Response.json(data[path]);
    if (!path.startsWith(base)) return;
    const denied = (error) => Response.json({ error }, { status: 403 });
    if (method === "GET") {
      if (path === base) {
        queries.push(Object.fromEntries(url.searchParams));
        if (++reads === 1) return denied("Evidence unavailable");
        if (url.searchParams.get("framework") === "iso27001") {
          return Response.json({
            ...data[base],
            framework: data[base + "/frameworks"].frameworks[1],
            controls: [],
          });
        }
      }
      if (path === base + "/pack") {
        assert.deepEqual(Object.fromEntries(url.searchParams), queries.at(-1));
        return new Response("PK\x03\x04synthetic attachment", {
          headers: { "Content-Type": "application/zip" },
        });
      }
      if (path === base + "/schedules") assert.ok(url.searchParams.has("framework"));
      assert.ok(data[path], path);
      return Response.json(data[path]);
    }
    const body = method === "DELETE" || path.endsWith("/send") ? null : await req.json();
    writes.push({ method, path, body });
    if (path === control && method === "PUT" && writes.length === 1)
      return denied("Decision denied");
    if (path === schedule + "/send") return Response.json({ succeeded: 1, attempted: 2 });
    if (method === "DELETE") {
      if (path === control)
        Object.assign(assigned, { owner: null, notes: null, settingUpdatedAt: null });
      return new Response(null, { status: 204 });
    }
    return Response.json(body);
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { press, check, field, run } = require("./ui-replay.cjs")(evaluate, "compliance");
    active = true;
    if (!(await evaluate(`!!${button("Compliance")}`))) await click("Security");
    await click("Compliance");
    await check("offline", "Evidence unavailable");
    await press("Retry");
    await require("./compliance-replay.cjs")(evaluate);
    assert.equal(writes.length, 0);
    assert.ok(
      await run(
        () =>
          [...document.querySelectorAll("button")].find(
            (el) => el.innerText === "Download evidence pack",
          ).disabled,
      ),
    );
    const quarter = queries.at(-1);
    assert.match(quarter.from, /-(01|04|07|10)-01$/);
    assert.match(quarter.to, /-(03-31|06-30|09-30|12-31)$/);
    await field("Period", "last-30");
    await check("valid", "(UTC)", "Pick a start date");
    const month = queries.at(-1);
    assert.equal((Date.parse(month.to) - Date.parse(month.from)) / 86400000, 29);
    await run(() => {
      const click = HTMLAnchorElement.prototype.click;
      window.restoreDownload = () => {
        HTMLAnchorElement.prototype.click = click;
        delete window.restoreDownload;
      };
      HTMLAnchorElement.prototype.click = function () {
        window.pack = this.download;
      };
    });
    try {
      await press("Download evidence pack");
      await wait("!!window.pack", "ZIP missing");
      assert.equal(
        await evaluate("window.pack"),
        "soc2-evidence-" + month.from + "-to-" + month.to + ".zip",
      );
    } finally {
      await run(() => window.restoreDownload());
    }
    await press("CC6.1");
    await check("owner", "Last changed");
    assert.equal(
      await run(() => document.getElementById("control-owner").value),
      "member:" + former,
    );
    await field("Applicable to this organization");
    assert.ok(
      await run(
        () =>
          [...document.querySelectorAll("button")].find((el) => el.innerText === "Save").disabled,
      ),
    );
    await field("Justification (required)", " Scope changed ");
    await field("Notes", " Reviewed ");
    await press("Save");
    await check("denied", "Decision denied");
    await press("Save");
    assert.deepEqual(writes.at(-1), {
      method: "PUT",
      path: control,
      body: {
        applicable: false,
        justification: "Scope changed",
        notes: "Reviewed",
        ownerUserId: former,
        ownerLabel: null,
      },
    });
    await press("Reset");
    await press("Cancel");
    assert.equal(writes.length, 2);
    await press("Reset");
    await press("Reset");
    await check("reset", "Unowned", "Last changed");
    assert.deepEqual(writes.at(-1), { method: "DELETE", path: control, body: null });
    assert.equal(await run(() => document.getElementById("control-owner").value), "");
    await press("New schedule");
    await check("ready", "Audit notes");
    await field("Cadence", "monthly");
    await field("Day of month", "31");
    await field("At", "0");
    await field("Time zone", "Europe/London");
    await field("Audit notes");
    await field("Evidence updates");
    await field("Email recipients", "one@example.org; two@example.org");
    await field("Enabled");
    await press("Create");
    await check("created", "Pack schedules", "New evidence pack schedule");
    assert.deepEqual(writes.at(-1), {
      method: "POST",
      path: base + "/schedules",
      body: {
        frameworkId: "soc2",
        cadence: "monthly",
        sendDayOfMonth: 31,
        hour: 0,
        timezone: "Europe/London",
        emailRecipients: ["one@example.org", "two@example.org"],
        slackChannelIds: schedules[0].slackChannelIds,
        teamsWebhookIds: [data[base + "/schedules/targets"].teamsWebhooks[0].id],
        enabled: false,
      },
    });
    await press("Edit");
    await check("targets", "Audit notes");
    await field("Audit notes");
    await press("Save");
    assert.equal(writes.at(-1).method, "PUT");
    assert.equal(writes.at(-1).path, schedule);
    assert.deepEqual(writes.at(-1).body.slackChannelIds, []);
    await press("Send now");
    await check("send", "Sent to 1 of 2 destination(s).");
    assert.deepEqual(writes.at(-1), { method: "POST", path: schedule + "/send", body: null });
    await press("Delete");
    await press("Delete");
    assert.deepEqual(writes.at(-1), { method: "DELETE", path: schedule, body: null });
    await field("Framework", "iso27001");
    await check("swap", "No controls match", "Review access changes");
    assert.equal(queries.at(-1).framework, "iso27001");
    active = false;
    console.log(
      "Browser compliance controls, UTC periods, pack download and schedule delivery requests passed",
    );
  }
  return { route, replay };
};
