const assert = require("node:assert/strict");

// The browser route is served exclusively from this test's in-memory fixtures.
// Reject the first mutation of each kind so the failed draft must survive.
module.exports = (enabled) => {
  const fixtures = require("./cost-sections.json");
  const values = structuredClone(fixtures["/savings/findings?refresh=true"]);
  const writes = [];
  const rejected = new Set();
  let active = false;
  let saved;
  let refreshing = false;

  async function route(req) {
    if (!enabled || !active) return;
    const url = new URL(req.url);
    const root = "/api/org/green";
    if (!url.pathname.startsWith(root + "/")) return;
    const path = url.pathname.slice(root.length);
    if (req.method === "GET") {
      if (path === "/savings-views") return Response.json(saved ? [saved] : []);
      if (path === "/savings/findings") {
        refreshing ||= url.searchParams.get("refresh") === "true";
        return Response.json(values);
      }
      if (path === "/sharing/savings_view/ops%2Fweekly")
        return Response.json({ grants: [], orgAccess: "viewer", callerLevel: "owner" });
      if (Object.hasOwn(fixtures, path)) return Response.json(fixtures[path]);
      return;
    }
    if (!path.startsWith("/savings")) return;
    const key = req.method + " " + path;
    const body = req.method === "DELETE" ? null : await req.json();
    writes.push([key, body]);
    if (!rejected.has(key) && req.method === "POST") {
      rejected.add(key);
      return Response.json({ error: "Try again after review" }, { status: 409 });
    }
    if (key === "POST /savings-views" || key === "PUT /savings-views/ops%2Fweekly") {
      saved = { ...body, id: "ops/weekly" };
      return Response.json(saved);
    }
    if (key === "DELETE /savings-views/ops%2Fweekly") {
      saved = undefined;
      return Response.json({ ok: true });
    }
    if (key === "POST /savings/findings/status") {
      const change = {
        key: body.keys[0],
        status: body.status,
        statusNote: body.note,
        statusChangedBy: { name: "Sam" },
        statusChangedAt: "2026-12-10T12:00:00Z",
        resolution: null,
      };
      Object.assign(
        values.findings.find((row) => row.key === change.key),
        change,
      );
      return Response.json({ updated: [change], missing: body.keys.slice(1) });
    }
    return Response.json({ error: "Unknown action" }, { status: 400 });
  }

  async function replay(evaluate, _wait, debug) {
    const { atSize } = require("./web-input.cjs")(evaluate, debug);
    active = true;
    const { check, run, press, field, wait, text } = require("./ui-replay.cjs")(
      evaluate,
      "findings",
    );
    const views = 'button[aria-label="Costs"]:not([aria-expanded])';
    const view = async (id) => {
      await wait(id || "default view", () =>
        run((id) => document.querySelector("#finding-view")?.value === id, id),
      );
    };
    try {
      if (!(await run((selector) => !!document.querySelector(selector), views)))
        await press("Costs");
      await run((selector) => document.querySelector(selector).click(), views);
      await wait("Costs page", (input) => input.includes("Commitments & credits"));
      const tabs = '[role="tablist"][aria-label="Cost views"]';
      const fits = () =>
        run((selector) => {
          const row = document.querySelector(selector);
          return row.scrollHeight === row.clientHeight;
        }, tabs);
      assert.ok(await fits(), "Cost views must not overflow vertically");
      await atSize(810, 720, async () => {
        await run((selector) => {
          document.querySelector(selector + ' [aria-selected="true"]').focus();
        }, tabs);
        for (const [key, name] of [
          ["End", "Allocation"],
          ["Home", "Overview"],
        ]) {
          for (const type of ["keyDown", "keyUp"])
            await debug.sendCommand("Input.dispatchKeyEvent", { type, key, code: key });
          await wait("Keyboard focus on " + name, () =>
            run(
              (selector, name) => {
                const row = document.querySelector(selector);
                const tab = row.querySelector('[aria-selected="true"]');
                const box = tab.getBoundingClientRect();
                return (
                  document.activeElement === tab &&
                  tab.ariaLabel === name &&
                  row.scrollWidth > row.clientWidth &&
                  tab.contains(
                    document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
                  )
                );
              },
              tabs,
              name,
            ),
          );
          assert.ok(await fits(), "Narrow Cost views must only scroll horizontally");
        }
      });
      await press("Savings");
      await check("list", "Downsize worker");
      await press("Refresh");
      await wait("Forced refresh", () => refreshing);
      await field("Tag", "team");
      await field("Tag value", "ops");
      await check("filtered", "Downsize worker", "Idle cache");
      await field("Sort", "detected:asc");
      await press("Save view");
      await check("new", "Description (optional)");
      assert.equal(await evaluate("document.activeElement.id"), "finding-name");
      await field("Name", "  Compute  ");
      await press("Save view");
      await check("rejected", "Try again after review");
      assert.equal(await evaluate('document.querySelector("#finding-name").value'), "  Compute  ");
      await press("Save view");
      await check("saved", "Save as new view");
      assert.deepEqual(writes[0], [
        "POST /savings-views",
        {
          name: "Compute",
          description: null,
          filter: { tags: [{ key: "team", values: ["ops"] }] },
          status: "open",
          sort: { field: "detected", direction: "asc" },
        },
      ]);
      assert.deepEqual(writes[0], writes[1]);
      await view("ops/weekly");
      await press("Update view");
      await field("Description (optional)", "  Check after scan  ");
      await press("Update view");
      await check("updated", "Check after scan", "Description (optional)");
      assert.equal(writes[2][0], "PUT /savings-views/ops%2Fweekly");
      assert.equal(writes[2][1].description, "Check after scan");
      await press("Share");
      await check("share", "Sharing decides who can open or edit this view");
      await press("Cancel");
      await field("View", "");
      await check("reset", "Idle cache");
      await field("View", "ops/weekly");
      await check("restored", "Check after scan", "Idle cache");
      await press("Delete view");
      await press("Cancel");
      await view("ops/weekly");
      assert.equal(writes.length, 3);
      await press("Delete view");
      await press("Delete");
      await check("deleted", "Idle cache", "Save as new view");
      assert.equal(writes[3][0], "DELETE /savings-views/ops%2Fweekly");
      await view("");
      await field("Select all findings in this list");
      await check("selected", "2 selected");
      await field("New status", "archived");
      await press("Change status");
      await check("move", "Move 2 finding(s) to Archived");
      await field("Note (optional)", "  Under review  ");
      await press("Change status");
      await check("rejected", "Try again after review");
      assert.equal(
        await evaluate('document.querySelector("#finding-detail").value'),
        "  Under review  ",
      );
      await press("Change status");
      await check("partial", "1 finding(s) could not be changed", "2 selected");
      assert.deepEqual(writes[4], [
        "POST /savings/findings/status",
        {
          keys: ["oversized:worker", "orphan:cache"],
          status: "archived",
          note: "Under review",
        },
      ]);
      assert.deepEqual(writes[5], writes[4]);
      await press("Archived 1");
      await check("archived", "Under review", "Idle cache");
      await field("Status of worker", "ready");
      await check("individual", "Move 1 finding(s) to Ready for review");
      await press("Change status");
      await check("returned", "No findings match this view.", "1 finding(s) could not be changed");
      assert.deepEqual(writes[6][1], { keys: ["oversized:worker"], status: "ready", note: null });
      assert.equal(writes.length, 7);
      await press("Open 2");
      assert.ok((await text()).includes("Downsize worker"));
      await press("Home");
      console.log(
        "Browser savings views, retries, cancellation, sharing, filters, bulk and single changes passed",
      );
    } finally {
      active = false;
    }
  }
  return { route, replay };
};
