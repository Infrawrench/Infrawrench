const assert = require("node:assert/strict");
const fixtures = require("./tools.json");
module.exports = () => {
  const base = "/resource-reports";
  const saved = new Map(fixtures[base].map((item) => [item.id, structuredClone(item)]));
  const folders = structuredClone(fixtures[base + "/folders"]);
  const writes = [];
  const queries = [];
  const requests = [];
  let failSave = true;
  let access;
  const share = "/sharing/resource_report/inventory";
  async function route(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/org\/green/, "");
    if (path === share) {
      if (req.method === "PUT") access = await req.json();
      return Response.json({
        ...require("./organization.json")[path],
        ...access,
        callerLevel: access ? "viewer" : "owner",
      });
    }
    if (path === "/cost-report-folders" && req.method === "POST") {
      const data = await req.json();
      const created = { ...data, id: "reports-folder" };
      folders.push(created);
      return Response.json(created);
    }
    if (path !== base && !path.startsWith(base + "/")) return;
    requests.push(req.method + " " + path + url.search);
    const id = path.split("/")[2];
    if (req.method === "GET") {
      if (!id) return Response.json([...saved.values()]);
      if (id === "folders") return Response.json(folders);
      if (id === "tag-values" && url.searchParams.get("key") === "slow") {
        await new Promise((r) => setTimeout(r, 700));
        return Response.json({ values: ["stale account"] });
      }
      const data = saved.get(id) ?? fixtures[path];
      if (!data) return Response.json({ error: "Missing report" }, { status: 404 });
      return Response.json(data);
    }
    if (id === "query" && req.method === "POST") {
      const query = await req.json();
      queries.push(query);
      const result = structuredClone(fixtures["POST " + path]);
      result.limit = query.limit;
      result.offset = query.offset;
      result.sort = query.config.sort ?? result.sort;
      result.columns = query.config.columns.map(
        (id) =>
          result.columns.find((col) => col.id === id) ?? {
            id,
            kind: id.split(":")[0],
            key: id.split(":").slice(1).join(":"),
            label: id,
          },
      );
      if (query.limit === 25) {
        result.total = 26;
        if (query.offset)
          result.rows = [{ ...result.rows[0], id: "extra", values: { "core:name": "page two" } }];
      }
      return Response.json(result);
    }
    if (id === "csv") {
      writes.push(["export", await req.json()]);
      return new Response("Name,Account\ncheckout,Payments\n", {
        headers: { "content-type": "text/csv" },
      });
    }
    if (req.method === "DELETE" && saved.has(id)) {
      writes.push(["delete", id]);
      saved.delete(id);
      return Response.json({ ok: true });
    }
    if ((req.method === "POST" && !id) || (req.method === "PUT" && saved.has(id))) {
      const body = await req.json();
      if (failSave) {
        failSave = false;
        return Response.json({ error: "Cannot save this report yet." }, { status: 409 });
      }
      const row = { ...body, id: id ?? "saved-report" };
      writes.push([req.method, row]);
      saved.set(row.id, row);
      return Response.json(row);
    }
    return Response.json({ error: "Unexpected request." }, { status: 400 });
  }

  async function replay(evaluate) {
    const { press, field, wait, run, delay } = require("./ui-replay.cjs")(evaluate, "reports");
    await require("./reports-replay.cjs")(evaluate);
    await press("Inventory and spend", true);
    await wait("loaded report", (t) => t.includes("warehouse"));
    await press("Share");
    await wait("owner permissions", (t) =>
      t.includes("Sharing decides who can open or edit this report."),
    );
    await field("sharing-access", "none");
    await press("Save");
    await wait("sharing saved", () => !!access);
    assert.equal(access.orgAccess, "none");
    assert.equal(access.grants.length, 1);
    await press("Share");
    await wait("viewer cannot change permissions", (t) =>
      t.includes("Only an owner of this report can change who it is shared with."),
    );
    assert.ok(await run(() => document.querySelector("#sharing-access").disabled));
    await press("Close");
    await press("Back to reports");
    await wait("ready to create", (t) => t.includes("Production databases"));
    await press("New report");
    await wait("rows", (t) => t.includes("warehouse"));
    await press("Columns");
    await field("Another tag key", "env:team");
    await press("Add");
    await field("Accrued cost over", "7d");
    await field("Cost basis", "amortized");
    await press("Move Tag: env:team up");
    await wait("valid columns", () =>
      run(() =>
        Array.from(document.querySelectorAll("button")).some(
          (b) => b.innerText.trim() === "Apply" && !b.disabled,
        ),
      ),
    );
    await press("Apply");
    await wait("custom columns", (t) => t.includes("Tag: env:team") && !t.includes("Shown ("));
    let config = queries.at(-1).config;
    assert.deepEqual(config.columns.slice(-2), ["tag:env:team", "cost:range"]);
    assert.equal(config.costBasis, "amortized");
    assert.equal(config.costRange.preset, "7d");
    await press("Filters");
    await press("Providers");
    await press("AWS (2)", true);
    await press("Accounts");
    await wait(
      "accounts limited to AWS",
      (t) => t.includes("Payments (2)") && !t.includes("Data platform (1)"),
    );
    await press("Payments (2)", true);
    await press("Resource types");
    await press("VPC (1)", true);
    await field("Name contains", "pay");
    await field("Created on or after", "2026-05-01");
    await field("Created on or before", "2026-04-01");
    await wait("invalid creation range", (t) => t.includes("Created from is after created to."));
    await field("Created on or after", "2026-03-01");
    await press("Add tag condition");
    await field("Tag key", "slow");
    await delay(250);
    await field("Tag key", "env");
    await press("Values");
    await wait("tag values", (t) => t.includes("2 available"));
    await delay(650);
    assert.ok(!(await run(() => document.body.innerText.includes("stale account"))));
    await press("prod", true);
    await wait("valid filters", () =>
      run(() =>
        Array.from(document.querySelectorAll("button")).some(
          (b) => b.innerText.trim() === "Apply" && !b.disabled,
        ),
      ),
    );
    await press("Apply");
    await wait("applied provider", () => queries.at(-1).config.filters.pluginIds.length === 1);
    config = queries.at(-1).config;
    assert.deepEqual(config.filters.tags, [
      { key: "env", source: "tag", op: "in", values: ["prod"] },
    ]);
    assert.deepEqual(config.filters.resourceTypes, [{ pluginId: "aws", resourceTypeId: "vpc" }]);
    assert.ok(requests.some((p) => p.includes("/options?types=aws%2Fvpc")));
    await field("Rows per page", "25");
    await wait("first page", (t) => t.includes("1 to 25 of 26"));
    await field("Select payments");
    await press("Next");
    await wait("next page", (t) => t.includes("26 to 26 of 26"));
    await field("Select page two");
    await press("Estimate migration (2)");
    await wait("selected across pages", (t) => t.includes("2 selected resources"));
    await press("Cancel");
    await press("Save report");
    await field("Name", "Resource audit");
    await field("Description", "Ops report");
    await field("New folder name", "Audit");
    await press("Add folder");
    await wait("selected created folder", () =>
      run(() => document.querySelector("#report-folder").value === "reports-folder"),
    );
    await press("Save");
    await wait("save failed", (t) => t.includes("Cannot save this report yet."));
    await press("Save");
    await wait(
      "saved",
      (t) => t.includes("Resource audit") && t.includes("Details") && !t.includes("Add folder"),
    );
    assert.deepEqual(writes[0], [
      "POST",
      {
        id: "saved-report",
        name: "Resource audit",
        description: "Ops report",
        folderId: "reports-folder",
        config: { ...config, pageSize: 25 },
      },
    ]);
    await wait("new table", (t) => t.includes("warehouse"));
    await press("Name", true);
    await wait("sort changed", (t) => t.includes("Name ▼"));
    await press("Save");
    await wait("updated", () => writes.length === 2);
    assert.equal(writes[1][1].config.sort.direction, "desc");
    await run(() => {
      const previous = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = async function () {
        HTMLAnchorElement.prototype.click = previous;
        const response = await fetch(this.href);
        window.__capturedReport = [
          this.download,
          response.headers.get("content-type"),
          await response.text(),
        ];
      };
    });
    await press("Export CSV");
    await wait("CSV download", () => run(() => !!window.__capturedReport));
    const [filename, mime, content] = await run(() => window.__capturedReport);
    assert.match(filename, /^resource-audit-\d{4}-\d{2}-\d{2}\.csv$/);
    assert.match(mime, /^text\/csv/);
    assert.equal(content, "Name,Account\ncheckout,Payments\n");
    assert.deepEqual(writes.at(-1), [
      "export",
      { name: "Resource audit", config: writes[1][1].config },
    ]);
    await press("Delete");
    await press("Delete");
    await wait(
      "deleted",
      (t) => t.includes("Production databases") && !t.includes("Resource audit"),
    );
    assert.deepEqual(writes.at(-1), ["delete", "saved-report"]);
    console.log(
      "Browser report sorting, pagination, selection, ordering, dynamic options, validation, stale tags, folders and CRUD passed",
    );
  }
  return { replay, route };
};
