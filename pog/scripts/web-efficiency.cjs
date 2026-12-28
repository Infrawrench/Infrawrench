const assert = require("node:assert/strict");
const samples = require("./tools.json");

module.exports = () => {
  const data = structuredClone(samples);
  const root = "/k8s-efficiency-reports",
    base = root + "/use";
  const run = data["POST " + base + "/run"];
  const calls = [];
  let active = false,
    failOptions = true,
    failCreate = true,
    failQuery = true;
  const refuse = (error) => Response.json({ error }, { status: 409 });
  const tag = "k8s_pod_label:Team + node";
  data[root + "/options"].labelKeys = [
    { group: "k8s_pod_label", keys: [{ key: tag, name: "Team" }] },
  ];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/org\/green/, "");
    if (!path.startsWith(root) && path !== "/cost-report-folders") return;
    const key = req.method + " " + path;
    const body =
      req.method === "GET" || req.method === "DELETE" || path.endsWith("/run")
        ? null
        : await req.json();
    calls.push([key, body, url.searchParams.get("tagKey")]);
    if (path === root + "/options" && failOptions) {
      failOptions = false;
      return refuse("Could not load clusters");
    }
    if (req.method === "GET" && Object.hasOwn(data, path)) return Response.json(data[path]);
    if (path.endsWith("/run")) return Response.json(run);
    if (key === "POST " + root + "/query") {
      if (failQuery) {
        failQuery = false;
        return refuse("Retry this run");
      }
      return Response.json({ ...run.result, currencies: [], includesLegacyRows: true });
    }
    if (key === "POST " + root || key === "PUT " + root + "/created") {
      if (failCreate) {
        failCreate = false;
        return refuse("Name already in use");
      }
      const entry = { ...data[base], ...body, id: "created" };
      data[root + "/created"] = entry;
      data[root] = [...data[root].filter((r) => r.id !== entry.id), entry];
      return Response.json(entry);
    }
    if (key === "DELETE " + root + "/created") {
      data[root] = data[root].filter((r) => r.id !== "created");
      return Response.json({ ok: true });
    }
    return refuse("Unexpected request " + key);
  }
  async function replay(evaluate, wait) {
    const { has, field, button, click, fill, ready, saved, close } = require("./web-cards.cjs")(
      evaluate,
      wait,
    );
    const dialog = 'document.querySelector("[role=dialog]")';
    const text = (label) => wait(has(label), "Missing " + label);
    const press = async (id) => {
      await wait(field(id) + "?.disabled===false", "Missing " + id);
      await evaluate(field(id) + ".click()");
    };
    const last = (key) => calls.findLast(([k]) => k === key);
    active = true;
    if (!(await evaluate(`!!${button("Kubernetes efficiency")}`))) await click("Costs");
    await click("Kubernetes efficiency");
    await text("Workload efficiency");
    await click("New report");
    await text("Could not load clusters");
    await text("Name the report.");
    await fill("eff-name", "Review");
    await click("Retry", dialog);
    await wait("!" + has("Could not load clusters"), "Options retry failed");
    await ready("eff-name", "Review");
    await fill("eff-description", "Namespace allocation");
    await fill("eff-folder", "prod");
    await fill("eff-range", "custom");
    await fill("eff-from", "2026-12-01");
    await fill("eff-to", "2026-12-07");
    await fill("eff-granularity", "week");
    await fill("eff-group", "label");
    await wait(`${button("Create report")}.disabled`, "Label key must be selected");
    await fill("eff-label", tag);
    await press("eff-edit-cpu");
    await press("eff-spread");
    await press("eff-allocated");
    await click("Add filter");
    await fill("eff-filter-0-dimension", "label");
    await fill("eff-filter-0-key", tag);
    await fill("eff-filter-0-operator", "not_in");
    await press("eff-filter-0-values");
    await click("Payments", dialog);
    assert.equal(last("GET " + root + "/values")[2], tag);
    await click("Add filter");
    await fill("eff-filter-1-dimension", "cluster");
    await press("eff-filter-1-values");
    await click("London", dialog);
    await click("Create report");
    await text("Name already in use");
    await fill("eff-name", "  Allocation review  ");
    await click("Create report");
    await saved("eff-name");
    const expected = {
      name: "Allocation review",
      description: "Namespace allocation",
      folderId: "prod",
      config: {
        version: 1,
        dateRange: { kind: "absolute", from: "2026-12-01", to: "2026-12-07" },
        granularity: "week",
        groupBy: "label",
        groupByLabelKey: tag,
        categories: ["cpu"],
        basis: "allocated",
        idle: "spread",
        filters: [
          { dimension: "tag", tagKey: tag, op: "not_in", values: ["Payments"] },
          { dimension: "account", op: "in", values: ["east"] },
        ],
      },
    };
    assert.deepEqual(last("POST " + root)[1], expected);
    await text("£225");
    await click("USD");
    await text("US$392");
    await click("payments");
    await text("US$112");
    await evaluate(`{
      window.__efficiencyFiles=[];
      window.__original=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=async function(){
        if(this.href.startsWith("blob:"))window.__efficiencyFiles.push([this.download,await (await fetch(this.href)).text()]);
      };void 0;
    }`);
    try {
      await click("Download CSV");
      await wait("window.__efficiencyFiles.length===1", "CSV");
      await click("CSV by period");
      await wait("window.__efficiencyFiles.length===2", "Period CSV");
      const files = await evaluate("window.__efficiencyFiles");
      assert.equal(files[0][0], "allocation-review-2026-12-01-2026-12-07.csv");
      assert.match(files[1][1], /2026-12-05/);
    } finally {
      await evaluate("HTMLAnchorElement.prototype.click=window.__original;void 0");
    }
    await press("eff-show-cpu");
    await text("Retry this run");
    assert.equal(last("POST " + root + "/query")[1].config.categories, undefined);
    await click("Refresh");
    await text("No Kubernetes cost");
    await text("unmeasured.");
    await click("Reset to saved");
    await text("US$392");
    await click("Edit");
    await ready("eff-name", expected.name);
    await ready("eff-label", tag);
    await ready("eff-filter-0-key", tag);
    await click("Remove filter 1");
    await fill("eff-group", "namespace");
    await press("eff-edit-cpu");
    await click("Save", dialog);
    await saved("eff-name");
    const updated = last("PUT " + root + "/created")[1];
    assert.equal(updated.config.groupByLabelKey, undefined);
    assert.equal(updated.config.categories, undefined);
    assert.deepEqual(updated.config.filters, [expected.config.filters[1]]);
    await click("Delete");
    await click("Cancel", dialog);
    assert.ok(!last("DELETE " + root + "/created"));
    await click("Delete");
    await click("Delete", dialog);
    await text("Workload efficiency");
    assert.ok(last("DELETE " + root + "/created"));
    await close();
    active = false;
    console.log(
      "Browser efficiency report creation, filters, retries, category overrides, currencies, CSV, editing and deletion passed",
    );
  }
  return { route, replay };
};
