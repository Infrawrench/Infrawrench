const assert = require("node:assert/strict");
module.exports = () => {
  const fixtures = require("./tools.json");
  let active = false;
  let reads = 0;
  async function route(req) {
    if (!active || new URL(req.url).pathname !== "/api/org/green/dns") return;
    assert.equal(req.method, "GET");
    if (++reads === 1) return Response.json({ error: "Offline" }, { status: 503 });
    return Response.json(fixtures["/dns"]);
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { press, check } = require("./ui-replay.cjs")(evaluate, "dns");
    active = true;
    if (!(await evaluate(`!!${button("Domains")}`))) await click("Infrastructure");
    await click("Domains");
    await check("offline", "Couldn't load the DNS inventory");
    await press("Retry");
    await require("./dns-replay.cjs")(evaluate);
    assert.equal(reads, 2);
    for (const [name, id, type] of [
      ["api.example.org", "api", "dns-record"],
      ["example.org", "zone", "zone"],
    ]) {
      if (id === "zone") {
        await click("Domains");
        await check("reopen", "Not checked");
      }
      await press(name);
      await wait(
        `location.href.includes("/resource/")&&location.href.includes("/${id}?")&&location.href.includes("plugin=cloudflare")&&location.href.includes("type=${type}")`,
        "Missing link for " + name,
      );
    }
    active = false;
    console.log("Browser DNS retry, classification filters and zone and record navigation passed");
  }
  return { route, replay };
};
