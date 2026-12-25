const assert = require("node:assert/strict");
const samples = require("./tools.json");

module.exports = () => {
  const data = structuredClone(samples);
  const reports = data["/cost-reports"],
    folders = data["/cost-report-folders"];
  const base = "/cost-reports/monthly",
    jobs = "/costs/exports/jobs";
  const writes = [],
    reads = [];
  const reject = (message) => Response.json({ error: message }, { status: 409 });
  let active = false,
    rejectMove = true,
    rejectSave = true;
  const costJob = (id, source) => ({
    ...source,
    id,
    source: {
      reportName: reports[0].name,
      reportId: "monthly",
      kind: "report",
      unitCostMetric: null,
    },
    status: "queued",
    progress: 0,
    fileName: "export." + source.format,
    rowCount: 0,
    byteCount: 0,
  });
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/org\/green/, "");
    const key = req.method + " " + path;
    if (req.method === "GET") {
      reads.push(path + url.search);
      if (path === "/dashboards") return Response.json([{ id: "ops", name: "Operations" }]);
      if (path === base + "/pdf") return new Response("%PDF-1.4\nReport\n");
      if (path.startsWith(jobs + "/")) {
        const job = data[jobs].jobs.find((j) => j.id === path.split("/")[4]);
        if (path.endsWith("/download")) return new Response('{"total":10}\n');
        if (!job) return reject("Missing job");
        return Response.json(
          Object.assign(job, { progress: 1, status: "succeeded", byteCount: 13, rowCount: 1 }),
        );
      }
      if (path === "/cost-scenarios")
        return Response.json({
          models: [
            { id: "a", name: "Plan A" },
            { id: "b", name: "Plan B" },
          ],
        });
      if (path === "/business-metrics")
        return Response.json({ metrics: [{ id: "requests", name: "Requests", unit: "request" }] });
      if (Object.hasOwn(data, path)) return Response.json(data[path]);
      return;
    }
    const body = req.method === "DELETE" ? null : await req.json();
    writes.push([key, body]);
    if (key === "POST /costs/focus-export") return new Response("date,value\n2026-12-01,11\n");
    if (key === "POST " + jobs) {
      const job = costJob("job" + (1 + data[jobs].jobs.length), body);
      data[jobs].jobs.unshift(job);
      return Response.json(job);
    }
    if (path.startsWith(jobs + "/") && req.method === "DELETE") {
      return Response.json(
        Object.assign(
          data[jobs].jobs.find((j) => path === jobs + "/" + j.id),
          { status: "cancelled" },
        ),
      );
    }
    if (key === "POST /cost-reports/bulk") {
      if (rejectMove && body.action === "move") {
        rejectMove = false;
        return reject("Move rejected");
      }
      if (body.action === "move")
        for (const r of reports)
          if (body.reportIds.includes(r.id)) r.folderId = body.targetFolderId;
      if (body.action === "delete")
        for (const id of body.reportIds)
          reports.splice(
            reports.findIndex((r) => r.id === id),
            1,
          );
      return Response.json({ ok: true });
    }
    if (key === "POST /cost-reports") {
      if (rejectSave) {
        rejectSave = false;
        return reject("Report rejected");
      }
      const created = { ...body, id: "copy" + reports.length, placements: [] };
      reports.push(created);
      return Response.json(created);
    }
    if (key === "POST /cost-report-folders") {
      const created = { ...body, id: "design" };
      folders.push(created);
      return Response.json(created);
    }
    if (key === "POST /dashboards/widgets") {
      reports.find((r) => r.id === body.config.reportId).placements = [
        { dashboardName: "Operations", dashboardId: "ops", widgetId: "placement" },
      ];
      return Response.json({ ...body, id: "placement" });
    }
    if (key === "DELETE /dashboards/widgets/placement") {
      for (const r of reports) r.placements = [];
      return Response.json({ ok: true });
    }
    if (key === "PUT " + base + "/anomaly-alert") {
      const row = { ...body, id: "alert", reportId: "monthly", recent: [] };
      data["/cost-report-anomaly-alerts"].alerts = [row];
      return Response.json(row);
    }
    if (key === "DELETE " + base + "/anomaly-alert") {
      data["/cost-report-anomaly-alerts"].alerts = [];
      return Response.json({ ok: true });
    }
    if (key === "POST /cost-annotations") {
      const item = { ...body, id: "note" };
      data["/cost-annotations"].annotations.push(item);
      return Response.json(item);
    }
    if (key === "POST " + base + "/notifications") {
      const item = { ...body, id: "delivery" };
      data[path].push(item);
      return Response.json(item);
    }
    if (key === "POST " + base + "/notifications/delivery/send")
      return Response.json({ attempted: 1, succeeded: 1 });
    if (key === "DELETE " + base + "/notifications/delivery") {
      data[base + "/notifications"] = [];
      return Response.json({ ok: true });
    }
    if (key === "POST " + base + "/forecasts") {
      const item = { ...body, id: "forecast" };
      data[path].forecasts.push(item);
      return Response.json(item);
    }
    if (key === "POST " + base + "/forecasted-costs") {
      const f = data[base + "/forecasts"].forecasts[0];
      const seed = data[key];
      const points = [1, 2, 3].map((i) => ({
        day: "2026-12-0" + i,
        expected: i * 2,
        low: i,
        high: i * 3,
      }));
      const baseline = { ...seed.baseline, points };
      const forecasts = f
        ? [{ ...baseline, forecastId: f.id, name: f.name, isDefault: f.isDefault }]
        : [];
      return Response.json({
        ...seed,
        confidenceLevel: body.confidenceLevel,
        baseline,
        forecast: forecasts[0] ?? baseline,
        forecasts,
        lastObservedDay: "2026-11-30",
        to: body.to ?? "2027-02-28",
      });
    }
    if (key === "DELETE " + base + "/forecasts/forecast") {
      data[base + "/forecasts"].forecasts = [];
      return Response.json({ ok: true });
    }
    if (key === "PUT " + base + "/forecasts/forecast")
      return Response.json(Object.assign(data[base + "/forecasts"].forecasts[0], body));
    if (key === "PUT " + base) return Response.json(Object.assign(reports[0], body));
    if (Object.hasOwn(data, key)) return Response.json(data[key]);
    return reject("Unexpected report call " + key);
  }

  async function replay(evaluate, wait, debuggerApi) {
    const { has, field, button, click, fill, ready, saved, close } = require("./web-cards.cjs")(
      evaluate,
      wait,
    );
    const dialog = 'document.querySelector("[role=dialog]")';
    const waitText = async (label) => wait(has(label), "Missing " + label);
    const check = async (id, shift = false) => {
      const el = field(id);
      await wait(el + "?.disabled===false", "Checkbox " + id);
      const { x, y } = await evaluate(
        `(()=>{const el=${el};el.scrollIntoView({block:"center"});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
      );
      for (const type of ["mousePressed", "mouseReleased"])
        await debuggerApi.sendCommand("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "left",
          modifiers: shift ? 8 : 0,
          clickCount: 1,
        });
    };
    const key = async (id, k, ctrl = false) =>
      evaluate(
        `${field(id)}.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:${JSON.stringify(k)},ctrlKey:${ctrl}}))`,
      );
    const last = (route) => writes.filter((w) => w[0] === route).at(-1)?.[1];
    active = true;
    await click("Costs");
    await click("Reports");
    await waitText("Saved cost graphs");
    const first = "select-report/monthly",
      end = "select-report/storage";
    await check(first);
    await waitText("1 selected");
    await check(end, true);
    await waitText("5 selected");
    await key(first, "Escape");
    await waitText("Shift-click");
    await key(first, "a", true);
    await waitText("5 selected");
    await key(first, "m");
    await waitText("Top level (no folder)");
    assert.equal(await evaluate(button("Platform", dialog) + ".disabled"), true);
    await click("Cancel", dialog);
    await key(first, "Delete");
    await waitText("Everything is deleted together");
    await click("Cancel", dialog);
    await click("Clear");
    await waitText("Shift-click");
    const drag = async (from, to) => {
      await evaluate(`(()=>{
        const dataTransfer=new DataTransfer();
        const source=${field(from)}.closest('[draggable="true"]');
        const dest=${button(to)};
        const event=(el,name)=>el.dispatchEvent(new DragEvent(name,{bubbles:true,cancelable:true,dataTransfer}));
        event(source,"dragstart");event(dest,"dragover");event(dest,"drop");event(source,"dragend");
      })()`);
    };
    await check(end);
    await waitText("1 selected");
    await drag(end, "Top level");
    await waitText("Move rejected");
    assert.equal(await evaluate(field(end) + ".checked"), true);
    await click("Dismiss");
    await drag(end, "Top level");
    await waitText("Shift-click");
    assert.deepEqual(last("POST /cost-reports/bulk"), {
      action: "move",
      targetFolderId: null,
      reportIds: ["storage"],
      folderIds: [],
    });
    await check(first);
    await waitText("1 selected");
    await drag(end, "Platform");
    await waitText("1 report");
    assert.equal(await evaluate(field(first) + ".checked"), true);
    assert.equal(last("POST /cost-reports/bulk").targetFolderId, "prod");
    await click("Clear");
    await waitText("Shift-click");
    await click("Move");
    await waitText("Top level (no folder)");
    await click("Engineering", dialog);
    await wait("!" + dialog, "Move still open");
    await waitText("Select contents");
    assert.equal(last("PUT " + base).folderId, "eng");
    await click("New folder");
    await fill("report-name", "Design");
    await click("Save", dialog);
    await waitText("DESIGN");
    assert.deepEqual(last("POST /cost-report-folders"), { name: "Design", parentFolderId: null });
    await click("Dashboards");
    await click("Add", dialog);
    await click("Remove", dialog);
    await wait(button("Add", dialog) + "?.disabled===false", "Placement not removed");
    await click("Done", dialog);
    assert.equal(last("POST /dashboards/widgets").kind, "cost_report");
    assert.equal(last("DELETE /dashboards/widgets/placement"), null);
    await wait("!" + dialog, "Placement still open");
    await click("Production costs");
    await waitText("No anomaly alert on this report yet.");
    await waitText("Automatic (trend)");
    await ready("forecast-horizon", "90");
    assert.ok(reads.includes("/cost-annotations?reportId=monthly"));
    await evaluate(`{
      window.__exports=[];
      window.__saveLink=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=async function(){
        if(!this.href.startsWith('blob:'))return;
        window.__exports.push([this.download,await (await fetch(this.href)).text()]);
      };
      void 0;
    }`);
    await click("Download PDF");
    await wait("window.__exports.length===1", "PDF not downloaded");
    await click("Download FOCUS CSV");
    await wait("window.__exports.length===2", "FOCUS not downloaded");
    assert.equal(await evaluate("window.__exports[0][1]"), "%PDF-1.4\nReport\n");
    assert.equal(
      await evaluate("window.__exports[1][0]"),
      "focus-production-costs-2026-12-01-to-2026-12-07.csv",
    );
    assert.equal(last("POST /costs/focus-export").from, "2026-12-01");
    await click("Export…");
    await ready("export-from", "2026-12-01");
    await fill("export-from", "2026-12-10");
    await wait(button("Start export") + ".disabled", "Inverted dates");
    await fill("export-from", "2026-12-01");
    await fill("export-format", "ndjson");
    await click("Start export", dialog);
    await waitText("Queued");
    await click("Close", dialog);
    await waitText("Export ready");
    await click("Export ready: Download");
    await wait("window.__exports.length===3", "Export not downloaded");
    assert.deepEqual(await evaluate("window.__exports[2]"), ["export.ndjson", '{"total":10}\n']);
    await evaluate("HTMLAnchorElement.prototype.click=window.__saveLink;void 0");
    assert.deepEqual(last("POST " + jobs), {
      reportId: "monthly",
      format: "ndjson",
      from: "2026-12-01",
      to: "2026-12-07",
    });
    await click("Export…");
    await ready("export-from", "2026-12-01");
    await fill("export-format", "focus-1.3");
    await click("Start export", dialog);
    await click("Cancel", dialog);
    await waitText("Cancelled");
    assert.equal(last("POST " + jobs).focusVersion, "1.3");
    assert.equal(last("DELETE " + jobs + "/job2"), null);
    await click("Close", dialog);
    await fill("forecast-horizon", "30");
    await waitText("2026-12-30, projected");
    assert.deepEqual(last("POST " + base + "/forecasted-costs"), {
      all: true,
      confidenceLevel: 80,
      to: "2026-12-30",
    });
    await fill("forecast-level", "95");
    await waitText("95% range");
    await click("New forecast");
    await ready("forecast-name", "");
    await click("Save", dialog);
    await waitText("A forecast needs a name");
    await fill("forecast-name", "Adoption");
    await fill("forecast-driver", "requests");
    await fill("forecast-scenario", "a");
    await click("Add", dialog);
    await wait(button("Move Plan A down", dialog) + "?.disabled===true", "First scenario");
    await fill("forecast-scenario", "b");
    await click("Add", dialog);
    await click("Move Plan B up", dialog);
    await wait(button("Move Plan B up", dialog) + "?.disabled===true", "Scenario order");
    await check("forecast-preferred");
    await click("Save", dialog);
    await saved("forecast-name");
    await waitText("Adoption");
    assert.deepEqual(last("POST " + base + "/forecasts"), {
      name: "Adoption",
      description: null,
      scenarioModelIds: ["b", "a"],
      driverMetricId: "requests",
      isDefault: true,
    });
    await click("Unset default");
    await waitText("Make default");
    assert.equal(last("PUT " + base + "/forecasts/forecast").isDefault, false);
    await click("Delete", button("Make default") + ".parentElement");
    await click("Delete", dialog);
    await waitText("Only the automatic forecast");
    assert.equal(last("DELETE " + base + "/forecasts/forecast"), null);
    await click("Add annotation");
    await ready("annotation-note", "");
    assert.equal(await evaluate(field("annotation-report") + ".checked"), true);
    await fill("annotation-start", "2026-12-03");
    await fill("annotation-note", "Deployment note");
    await click("Save", dialog);
    await saved("annotation-note");
    await waitText("This report");
    assert.deepEqual(last("POST /cost-annotations"), {
      startDate: "2026-12-03",
      endDate: null,
      text: "Deployment note",
      costReportId: "monthly",
    });
    await click("Add annotation");
    await ready("annotation-note", "");
    await check("annotation-org");
    await fill("annotation-note", "Organization note");
    await click("Save", dialog);
    await saved("annotation-note");
    await waitText("Org-wide");
    assert.equal(last("POST /cost-annotations").costReportId, null);
    await click("New schedule");
    await ready("delivery-cadence", "weekly");
    assert.equal(await evaluate("!!" + field("delivery-attach")), false);
    await fill("delivery-cadence", "monthly");
    await fill("delivery-emails", "finance@example.test");
    await click("Create", dialog);
    await saved("delivery-emails");
    await waitText("Send now");
    const schedule = last("POST " + base + "/notifications");
    assert.deepEqual(schedule.emailRecipients, ["finance@example.test"]);
    assert.equal(schedule.cadence, "monthly");
    assert.equal("attachPdf" in schedule, false);
    await click("Send now");
    await waitText("Sent to 1 of 1");
    await click("Delete", button("Send now") + ".parentElement");
    await click("Delete", 'document.querySelector("[role=alertdialog]")');
    await waitText("No scheduled delivery.");
    assert.equal(last("DELETE " + base + "/notifications/delivery"), null);
    await click("Set up");
    await waitText("Pick at least one destination");
    await fill("report-alert-sigmas", "2.5");
    await fill("report-alert-floor", "6.78");
    await check("report-alert-push");
    await wait(field("report-alert-push") + ".checked", "Mobile push was not selected");
    await click("Save");
    await waitText("2.5 standard deviations");
    const alert = last("PUT " + base + "/anomaly-alert");
    assert.deepEqual(alert, {
      enabled: true,
      sigmas: 2.5,
      minDeltaCents: 678,
      destinations: [{ kind: "push" }],
    });
    await click(
      "Edit",
      '[...document.querySelectorAll("button")].filter(b=>b.innerText==="Edit").at(-1).parentElement',
    );
    await click("Delete alert");
    await waitText("and its history?");
    await click("Delete", field("report-alert-enabled") + ".parentElement.parentElement");
    await waitText("No anomaly alert on this report yet.");
    assert.equal(last("DELETE " + base + "/anomaly-alert"), null);
    await click("All reports");
    await waitText("Saved cost graphs");
    await click("New report");
    await ready("chart-groupBy", "provider");
    await click("Save", dialog);
    await waitText("A report needs a name");
    await fill("chart-title", "Monthly overview");
    await click("Save", dialog);
    await waitText("Report rejected");
    assert.equal(await evaluate(field("chart-title") + ".value"), "Monthly overview");
    await click("Save", dialog);
    await saved("chart-title");
    await waitText("All reports");
    assert.equal(last("POST /cost-reports").name, "Monthly overview");
    assert.equal(last("POST /cost-reports").config.groupBy, "provider");
    await click("All reports");
    await waitText("Saved cost graphs");
    await click("Production costs");
    await waitText("Automatic (trend)");
    await fill("cost-drill-report-detail", "aws");
    await click("Save as new report");
    await waitText("Production costs › AWS");
    const copy = last("POST /cost-reports");
    assert.equal(copy.name, "Production costs › AWS");
    assert.equal(copy.config.groupBy, "service");
    assert.equal(copy.config.filters[0].values[0], "aws");
    assert.equal(copy.folderId, "eng");
    await close();
    active = false;
    console.log(
      "Browser cost report selection, drag, placement, exports, forecasts, annotations, delivery, alerts, new reports and drills passed",
    );
  }
  return { route, replay };
};
