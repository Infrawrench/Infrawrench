const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
module.exports = () => {
  let active = false,
    fail = true,
    slow = false;
  const fixture = structuredClone(require("./tools.json"));
  const { subscriptions } = fixture["/calendar/subscriptions"];
  const writes = [],
    queries = [];
  const privateUrl = "https://fixture.invalid/calendar/demo-token.ics";
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url),
      root = "/api/org/green/calendar";
    if (!url.pathname.startsWith(root)) return;
    const path = url.pathname.slice(root.length);
    if (path === "") {
      const query = Object.fromEntries(url.searchParams);
      queries.push(query);
      if (slow) {
        slow = false;
        await delay(600);
      }
      if (query.from.startsWith("2026-10"))
        return Response.json({ error: "Busy" }, { status: 503 });
      const data = fixture["/calendar"];
      return Response.json({
        ...data,
        events: data.events.filter(
          (e) =>
            e.startsAt >= query.from &&
            e.startsAt < query.to &&
            (!query.kinds || query.kinds.split(",").includes(e.kind)),
        ),
      });
    }
    if (req.method === "GET") return Response.json({ subscriptions });
    if (req.method === "POST") {
      const body = await req.json();
      writes.push({ path, body });
      if (fail) {
        fail = false;
        return Response.json({ error: "Subscription limit" }, { status: 409 });
      }
      const created = {
        ...subscriptions[0],
        ...body,
        id: "new-" + subscriptions.length,
        revokedAt: null,
      };
      subscriptions.push(created);
      return Response.json({ ...created, url: privateUrl });
    }
    if (req.method === "DELETE") {
      writes.push({ path });
      const item = subscriptions.find((s) => path === "/subscriptions/" + s.id);
      item.revokedAt = "2026-12-15T10:00:00Z";
      return Response.json(item);
    }
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, check, run } = require("./ui-replay.cjs")(evaluate, "calendar");
    const start = Date.parse("2026-12-15T10:00:01Z");
    if (!(await evaluate(`!!${button("Calendar")}`))) await click("Incident response");
    active = true;
    await evaluate(`window.originalCalendarNow=Date.now;Date.now=()=>${start};void 0`);
    try {
      await click("Calendar");
      await require("./calendar-replay.cjs")(evaluate);
      assert.deepEqual(queries[0], {
        from: "2026-11-30T00:00:00.000Z",
        to: "2027-01-11T00:00:00.000Z",
      });
      assert.equal(queries[1].from, "2026-12-28T00:00:00.000Z");
      await press("Deadlines");
      await check("hide", "Queue delay", "TLS renewal");
      assert.equal(queries.at(-1).kinds.split(",").includes("expiry"), false);
      for (const label of [
        "Freezes",
        "Sleep windows",
        "Commitments",
        "Scheduled runs",
        "Incidents",
      ]) {
        await run(
          (name) =>
            Array.from(document.querySelectorAll("[aria-pressed]"))
              .find((e) => e.innerText.trim() === name)
              .click(),
          label,
        );
        await delay(130);
      }
      await press("Agenda");
      await check("none", "Nothing dated in this window", "Release freeze");
      await press("Deadlines");
      await check("restore", "Gateway certificate", "Weekly backup");
      slow = true;
      await press("Next month");
      await press("Today");
      await delay(700);
      await check("fresh", "Gateway certificate", "January 2027");
      await press("Previous month");
      await check("retry", "Busy");
      await press("Today");
      await check("recover", "Gateway certificate", "Busy");
      await press("Subscriptions");
      await ready("calendar-name", "");
      await field("calendar-name", " Operations ");
      await press("Scheduled runs");
      await press("Deadlines");
      await press("Create subscription");
      await check("limit", "Subscription limit");
      await ready("calendar-name", " Operations ");
      await press("Create subscription");
      await check("created", "Copy this now", "Subscription limit");
      assert.deepEqual(writes.at(-1), {
        path: "/subscriptions",
        body: { name: "Operations", kinds: ["workflow-schedule", "expiry"] },
      });
      await ready("calendar-url", privateUrl);
      await press("Done");
      assert.equal(await evaluate('!!document.getElementById("calendar-url")'), false);
      await press("Revoke");
      await check("revoke", "2 revoked", "Platform duty");
      assert.equal(writes.at(-1).path, "/subscriptions/" + subscriptions[0].id);
      await field("calendar-name", "All events");
      await press("Create subscription");
      await ready("calendar-url", privateUrl);
      assert.deepEqual(writes.at(-1).body.kinds, []);
      await press("Month");
      await press("Subscriptions");
      await check("hidden", "All events", "Copy this now");
      assert.equal(await evaluate('!!document.getElementById("calendar-url")'), false);
    } finally {
      await evaluate("Date.now=window.originalCalendarNow;delete window.originalCalendarNow");
      active = false;
    }
    console.log(
      "Browser calendar paging, stale responses, filters, retry, subscription URL visibility and revocation passed",
    );
  }
  return { route, replay };
};
