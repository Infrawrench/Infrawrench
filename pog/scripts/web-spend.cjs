const assert = require("node:assert/strict");
const fixtures = require("./tools.json");

module.exports = () => {
  const data = structuredClone(fixtures["/dashboards/spend"]);
  data.id = "ops";
  data.widgets.forEach((w) => (w.dashboardId = "ops"));
  const budgets = structuredClone(fixtures["/budgets"]);
  const annotations = [];
  const queries = [];
  const writes = [];
  const orders = [];
  let failPin = true;
  let active = false;
  return {
    async route(req) {
      if (!active) return;
      const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
      const key = req.method + " " + path;
      if (key === "GET /dashboards/ops") return Response.json(data);
      if (key === "POST /dashboards/ops/reorder") {
        const body = await req.json();
        orders.push(body);
        for (const widget of data.widgets)
          widget.gridX = body.cards.findIndex((card) => card.id === widget.id);
        return Response.json({ ok: true });
      }
      if (key === "GET /budgets") return Response.json(budgets);
      if (key === "GET /cost-annotations") return Response.json({ annotations });
      if (
        key === "POST /costs/query" ||
        key.endsWith("/unit-costs") ||
        key.endsWith("/usage-unit-costs")
      ) {
        queries.push([path, await req.json()]);
        return Response.json(fixtures[key]);
      }
      if (req.method === "GET") {
        if (path in fixtures) return Response.json(fixtures[path]);
        if (path === "/business-metrics") return Response.json({ metrics: [] });
        if (["/cost-scenarios", "/saved-cost-filters", "/alert-email"].includes(path))
          return Response.json(require("./organization.json")[path] ?? []);
        return;
      }
      if (!/^\/(cost-annotations|budgets|dashboards\/widgets)(\/|$)/.test(path)) return;
      const body = req.method === "DELETE" ? {} : await req.json();
      writes.push([key, body]);
      if (key === "POST /cost-annotations") {
        const note = { ...body, id: "note-1", createdAt: "2026-12-08T00:00:00Z" };
        annotations.push(note);
        return Response.json(note);
      }
      if (key === "PUT /cost-annotations/note-1")
        return Response.json(Object.assign(annotations[0], body));
      if (key === "DELETE /cost-annotations/note-1") {
        annotations.pop();
        return Response.json({ ok: true });
      }
      if (key === "PATCH /dashboards/widgets/w-spend")
        return Response.json(Object.assign(data.widgets[0], body));
      if (key === "PUT /budgets/b-api") return Response.json(Object.assign(budgets[0], body));
      if (key === "POST /budgets") {
        const b = { ...budgets[0], ...body, id: "b-extra" };
        budgets.push(b);
        return Response.json(b);
      }
      if (key === "POST /dashboards/widgets") {
        if (failPin) {
          failPin = false;
          return Response.json({ error: "Could not pin budget" }, { status: 409 });
        }
        return Response.json({ ...body, id: "w-extra" });
      }
      return Response.json({ error: "Unknown action" }, { status: 400 });
    },
    async replay(evaluate, wait, debuggerSession) {
      const { has, field, button, click, fill, ready, add, saved, close, noSave } =
        require("./web-cards.cjs")(evaluate, wait);
      active = true;
      await click("Operations");
      await wait(
        has("0.5168") + " && " + has("Traffic and spend") + " && " + has("304"),
        "Costs and units did not load",
      );
      const query = (path) => queries.find(([p]) => p === path)?.[1];
      assert.equal(query("/business-metrics/usage-unit-costs").usageUnit, "GB");
      assert.equal(query("/business-metrics/requests/unit-costs").mode, "raw_metric");
      await require("./web-card-order.cjs")(evaluate, wait, data.widgets, orders);
      await click("Download unit costs");
      await wait(has("Download CSV") + " && " + has("Download NDJSON"), "Export menu");
      await click("Download unit costs");
      const drill = "cost-drill-wg-w-spend";
      await fill(drill, "aws");
      await wait("!!" + button("All"), "Drill breadcrumbs");
      assert.ok(
        queries.some(
          ([p, body]) =>
            p === "/costs/query" &&
            body.groupBy === "service" &&
            body.filters[0]?.values[0] === "aws",
        ),
      );
      await click("All");
      await wait("!" + button("All"), "Drill reset");
      await click("+ Annotate");
      await ready("annotation-start", "2026-12-07");
      await fill("annotation-note", "Fleet migration");
      await evaluate(field("annotation-multiple") + ".click()");
      await fill("annotation-end", "2026-12-01");
      await noSave();
      await fill("annotation-end", "2026-12-08");
      await click("Save");
      await saved("annotation-note");
      assert.deepEqual(writes.at(-1), [
        "POST /cost-annotations",
        {
          startDate: "2026-12-07",
          endDate: "2026-12-08",
          text: "Fleet migration",
          costReportId: null,
        },
      ]);
      await wait(has("Fleet migration"), "Annotation rail did not refresh");
      await evaluate(`document.querySelector('[aria-label^="Annotation 1,"]').click()`);
      await click("Edit");
      await ready("annotation-note", "Fleet migration");
      await fill("annotation-note", "Deployment");
      await click("Save");
      await saved("annotation-note");
      assert.equal(writes.at(-1)[0], "PUT /cost-annotations/note-1");

      await click("Edit widget");
      await ready("chart-title", "Cloud providers");
      await ready("chart-from", "2026-12-01");
      // Exercise an actual wheel event in a window shorter than the form's
      // maximum height. A centered, oversized panel can hide both ends.
      const width = await evaluate("innerWidth");
      await debuggerSession.sendCommand("Emulation.setDeviceMetricsOverride", {
        width,
        height: 450,
        deviceScaleFactor: 1,
        mobile: false,
      });
      try {
        const dialog = field("chart-title") + ".closest('dialog')";
        const panel = field("chart-title") + ".closest('.overflow-y-auto')";
        const titleTop = field("chart-title") + ".getBoundingClientRect().top";
        const saveBottom = button("Save", dialog) + ".getBoundingClientRect().bottom";
        await wait("innerHeight === 450", "Short viewport did not apply");
        assert.ok(await evaluate(titleTop + " >= 0"), "Title unreachable above the viewport");
        assert.ok(await evaluate(saveBottom + " > innerHeight"), "Expected a long form");
        const wheel = (deltaY) =>
          debuggerSession.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x: width / 2,
            y: 225,
            deltaX: 0,
            deltaY,
          });
        await wheel(1500);
        await wait(saveBottom + " <= innerHeight", "Save unreachable at bottom of modal");
        assert.ok(await evaluate(panel + ".scrollTop > 0"));
        assert.equal(await evaluate(dialog + ".scrollTop"), 0);
        await wheel(-1500);
        await wait(panel + ".scrollTop === 0", "Cannot scroll back to the title");
      } finally {
        await debuggerSession.sendCommand("Emulation.clearDeviceMetricsOverride");
      }
      assert.equal(await evaluate(field("chart-costBasis") + ".disabled"), true);
      await fill("chart-title", "Daily bill");
      await fill("chart-chartType", "line");
      await ready("chart-chartType", "line");
      await click("Query");
      await fill("chart-query", "provider =");
      await noSave();
      await wait(has("Expected a quoted value"), "Invalid filter warning");
      const beforeQuerySave = writes.length;
      await evaluate(button("Save") + ".click()");
      assert.equal(writes.length, beforeQuerySave, "Invalid query changed the chart");
      await fill("chart-query", "provider = 'aws'");
      await wait("!" + has("Expected a quoted value"), "Corrected query still has an error");
      assert.equal(
        await evaluate(button("Save") + ".disabled"),
        false,
        "A valid filter should be ready immediately",
      );
      await click("Save");
      await saved("chart-title");
      const [action, update] = writes.at(-1);
      assert.equal(action, "PATCH /dashboards/widgets/w-spend");
      assert.equal(update.title, "Daily bill");
      assert.equal(update.config.chartType, "line");
      assert.equal(update.config.filters[0].values[0], "aws");
      await wait(has("Daily bill"), "Title did not refresh");
      await click("Edit budget");
      await ready("budget-amount", "1000");
      await fill("budget-amount", "1024.42");
      await click("Save");
      await saved("budget-title");
      assert.equal(writes.at(-1)[0], "PUT /budgets/b-api");
      assert.equal(writes.at(-1)[1].amountCents, 102442);
      await add("New budget");
      await fill("budget-title", "Data");
      await click("Save");
      await wait(has("Could not pin budget"), "Missing budget pin failure");
      await click("Retry adding card");
      await wait("!" + has("Could not pin budget"), "Budget pin retry did not close");
      assert.equal(writes.filter(([path]) => path === "POST /budgets").length, 1);
      assert.deepEqual(writes.at(-1), [
        "POST /dashboards/widgets",
        {
          dashboardId: "ops",
          kind: "budget",
          title: "Data",
          config: { version: 1, budgetId: "b-extra" },
        },
      ]);
      await close();
      active = false;
      console.log(
        "Browser cost drills, unit costs, annotations, query validation, budget edit and pin recovery passed",
      );
    },
  };
};
