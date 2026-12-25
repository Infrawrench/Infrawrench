const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = () => {
  const data = require("./tools.json"),
    timeline = data["/moment"];
  const requests = [];
  let active = false,
    mode = "";
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url),
      org = "/api/org/green";
    if (!url.pathname.startsWith(org + "/")) return;
    const path = url.pathname.slice(org.length);
    if (path === "/changes") return Response.json(data[path]);
    if (path === "/changes/cost-impacts") return Response.json({ impacts: [] });
    if (path === "/status-incidents") return Response.json({ incidents: [] });
    if (path !== "/moment") return;
    assert.equal(req.method, "GET");
    requests.push(Object.fromEntries(url.searchParams));
    const scenario = mode;
    mode = "";
    if (scenario === "error") return Response.json({ error: "Feed disconnected" }, { status: 503 });
    if (scenario === "slow") await delay(500);
    if (scenario) return Response.json({ ...timeline, events: [], incidents: [], feeds: [] });
    return Response.json(timeline);
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { check, field, press, run } = require("./ui-replay.cjs")(evaluate, "moment");
    active = true;
    if (!(await evaluate(`!!${button("Changes")}`))) await click("Infrastructure");
    await click("Changes");
    await click("Investigate a moment");
    await check("list", "Cost anomalies truncated");
    assert.deepEqual(requests.at(-1), { window: "60" });
    await field("moment-at", "2026-12-15T10:00");
    await check("open", "Expand");
    const at = await run(() => new Date("2026-12-15T10:00").toISOString());
    assert.deepEqual(requests.at(-1), { window: "60", at });
    assert.ok(decodeURIComponent(await evaluate("location.href")).includes(at));
    await require("./moment-replay.cjs")(evaluate);
    assert.deepEqual(requests.at(-2), { at, window: "15" });
    assert.deepEqual(requests.at(-1), { window: "15" });
    assert.ok(await evaluate(button("Around now") + ".disabled"));
    mode = "error";
    await press("Refresh");
    await check("denied", "Feed disconnected");
    mode = "empty";
    await press("Retry");
    await check("empty", "Nothing recorded", "Feed disconnected");
    mode = "slow";
    await press("±1h");
    await press("±6h");
    await delay(600);
    await check("newest", "3 events on", "Nothing recorded");
    assert.deepEqual(requests.at(-1), { window: "360" });
    await run(() =>
      [...document.querySelectorAll("button")]
        .find((b) => b.innerText.includes("events on"))
        .click(),
    );
    await check("expanded", "Network policy changed");
    await press("Network policy changed");
    await wait(
      'location.href.includes("/resource/example/network")&&location.href.includes("type=vpc")',
      "Timeline resource target missing",
    );
    active = false;
    console.log(
      "Browser moment navigation, incident correlation, bursts, filters, superseded queries and recovery passed",
    );
  }
  return { route, replay };
};
