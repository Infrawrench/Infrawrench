const assert = require("node:assert/strict");
module.exports = () => {
  let active = false,
    reads = 0;
  async function route(req) {
    if (!active || new URL(req.url).pathname !== "/api/org/green/expiring") return;
    assert.equal(req.method, "GET");
    if (++reads === 1) return Response.json({ error: "Offline" }, { status: 503 });
    return Response.json(require("./tools.json")["/expiring"]);
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { press, check } = require("./ui-replay.cjs")(evaluate, "expiring");
    active = true;
    if (!(await evaluate(`!!${button("Expiring")}`))) await click("Security");
    await click("Expiring");
    await check("offline", "Couldn't load the expiry feed");
    await press("Retry");
    const order = [];
    await require("./expiring-replay.cjs")(evaluate, async (key) => {
      const names = await evaluate(
        `[...document.querySelectorAll("button")].map(el=>el.innerText.trim()).filter(x=>["Website","Office","Deploy","Gateway","example.org"].includes(x))`,
      );
      order.push(names);
    });
    assert.deepEqual(
      order.map((items) => items[0]),
      ["Website", "Office", "Office", "Website", "Website", "Website"],
    );
    assert.ok(order[3].indexOf("Gateway") < order[3].indexOf("Deploy"));
    assert.ok(order[4].indexOf("Gateway") > order[4].indexOf("Deploy"));
    assert.equal(reads, 2);
    await press("Website");
    await wait(
      'location.href.includes("/www?plugin=aws&type=certificate")',
      "Wrong deadline destination",
    );
    active = false;
    console.log(
      "Browser expiry retry, sorting, stable severity groups and deadline navigation passed",
    );
  }
  return { route, replay };
};
