const assert = require("node:assert/strict");
module.exports = () => {
  const fixtures = require("./tools.json");
  const reads = [];
  let active = false;
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url),
      prefix = "/api/org/green";
    const path = url.pathname.slice(prefix.length);
    if (!url.pathname.startsWith(prefix) || !["/quotas", "/quotas/runway"].includes(path)) return;
    const fail = !reads.includes(path);
    reads.push(path);
    if (fail) return Response.json({ error: "Offline " + path }, { status: 503 });
    return Response.json(fixtures[path]);
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { press, check, run } = require("./ui-replay.cjs")(evaluate, "quotas");
    active = true;
    if (!(await evaluate(`!!${button("Quotas")}`))) await click("Infrastructure");
    await click("Quotas");
    await check("offline", "Couldn't load the quota radar");
    await check("offline-capacity", "Couldn't load the capacity runway");
    await press("Retry");
    await check("usage", "Request increase", "Couldn't load the quota radar");
    assert.ok(await evaluate("document.body.innerText.includes('Offline /quotas/runway')"));
    await press("Retry");
    await check("runway", "Public addresses", "Offline");
    await require("./quotas-replay.cjs")(evaluate);
    assert.deepEqual(reads.sort(), ["/quotas", "/quotas", "/quotas/runway", "/quotas/runway"]);
    await check("both", "Networks");
    assert.equal(
      await run(
        () =>
          [...document.querySelectorAll("button")].filter((b) => b.innerText === "Show all").length,
      ),
      2,
    );
    await press("Payments network");
    await wait(
      'location.href.includes("/resource/")&&location.href.includes("type=vpc")',
      "Runway resource link missing",
    );
    active = false;
    console.log(
      "Browser quota grouping, independent risk filters, retries and resource navigation passed",
    );
  }
  return { route, replay };
};
