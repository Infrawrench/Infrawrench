const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = () => {
  let active = false,
    deny = false,
    mismatch = true,
    denyApply = true,
    sleep = false,
    unavailable = false;
  const data = structuredClone(require("./tools.json"));
  const { entries } = data["/changes"],
    [first] = entries;
  const requests = [],
    writes = [];
  const preview = "/changes/" + first.id + "/revert";
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.slice("/api/org/green".length);
    const fail = (error) => Response.json({ error }, { status: 409 });
    if (path === "/accounts")
      return Response.json([
        { id: first.accountId, pluginId: first.pluginId, displayName: "Production" },
      ]);
    if (path === "/status-incidents")
      return Response.json({
        incidents: [
          {
            ...first,
            id: "fixture",
            pluginName: "Cloud",
            title: "Provider maintenance",
            impact: "major",
            regions: [],
            affectedRegions: [],
            providerWide: true,
            state: "investigating",
            url: "https://status.example.org/",
            affectedResourceCount: 1,
            overlappingChangeCount: 2,
          },
        ],
      });
    if (path === "/changes") {
      const query = Object.fromEntries(url.searchParams);
      requests.push(query);
      if (sleep) {
        sleep = false;
        await delay(580);
      }
      if (deny) {
        deny = false;
        return fail("Feed missing");
      }
      if (query.page === "2") return Response.json({ entries: [entries[3]], total: 54 });
      return Response.json({
        entries: entries.filter((e) => !query.kind || e.changeKind === query.kind),
        total: query.kind ? 1 : 54,
      });
    }
    if (path === "/changes/cost-impacts") {
      const { changeIds } = await req.json();
      if (unavailable) return fail("Spend missing");
      return Response.json({
        impacts: data["POST " + path].impacts.filter((i) => changeIds.includes(i.changeId)),
      });
    }
    if (path === "/cost-annotations/change-impact") {
      writes.push({ path, body: await req.json() });
      return writes.length === 1 ? fail("Annotation failed") : Response.json({ ok: true });
    }
    if (path !== preview) return;
    const plan = data["GET " + path];
    if (req.method === "GET") {
      if (!mismatch) return Response.json(plan);
      mismatch = false;
      return Response.json({ ...plan, resourceId: "not-this-row" });
    }
    writes.push({ path, method: req.method });
    if (denyApply) {
      denyApply = false;
      return fail("A more recent change exists");
    }
    first.revertedAt = "2026-12-14T00:00:00Z";
    return Response.json({ ...plan, revertedAt: first.revertedAt, appliedFields: ["name"] });
  }
  async function replay(evaluate, wait, debug) {
    const { atSize, pointerClick } = require("./web-input.cjs")(evaluate, debug);
    const { button, click } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, check, run } = require("./ui-replay.cjs")(evaluate, "changes");
    active = true;
    if (!(await evaluate(`!!${button("Changes")}`))) await click("Infrastructure");
    await click("Changes");
    await check("status", "2 changes during this incident");
    await check("first", "Annotate cost graph");
    await atSize(805, 675, async () => {
      await pointerClick(button("Show diff"), "Show diff in a narrow change row");
      await wait(`!!${button("Hide diff")}`, "Expand diff");
      await pointerClick(button("Hide diff"), "Hide diff");
    });
    assert.deepEqual(requests[0], { page: "1", pageSize: "50" });
    const disabled = () =>
      run(() =>
        [...document.querySelectorAll("button")]
          .filter((e) => e.innerText === "Revert")
          .map((b) => b.disabled),
      );
    assert.deepEqual(await disabled(), [false, true, true, true]);
    await press("Revert");
    await check("identity", "different change");
    assert.equal(
      await run(() =>
        [...document.querySelectorAll("[role=dialog] button")].some(
          (b) => b.innerText === "Revert" && !b.disabled,
        ),
      ),
      false,
    );
    await press("Cancel");
    await require("./changes-replay.cjs")(evaluate);
    assert.equal(writes.length, 0);
    await field("Filter by account", first.accountId);
    await check("filtered", "Annotate cost graph", "Standby");
    assert.equal(requests.at(-1).accountId, first.accountId);
    assert.equal(requests.at(-1).kind, "updated");
    await press("Annotate cost graph");
    await check("annotate denied", "Annotation failed");
    await press("Annotate cost graph");
    await check("annotated", "Annotated", "Annotation failed");
    assert.deepEqual(writes[1].body, { subjectKind: "change", subjectId: first.id });
    await press("Revert");
    await check("preview", "Changed since");
    await press("Revert 1 field");
    await check("apply denied", "A more recent change exists");
    await press("Revert 1 field");
    await check("applied", "Reverted name.");
    assert.deepEqual(writes[3], { method: "POST", path: preview });
    await press("Close");
    await check("refresh", "Payments network", "Revert this change");
    assert.deepEqual(await disabled(), [true, true]);
    await field("Filter by change kind", "");
    await press("Next");
    await check("page", "Old cluster", "Payments network");
    assert.equal(requests.at(-1).page, "2");
    deny = true;
    await press("Previous");
    await check("error", "Feed missing");
    unavailable = true;
    await press("Retry");
    await check("feed only", "Payments network", "Feed missing");
    await delay(200);
    await check("advisory", "Standby", "Spend missing");
    assert.equal(await evaluate(`!!${button("Annotated")}`), false);
    sleep = true;
    await field("Filter by change kind", "created");
    await field("Filter by change kind", "deleted");
    await delay(700);
    await check("newest", "Old cluster", "Standby");
    await press("Old cluster");
    await wait(
      'location.href.includes("/resource/")&&location.href.includes("type=vpc")',
      "Resource target missing",
    );
    active = false;
    console.log(
      "Browser change filters, cost annotations, preview, rejected apply, confirmation and guarded navigation passed",
    );
  }
  return { route, replay };
};
