const assert = require("node:assert/strict");

// Keep every request inside the synthetic organization. Delay the mutate calls
// to verify that a second click cannot create a second window or end it twice.
module.exports = () => {
  let active = false,
    readCount = 0,
    rows = [];
  const writes = [];
  const declare = Promise.withResolvers();
  const end = Promise.withResolvers();
  const path = "/api/org/green/change-freezes";
  const id = "synthetic/with spaces";
  const item = path + "/" + encodeURIComponent(id);
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url).pathname;
    // Leave the workspace banner's status read to the common fixture.
    if (!url.startsWith(path) || (url === path + "/status" && req.method === "GET")) return;
    if (url === path && req.method === "GET") {
      if (++readCount === 1)
        return Response.json({ message: "Schedule unavailable" }, { status: 503 });
      if (readCount === 2) return Response.json({ items: [] });
      return Response.json(rows);
    }
    const raw = await req.text();
    const body = raw ? JSON.parse(raw) : null;
    writes.push({ method: req.method, url, body });
    if (url === path && req.method === "POST") {
      if (writes.length === 1) {
        await declare.promise;
        return Response.json({ error: "The window overlaps another freeze" }, { status: 409 });
      }
      rows = [{ ...body, id, active: true }];
      return Response.json(rows[0], { status: 201 });
    }
    if (url === item + "/end" && req.method === "POST") {
      await end.promise;
      rows[0].active = false;
      return new Response(null, { status: 204 });
    }
    if (url === item && req.method === "DELETE") {
      if (writes.filter((w) => w.method === "DELETE").length === 1) {
        return Response.json({ message: "Permission denied" }, { status: 403 });
      }
      rows = [];
      return new Response(null, { status: 204 });
    }
    return Response.json({ error: "Unexpected freeze request" }, { status: 400 });
  }
  async function replay(evaluate, waitFor) {
    const { field, press, run, wait, check } = require("./ui-replay.cjs")(evaluate, "freezes");
    const value = (key) => run((key) => document.getElementById("freeze-" + key)?.value, key);
    const alert = (msg) =>
      wait(msg, () =>
        run(
          (text) =>
            [...document.querySelectorAll('[role="alert"]')].some(
              (e) => e.innerText.trim() === text,
            ),
          msg,
        ),
      );
    const pending = (msg) =>
      wait(msg, () =>
        run((text) => {
          const button = [...document.querySelectorAll("button")].find((e) => e.innerText === text);
          if (!button?.disabled) return false;
          button.click();
          return true;
        }, msg),
      );
    const start = "2099-01-04T09:30",
      finish = "2099-01-05T17:00";
    const local = await run(
      (s, e) => [new Date(s).toISOString(), new Date(e).toISOString()],
      start,
      finish,
    );
    active = true;
    try {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor('document.body.innerText.includes("Break-glass Access")', "Settings");
      await press("Change Freezes");
      await alert("Schedule unavailable");
      await press("Retry");
      await alert("Failed to load freeze windows");
      await press("Retry");
      await check("loaded", "No freeze windows yet.", "Failed to load");
      await press("Declare freeze");
      await field("freeze-title", "   ");
      await press("Declare freeze");
      await alert("Name is required");
      assert.deepEqual(writes, []);
      await field("freeze-title", "  Release  ");
      await field("freeze-reason", "  Deployment hold ");
      await field("freeze-start", start);
      await field("freeze-end", finish);
      await press("Declare freeze");
      await pending("Declaring…");
      assert.equal(writes.length, 1);
      declare.resolve();
      await alert("The window overlaps another freeze");
      assert.equal(await value("reason"), "  Deployment hold ");
      assert.equal(await value("end"), finish);
      await press("Declare freeze");
      await check("saved", "Deployment hold", "The window overlaps");
      await check("future", "Scheduled", "No freeze windows");
      const create = {
        method: "POST",
        url: path,
        body: { name: "Release", reason: "Deployment hold", startsAt: local[0], endsAt: local[1] },
      };
      assert.deepEqual(writes, [create, create]);
      await press("Declare freeze");
      await field("freeze-title", "Unsubmitted draft");
      await press("End now");
      await pending("Ending…");
      assert.equal(writes.length, 3);
      end.resolve();
      await check("ended", "Ended", "End now");
      assert.equal(await value("title"), "Unsubmitted draft");
      await press("Cancel");
      await press("Declare freeze");
      assert.equal(await value("title"), "");
      await press("Cancel");
      await press("Delete");
      await alert("Permission denied");
      await press("Delete");
      await check("deleted", "No freeze windows yet.", "Permission denied");
      assert.deepEqual(
        writes.slice(2).map(({ method, url }) => [method, url]),
        [
          ["POST", item + "/end"],
          ["DELETE", item],
          ["DELETE", item],
        ],
      );
      assert.equal(rows.length, 0);
      await press("Home");
      console.log(
        "Browser change freezes validated drafts, retries, pending, dates, permission errors and deletion passed",
      );
    } finally {
      declare.resolve();
      end.resolve();
      active = false;
    }
  }
  return { route, replay };
};
