const assert = require("node:assert/strict");
const fixtures = require("./tools.json");
module.exports = () => {
  const data = structuredClone(fixtures["/dashboards/cards"]);
  data.dashboard.id = "ops";
  data.widgets.forEach((w) => (w.dashboardId = "ops"));
  const queries = [];
  const writes = [];
  let failSave = true;
  let active = false;
  return {
    async route(req) {
      if (!active) return;
      const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
      const key = req.method + " " + path;
      if (key === "GET /dashboards/ops") return Response.json(data);
      if (key === "POST /dashboards/kpi") {
        const { config } = await req.json();
        queries.push(config);
        return Response.json(fixtures[key]);
      }
      if (key === "GET /business-metrics/usage-units")
        return Response.json({ units: [{ unit: "GB", usage: 5, services: ["Storage"] }] });
      if (key === "POST /dashboards/widgets") {
        const body = await req.json();
        writes.push([key, body]);
        const created = {
          ...body,
          id: "new-" + body.kind,
          gridX: data.widgets.length,
          gridY: 0,
          gridW: 2,
          gridH: 1,
        };
        data.widgets.push(created);
        return Response.json(created);
      }
      if (req.method === "PATCH" && path.startsWith("/dashboards/widgets/")) {
        const body = await req.json();
        writes.push([key, body]);
        if (failSave) {
          failSave = false;
          return Response.json({ error: "Save rejected" }, { status: 409 });
        }
        const widget = data.widgets.find((w) => w.id === path.split("/").at(-1));
        return Response.json(Object.assign(widget, body));
      }
      if (key in fixtures) return Response.json(fixtures[key]);
      if (req.method === "GET" && path in fixtures) return Response.json(fixtures[path]);
    },
    async replay(evaluate, wait) {
      active = true;
      const { has, field, button, click, fill, ready, add, saved, close, noSave } =
        require("./web-cards.cjs")(evaluate, wait);
      const dialog = 'document.querySelector("[role=dialog]")';
      const choose = async (key, value) => {
        await fill("chart-" + key, value);
        await ready("chart-" + key, value);
      };
      await click("Operations");
      await wait(
        has("Weekly review") + "&&" + has("1,530") + "&&" + has("vs previous period"),
        "Dashboard details",
      );
      await click("Edit text");
      await ready("card-title", "Operating guide");
      await fill("card-text", "x".repeat(20001));
      await noSave();
      await fill("card-title", "  Deployment  ");
      const note = "### Alerts\n\nCheck **production**\n\n- Record costs\n- Read `infra.log`";
      await fill("card-text", note);
      await click("Preview", dialog);
      await wait(dialog + '.innerText.includes("Record costs")', "No preview");
      assert.equal(await evaluate(dialog + '.innerText.includes("### Alerts")'), false);
      await click("Write", dialog);
      await ready("card-text", note);
      await click("Save", dialog);
      await wait(has("Save rejected"), "Text save failure");
      await ready("card-text", note);
      await click("Save", dialog);
      await saved("card-title");
      assert.deepEqual(writes.at(-1), [
        "PATCH /dashboards/widgets/card-text",
        { title: "Deployment", config: { version: 1, markdown: note } },
      ]);
      await wait(has("Deployment"), "Text not updated");
      await click("Edit KPI");
      await ready("chart-reportId", "monthly");
      await wait(dialog + '.innerText.includes("vs previous period")', "KPI preview");
      await choose("measure", "usage");
      await choose("usageUnit", "GB");
      await choose("aggregation", "daily_average");
      await choose("measure", "count");
      assert.equal(await evaluate(field("chart-aggregation") + ".disabled"), true);
      assert.equal(await evaluate(field("chart-aggregation") + ".value"), "sum");
      await choose("source", "commitments");
      await choose("measure", "savings");
      await choose("dateRange", "30d");
      await choose("source", "realized_savings");
      await choose("eventKind", "rightsizing");
      await choose("source", "budget");
      await ready("chart-budgetId", "b-api");
      await choose("measure", "remaining");
      await choose("upIsGood", "bad");
      await evaluate(field("card-compare") + ".click()");
      await wait(field("chart-source") + "?.disabled===false", "Comparison setting");
      await fill("card-title", "Available");
      await click("Save", dialog);
      await saved("card-title");
      assert.deepEqual(writes.at(-1), [
        "PATCH /dashboards/widgets/card-kpi",
        {
          title: "Available",
          config: {
            version: 1,
            source: { kind: "budget", budgetId: "b-api", measure: "remaining" },
            upIsGood: false,
            comparePreviousPeriod: false,
          },
        },
      ]);
      await wait(has("Available"), "KPI not updated");
      await click("Edit");
      await ready("chart-months", "3");
      await choose("months", "6");
      await choose("grouping", "costCentre");
      await click("Save", dialog);
      await saved("card-title");
      assert.deepEqual(writes.at(-1), [
        "PATCH /dashboards/widgets/card-realized_savings",
        { title: "Optimization", config: { version: 1, months: 6, grouping: "costCentre" } },
      ]);
      await wait(has("Last 6 months, by cost centre"), "Savings not updated");
      await add("Saved report");
      await wait(has("Compute trend"), "No report choices");
      assert.equal(await evaluate(dialog + '.innerText.includes("Production costs")'), false);
      await click("Compute trend", dialog);
      await wait("!" + dialog, "Picker did not close");
      assert.deepEqual(writes.at(-1), [
        "POST /dashboards/widgets",
        {
          dashboardId: "ops",
          kind: "cost_report",
          title: "Compute trend",
          config: { version: 1, reportId: "compute" },
        },
      ]);
      await wait(has("Compute trend"), "Saved report did not appear");
      await add("KPI");
      await ready("chart-reportId", "compute");
      await click("Cancel", dialog);
      await add("Realized savings");
      await ready("chart-months", "12");
      await click("Cancel", dialog);
      await add("Text");
      await ready("card-text", "");
      await fill("card-text", "New note");
      await click("Save", dialog);
      await saved("card-title");
      assert.deepEqual(writes.at(-1), [
        "POST /dashboards/widgets",
        {
          dashboardId: "ops",
          kind: "text",
          title: "",
          config: { version: 1, markdown: "New note" },
        },
      ]);
      assert.ok(
        queries.some((q) => q.source.kind === "budget" && q.source.measure === "remaining"),
      );
      await close();
      active = false;
      console.log(
        "Browser KPI sources, previews, Markdown limits and retry, savings, report exclusion and card defaults passed",
      );
    },
  };
};
