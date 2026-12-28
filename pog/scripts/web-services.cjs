const assert = require("node:assert/strict");
const fixtures = require("./tools.json");
const settings = require("./organization.json");

module.exports = () => {
  const cards = require("./web-scorecards.cjs")();
  let service = structuredClone(fixtures["/services/payments"]);
  let created;
  const writes = [];
  let failOnce = true;
  const choices = [
    {
      id: "network",
      displayName: "payments",
      pluginId: "aws",
      resourceTypeId: "vpc",
      pluginDisplayName: "AWS",
    },
    {
      id: "warehouse",
      displayName: "Data warehouse",
      pluginId: "aws",
      resourceTypeId: "database",
      pluginDisplayName: "AWS",
    },
    {
      id: "backups",
      displayName: "Cold backups",
      pluginId: "azure",
      resourceTypeId: "storage",
      pluginDisplayName: "Azure",
    },
  ];
  function toMember(id) {
    const row = choices.find((c) => c.id === id);
    return {
      ...service.members[0],
      resourceName: row.displayName,
      resourceId: id,
      pluginId: row.pluginId,
      resourceTypeId: row.resourceTypeId,
      source: "manual",
      ruleIndex: null,
    };
  }
  let active = false;
  async function route(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/org\/green/, "");
    if (path === "/services") active = true;
    if (!active || !url.pathname.startsWith("/api/org/green/")) return;
    if (path === "/search" && url.searchParams.get("kinds") === "resource") {
      const q = url.searchParams.get("q")?.toLowerCase() || "";
      if (q === "groups") return Response.json(choices);
      return Response.json(q ? choices.filter((r) => r.displayName.toLowerCase().includes(q)) : []);
    }
    if (path.startsWith("/scorecards")) return cards.route(req);
    if (path === "/virtual-tags")
      return Response.json([
        {
          key: "cost_owner",
          name: "Cost owner",
          defaultValue: "Unknown",
          rules: [{ kind: "value", value: "Billing", allocations: [{ value: "Fulfilment" }] }],
          status: {
            stats: { currencies: [{ topValues: [{ value: "Billing" }, { value: "Reports" }] }] },
          },
        },
      ]);
    if (path === "/accounts")
      return Response.json([
        { id: "example", pluginId: "aws", displayName: "Staging" },
        { id: "offsite", pluginId: "azure", displayName: "Offsite" },
      ]);
    if (req.method === "GET") {
      if (path === "/services/payments") return Response.json(service);
      if (path === "/services/new-id") return Response.json(created);
      if (path.startsWith("/services/new-id/"))
        return Response.json(fixtures[path.replace("new-id", "archive")]);
      if (
        /^\/(services|scorecards|ownership\/members|tag-keys|virtual-tags|slos|runbooks|on-call\/schedules)(\/|$)/.test(
          path,
        )
      ) {
        const reply = fixtures[path] ?? settings[path];
        if (reply) return Response.json(reply);
      }
      return;
    }
    if (!path.startsWith("/services")) return;
    const body = req.method === "DELETE" ? null : await req.json();
    writes.push({ action: req.method + " " + path + url.search, body });
    if (path === "/services" && req.method === "POST") {
      created = {
        service: {
          ...fixtures["/services/archive"].service,
          ...body,
          id: "new-id",
          slug: body.slug ?? "reporting",
        },
        members: [],
        excluded: [],
      };
      return Response.json(created.service);
    }
    const id = path.split("/")[2];
    const detail = id === "new-id" ? created : service;
    if (req.method === "PATCH") {
      Object.assign(detail.service, body);
      return Response.json(detail.service);
    }
    if (req.method === "POST" && path.endsWith("/members")) {
      if (id === "new-id" && failOnce) {
        failOnce = false;
        return Response.json({ error: "Member conflict" }, { status: 409 });
      }
      detail.members.push(...body.resourceIds.map(toMember));
      return Response.json(detail);
    }
    if (req.method === "DELETE" && path.includes("/members/")) {
      const id = path.split("/").pop();
      const restore = url.searchParams.get("restore") === "1";
      const source = restore ? detail.excluded : detail.members;
      const index = source.findIndex((m) => m.resourceId === id);
      if (index < 0) return Response.json({ error: "Member missing" }, { status: 404 });
      const [row] = source.splice(index, 1);
      if (restore) detail.members.push(row);
      else if (row.source === "rule") detail.excluded.push(row);
      return Response.json(detail);
    }
    if (req.method === "DELETE" && path === "/services/new-id")
      return new Response(null, { status: 204 });
    return Response.json({ error: "Unexpected service mutation" }, { status: 404 });
  }
  async function replay(evaluate) {
    const ui = require("./ui-replay.cjs")(evaluate, "services");
    const { check, press, field, run, wait } = ui;
    await require("./services-replay.cjs")(evaluate);
    await cards.replay(ui);
    await press("Services");
    await press("Checkout API", true);
    await check("members", "Members (2)");
    await press("Exclude background");
    await check("exclude", "Members (1)");
    await press("Restore background");
    await check("restore", "Members (2)");
    await press("Add resources");
    await check("picker", "Add 0 resources");
    await field("service-search", "groups");
    await check("providers", "Data warehouse");
    assert.equal(await run(() => document.getElementById("service-pick-network").disabled), true);
    await press("Azure", true);
    await wait(
      "provider filter",
      (v) => v.includes("Cold backups") && !v.includes("Data warehouse"),
    );
    await press("All 3");
    await press("Select all 2");
    await press("Add 2 resources");
    await check("added", "Members (4)");
    await press("Remove Cold backups");
    await check("removed", "Members (3)");
    assert.deepEqual(
      writes.map((w) => w.action),
      [
        "DELETE /services/payments/members/jobs",
        "DELETE /services/payments/members/jobs?restore=1",
        "POST /services/payments/members",
        "DELETE /services/payments/members/backups",
      ],
    );
    assert.deepEqual(writes[2].body, { resourceIds: ["warehouse", "backups"] });
    // Long resource names should never push the action column out of view.
    service.members[0].resourceName = "deployment-" + "example-".repeat(32);
    await press("← All services");
    await press("Checkout API", true);
    await check("long", "Members (3)");
    const fits = await run(() => {
      const action = document.querySelector('[aria-label^="Remove deployment-"]');
      const row = action?.closest("[role=row]");
      return !!(
        row &&
        action.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1 &&
        row.scrollWidth <= row.clientWidth + 1
      );
    });
    assert.equal(fits, true, "Member action clipped at long resource names");
    await press("Edit");
    await check("owner", "Edit service");
    const ownerKey = async (key) =>
      run((key) => {
        const input = document.getElementById("service-members-query");
        input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      }, key);
    await press("Owners");
    await wait("owner options", () =>
      run(() =>
        document.getElementById("service-members-list")?.innerText.includes("lee@example.org"),
      ),
    );
    await field("Filter Owners", "LEE@example.org");
    await ownerKey("Enter");
    await check("owner-selected", "2 selected");
    const removeOwner = "Remove Lee O. (lee@example.org)";
    await run((label) => {
      const chip = [...document.querySelectorAll("button")].find((b) => b.ariaLabel === label);
      if (!chip || chip.previousElementSibling?.tagName !== "SPAN")
        throw Error("Missing owner chip");
      chip.previousElementSibling.click();
    }, removeOwner);
    await check("owner-label", "2 selected");
    await press(removeOwner);
    await check("owner-restored", "1 selected");
    await ownerKey("Escape");
    await wait("owner picker closed without closing editor", () =>
      run(
        () =>
          !document.getElementById("service-members-query") &&
          document.activeElement?.id === "service-members",
      ),
    );
    await field("service-team", "Shared platform");
    await press("In this service", true);
    await field("service-pick-warehouse");
    await check("pending", "Will be removed");
    await press("Save");
    await check("saved", "Shared platform");
    assert.equal(writes[4].body.ownerTeam, "Shared platform");
    assert.deepEqual(writes[4].body.ownerUserIds, ["person"]);
    assert.equal(writes[5].action, "DELETE /services/payments/members/warehouse");
    await press("← All services");
    await press("New service");
    await check("blank", "Create service");
    await press("Owners");
    await wait("new service owner options", () =>
      run(() =>
        document.getElementById("service-members-list")?.innerText.includes("lee@example.org"),
      ),
    );
    await ownerKey("Enter");
    await check("owner-added", "1 selected");
    await ownerKey("Backspace");
    await check("owner-peeled", "1 available");
    await ownerKey("Enter");
    await check("owner-reselected", "1 selected");
    await press("Clear");
    await check("owner-clear", "1 available");
    await ownerKey("Escape");
    await press("Create service");
    await check("validate", "Give the service a name.");
    const options = (id) =>
      run((id) => Array.from(document.getElementById(id).list.options, (opt) => opt.value), id);
    assert.equal(await run(() => document.getElementById("service-name").maxLength), 120);
    assert.ok((await options("service-currency")).includes("GBP"));
    await field("service-currency", "brl");
    assert.equal(await run(() => document.getElementById("service-currency").value), "BRL");
    await field("service-name", "Reporting");
    await press("Tier 2");
    await press("Membership rules", true);
    await press("Add rule");
    await field("service-rule-1-kind", "virtual_tag");
    await wait("virtual tag definition", () =>
      run(() =>
        document.getElementById("service-rule-1-virtual")?.textContent.includes("Cost owner"),
      ),
    );
    assert.equal(await run(() => document.getElementById("service-rule-1-value").disabled), true);
    await field("service-rule-1-virtual", "cost_owner");
    assert.deepEqual(await options("service-rule-1-value"), [
      "Billing",
      "Fulfilment",
      "Reports",
      "Unknown",
    ]);
    await field("service-rule-1-value", "Custom team");
    await field("service-rule-1-kind", "tag");
    assert.equal(await run(() => document.getElementById("service-rule-1-value").value), "");
    await field("service-rule-1-account", "example");
    const value = (id) => run((id) => document.getElementById(id).value, id);
    assert.equal(await value("service-rule-1-provider"), "aws");
    await field("service-rule-1-provider", "azure");
    assert.equal(await value("service-rule-1-account"), "");
    await field("service-rule-1-key", "owner");
    await field("service-rule-1-value", "reports");
    await press("Add resources");
    await field("service-search", "warehouse");
    await check("find", "Data warehouse");
    await run(() =>
      document
        .getElementById("service-search")
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        ),
    );
    await check("enter", "1 to add");
    await press("Create service");
    await check(
      "failure",
      "The service was saved, but some resources were not updated: Member conflict",
    );
    assert.equal(writes[6].body.tier, 2);
    assert.deepEqual(writes[6].body.rules, [
      {
        kind: "tag",
        key: "owner",
        value: "reports",
        pluginId: "azure",
        accountId: null,
        nameMatch: null,
      },
    ]);
    await press("Save");
    await check("retried", "Members (1)");
    assert.deepEqual(
      writes.slice(6).map((w) => w.action),
      [
        "POST /services",
        "POST /services/new-id/members",
        "PATCH /services/new-id",
        "POST /services/new-id/members",
      ],
    );
    await press("Delete");
    await press("Cancel");
    assert.equal(writes.length, 10);
    await press("Delete");
    await press("Delete");
    await check("deleted", "New service");
    assert.equal(writes.at(-1).action, "DELETE /services/new-id");
    console.log(
      "Browser service filters, membership, rules, long names, create/retry and delete passed",
    );
  }
  return { route, replay };
};
