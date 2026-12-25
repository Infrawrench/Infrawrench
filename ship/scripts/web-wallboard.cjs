const assert = require("node:assert/strict");
const fixture = require("./tools.json");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = () => {
  let active = false,
    reads = 0;
  async function route(req) {
    if (!active || new URL(req.url).pathname !== "/api/org/green/wallboard") return;
    assert.equal(req.method, "GET");
    reads++;
    if (reads === 2) return Response.json({ error: "Unavailable" }, { status: 503 });
    if (reads > 2)
      return Response.json({
        ...fixture["/wallboard"],
        status: "ok",
        generatedAt: "2026-12-15T10:04:01Z",
        failedSources: [],
        incidents: [],
        failures: [],
        tiles: [{ id: "health", label: "Monitors down", value: "0", status: "ok", detail: null }],
      });
    return Response.json(fixture["/wallboard"]);
  }
  async function replay(evaluate, wait) {
    const { button, click } = require("./web-cards.cjs")(evaluate, wait);
    const { check } = require("./ui-replay.cjs")(evaluate, "wallboard");
    const start = Date.parse("2026-12-15T10:00:01Z");
    if (!(await evaluate(`!!${button("Wallboard")}`))) await click("Observability");
    active = true;
    await evaluate(`window.wallRealClock=Date.now;Date.now=()=>${start};void 0`);
    try {
      await click("Wallboard");
      await require("./wallboard-replay.cjs")(evaluate, async (step) => {
        if (step.endsWith("-hold")) await check("held", "Probes down");
        if (step.endsWith("-incident")) await check("elapsed", "for 25m");
        if (step.endsWith("-stale")) {
          assert.equal(reads, 2);
          await check("retain", "Something is down", "Unavailable");
          await evaluate(`Date.now=()=>${start + 240000};void 0`);
          await check("recovered", "All clear", "not updating");
        }
      });
      await click("Home");
      const count = reads;
      await delay(1500);
      assert.equal(reads, count);
    } finally {
      await evaluate(
        "if(window.wallRealClock){Date.now=window.wallRealClock;delete window.wallRealClock}",
      );
      active = false;
    }
    console.log(
      "Browser wallboard rotation, elapsed times, pause, failed refresh, stale data and recovery passed",
    );
  }
  return { route, replay };
};
