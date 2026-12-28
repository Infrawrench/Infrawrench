const assert = require("node:assert/strict");
const fixtures = require("./tools.json");

module.exports = () => {
  const root = "/migration-estimates";
  const saved = new Map(fixtures[root].map((item) => [item.id, structuredClone(item)]));
  const writes = [];
  let rejectRename = true,
    rejectCreate = true,
    failRefresh = false;
  let fetching = 0;
  async function route(req) {
    const prefix = "/api/org/green" + root;
    const { pathname } = new URL(req.url);
    if (pathname !== prefix && !pathname.startsWith(prefix + "/")) return;
    const [, id, part] = pathname.slice(prefix.length).split("/");
    const entry = saved.get(id);
    if (req.method === "GET") {
      if (!id) return Response.json([...saved.values()]);
      if (id === "targets") return Response.json(fixtures[root + "/targets"]);
      if (!entry) return Response.json({ error: "Estimate not found." }, { status: 404 });
      if (part === "result") {
        fetching++;
        if (failRefresh) {
          failRefresh = false;
          return Response.json({ error: "Pricing unavailable" }, { status: 503 });
        }
        const data = structuredClone(
          fixtures[root + "/" + (id === "set" ? "set" : "move") + "/result"],
        );
        data.name = entry.name;
        data.estimateId = id;
        if (data.rows.length) {
          const row = data.rows[0],
            choice = entry.overrides.api;
          if (choice?.sizeId) row.target.sizeId = choice.sizeId;
          if (choice?.resourceTypeId) row.target.resourceTypeId = choice.resourceTypeId;
          row.target.overridden = Boolean(choice);
        }
        return Response.json(data);
      }
      if (part === "terraform") return Response.json(fixtures[root + "/move/terraform"]);
      return Response.json(entry);
    }
    const body = req.method === "DELETE" ? null : await req.json();
    writes.push({ method: req.method, id, part, body });
    if (!id && req.method === "POST") {
      if (rejectCreate) {
        rejectCreate = false;
        return Response.json({ error: "Estimate name in use" }, { status: 409 });
      }
      const created = { ...fixtures[root + "/move"], ...body, id: "new-estimate" };
      saved.set(created.id, created);
      return Response.json(created, { status: 201 });
    }
    if (!entry) return Response.json({ error: "Estimate not found." }, { status: 404 });
    if (req.method === "PUT" && !part) {
      if (rejectRename && entry.name !== body.name) {
        rejectRename = false;
        return Response.json({ error: "Name already exists" }, { status: 409 });
      }
      Object.assign(entry, body);
      return Response.json(entry);
    }
    if (req.method === "POST" && part === "scenario")
      return Response.json({ name: body.name ?? "Move to London" });
    if (req.method === "DELETE") {
      saved.delete(id);
      return new Response(null, { status: 204 });
    }
    return Response.json({ error: "Unexpected migration action" }, { status: 400 });
  }
  async function replay(evaluate, key) {
    const ui = require("./ui-replay.cjs")(evaluate, "migration");
    const { check, press, field, wait, run } = ui;
    await require("./migration-replay.cjs")(evaluate);
    assert.equal(writes.length, 0);
    await run(() =>
      [...document.querySelectorAll("button")].find((b) => b.innerText === "New estimate").focus(),
    );
    await press("New estimate");
    await wait("dialog open", () =>
      run(() => !!document.querySelector("dialog:modal #migration-name")),
    );
    assert.equal(
      await run(() => {
        const dialog = document.querySelector("dialog:modal");
        const name = dialog.querySelector("#migration-name");
        name.focus();
        [...document.querySelectorAll("button")]
          .find((b) => b.innerText === "New estimate")
          .focus();
        return document.activeElement === name;
      }),
      true,
      "An input behind the dialog could steal focus",
    );
    await key("Tab");
    assert.equal(await run(() => document.activeElement?.innerText), "Cancel");
    await key("Tab", true);
    assert.equal(await run(() => document.activeElement?.id), "migration-name");
    await key("Escape");
    await wait("focus returned to opener", () =>
      run(
        () =>
          !document.querySelector("dialog:modal") &&
          document.activeElement?.innerText === "New estimate",
      ),
    );
    await press("New estimate");
    await wait(
      "loaded pickers",
      (text) => text.includes("Choose a provider") && text.includes("Choose a service"),
    );
    const disabled = () =>
      run(
        () =>
          [...document.querySelectorAll("[role=dialog] button")].find(
            (b) => b.innerText === "Estimate",
          ).disabled,
      );
    assert.ok(await disabled());
    await field("migration-service", "payments");
    await field("migration-target", "gcp");
    await field("migration-region", "europe-west2");
    await press("Estimate");
    await check("reject", "Estimate name in use");
    await field("migration-name", "  UK rollout  ");
    await press("Estimate");
    await check("create", "No equivalent on Google Cloud");
    assert.equal(writes.length, 2);
    const input = {
      source: { kind: "service", serviceId: "payments" },
      name: "UK rollout",
      targetPluginId: "gcp",
      targetRegion: "europe-west2",
      overrides: {},
    };
    assert.deepEqual(writes[1].body, input);
    const priced = () =>
      wait(
        "fresh pricing",
        (text) =>
          text.includes("Refresh") &&
          text.includes("No equivalent on Google Cloud") &&
          !text.includes("Pricing…"),
      );
    await field("Target size", "small");
    await priced();
    assert.deepEqual(writes[2].body, { ...input, overrides: { api: { sizeId: "small" } } });
    await field("Target type", "managed");
    await priced();
    assert.deepEqual(writes[3].body, {
      ...input,
      overrides: { api: { resourceTypeId: "managed" } },
    });
    await field("migration-estimate-region", "us-east1");
    await priced();
    assert.deepEqual(writes[4].body, { ...writes[3].body, targetRegion: "us-east1" });
    await press("Rename");
    await field("Name", "Renamed");
    await press("Save");
    await check("reject-rename", "Name already exists");
    await field("Name", "  Renamed rollout ");
    await press("Save");
    await check("rename", "Renamed rollout", "Rename estimate");
    await priced();
    assert.deepEqual(writes[6].body, { ...writes[4].body, name: "Renamed rollout" });
    await press("Create scenario");
    await wait("scenario date", () =>
      run(() => !!document.getElementById("migration-scenario-date").value),
    );
    await field("migration-scenario-date", "2030-03-11");
    await field("migration-scenario-name", " New baseline ");
    await press("Create");
    await check("created scenario", "Created the scenario model New baseline");
    assert.deepEqual(writes[7], {
      method: "POST",
      id: "new-estimate",
      part: "scenario",
      body: { startDate: "2030-03-11", name: "New baseline" },
    });
    await press("Close");
    await field("migration-estimate-target", "azure");
    await priced();
    assert.deepEqual(writes[8].body, {
      ...input,
      targetPluginId: "azure",
      targetRegion: null,
      name: "Renamed rollout",
    });
    failRefresh = true;
    const count = fetching;
    await press("Refresh");
    await check("retry", "Pricing unavailable");
    await press("Refresh");
    await check("refreshed", "No equivalent on Google Cloud", "Pricing unavailable");
    assert.equal(fetching, count + 2);
    await press("Delete");
    await press("Delete");
    await check("deleted", "New estimate", "Renamed rollout");
    assert.deepEqual(writes[9], {
      method: "DELETE",
      id: "new-estimate",
      body: null,
      part: undefined,
    });
    assert.equal(writes.length, 10);
    console.log(
      "Browser migration provider, region, type, size, rename, scenario, tariff retry and delete passed",
    );
  }
  return { route, replay };
};
