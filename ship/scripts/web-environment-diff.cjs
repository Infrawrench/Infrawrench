const assert = require("node:assert/strict");
module.exports = () => {
  const accounts = require("./comparison-accounts.json"),
    data = require("./tools.json");
  let active = false,
    denyAccounts = true,
    deny = false,
    stale = false,
    wrongSettings = false,
    empty = false;
  const reads = [];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url),
      prefix = "/api/org/green";
    if (url.pathname === prefix + "/accounts") {
      if (denyAccounts) {
        denyAccounts = false;
        return Response.json({ error: "Accounts unavailable" }, { status: 403 });
      }
      return Response.json(accounts);
    }
    if (url.pathname !== prefix + "/environment-diff") return;
    assert.equal(req.method, "GET");
    reads.push(Object.fromEntries(url.searchParams));
    if (deny) {
      deny = false;
      return Response.json({ error: "Comparison not available" }, { status: 503 });
    }
    if (wrongSettings) {
      wrongSettings = false;
      return Response.json(data["/environment-diff"]);
    }
    if (empty) {
      const report = data["/environment-diff"];
      const totals = Object.fromEntries(Object.keys(report.totals).map((key) => [key, 0]));
      return Response.json({
        ...report,
        a: { ...report.a, resourceCount: 0 },
        b: { ...report.b, resourceCount: 0 },
        entries: [],
        types: [],
        unavailableTypes: [],
        totals,
      });
    }
    if (stale && url.searchParams.get("includeIdentityFields"))
      await new Promise((resolve) => setTimeout(resolve, 520));
    return Response.json(data["/environment-diff" + url.search] ?? data["/environment-diff"]);
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { run, check, press, field, delay } = require("./ui-replay.cjs")(evaluate, "comparison");
    active = true;
    if (!(await evaluate("!!" + button("Env diff")))) await click("Delivery");
    await click("Env diff");
    await check("unavailable", "Accounts unavailable");
    await press("Retry");
    await wait("document.getElementById('environment-a')?.options.length===4", "Account options");
    const length = await evaluate("history.length");
    assert.ok(await evaluate("document.getElementById('environment-b').disabled"));
    await require("./environment-diff-replay.cjs")(evaluate);
    assert.equal(await evaluate("history.length"), length);
    assert.equal(await evaluate("location.search"), "?a=prod&b=stage");
    const pair = { a: "prod", b: "stage" };
    assert.deepEqual(reads, [pair, { ...pair, includeIdentityFields: "true" }, pair, pair]);
    assert.deepEqual(
      await run(() => [...document.getElementById("environment-b").options].map((o) => o.value)),
      ["", "stage"],
    );
    const identity = "Show ids, addresses & timestamps";
    deny = true;
    await field(identity, true);
    await check("error", "Comparison not available", "events-staging");
    wrongSettings = true;
    await press("Retry");
    await check("settings-error", "does not match the selected provider", "events-staging");
    await press("Retry");
    await check("retried", "createdAt");
    await field(identity, false);
    await check("suppress", "differences hidden", "createdAt");
    stale = true;
    await field(identity, true);
    assert.equal(
      await evaluate('document.body.innerText.includes("events-staging")'),
      true,
      "Lost the current pair while toggling identity fields",
    );
    assert.equal(await evaluate('document.body.innerText.includes("Comparing…")'), false);
    await field("Baseline (A)", "other");
    await delay(680);
    await check("stale", "Pick two accounts", "events-staging");
    assert.equal(await evaluate("location.search"), "?a=other");
    const requests = reads.length;
    await field("Baseline (A)", "");
    assert.equal(await evaluate("location.search"), "");
    assert.equal(await evaluate("document.getElementById('environment-b').disabled"), true);
    assert.equal(reads.length, requests);
    stale = false;
    empty = true;
    await field(identity, false);
    await field("Baseline (A)", "prod");
    await field("Compared (B)", "stage");
    await check("empty", "Neither account has any synced resources.", "events-staging");
    await check("identical", "The two inventories match.", "missing from Production");
    await field("Baseline (A)", "stage");
    await check("same", "Pick two accounts", "The two inventories match.");
    assert.equal(await evaluate("location.search"), "?a=stage");
    assert.equal(reads.length, requests + 1);
    assert.deepEqual(
      await run(() => [...document.getElementById("environment-b").options].map((o) => o.value)),
      ["", "prod"],
    );
    empty = false;
    await field(identity, true);
    await field("Baseline (A)", "prod");
    await field("Compared (B)", "stage");
    await check("restored", "prod-events");
    await press("events-staging");
    await wait(
      "location.href.includes('/stage/events-staging?plugin=aws&type=database')",
      "Missing environment resource",
    );
    active = false;
    console.log(
      "Browser environment comparison, empty inventories, providers, identity fields, retry and stale responses passed",
    );
  }
  return { route, replay };
};
