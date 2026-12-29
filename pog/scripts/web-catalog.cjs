const assert = require("node:assert/strict");
const data = require("./tools.json");
const { setTimeout: delay } = require("node:timers/promises");

const config = {
  fields: [
    { kind: "text", key: "name", label: "Name", required: true },
    {
      kind: "region-picker",
      key: "region",
      label: "Region",
      required: true,
      regions: [
        { id: "us-east-1", label: "Virginia" },
        { id: "eu-west-2", label: "London" },
        { id: "us-east-2", label: "Ohio" },
        { id: "us-west-2", label: "Oregon" },
        { id: "eu-west-1", label: "Ireland" },
        { id: "eu-central-1", label: "Frankfurt" },
        { id: "ap-northeast-1", label: "Tokyo" },
      ],
    },
    {
      kind: "size-picker",
      key: "instanceType",
      label: "Size",
      required: true,
      sizes: [{ id: "m5.xlarge", label: "General purpose", vcpus: 4, memoryMb: 16384 }],
    },
    {
      kind: "select",
      key: "extra",
      label: "Custom storage",
      transient: true,
      defaultValue: "no",
      options: [
        { id: "no", label: "Standard" },
        { id: "yes", label: "Custom" },
      ],
    },
    {
      kind: "number",
      key: "gb",
      label: "Gigabytes",
      required: true,
      minValue: 4,
      showWhen: { fieldKey: "extra", fieldValue: "yes" },
    },
    { kind: "text", key: "tags", label: "Tags" },
    { kind: "password", key: "phrase", label: "Password" },
  ],
};

module.exports = () => {
  let active = false,
    failConfig = true,
    failSave = true;
  const calls = [];
  const requests = (path) => calls.filter((r) => r.path === path);
  const last = (path) => requests(path).at(-1);
  const refuse = (error) => Response.json({ error }, { status: 409 });
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.slice("/api/org/green".length);
    if (
      ![
        "/accounts",
        "/tag-policy",
        "/resources/create-config",
        "/resources/create-pricing",
        "/resources/cost-estimate",
        "/resources/create",
        "/price-catalog/search",
        "/price-catalog/compare",
      ].includes(path)
    )
      return;
    const body = req.method === "POST" ? await req.json() : null;
    calls.push({ path, body, params: Object.fromEntries(url.searchParams) });
    if (path === "/accounts")
      return Response.json([
        { id: "a", displayName: "AWS stage", pluginId: "aws" },
        { id: "b", displayName: "AWS region test", pluginId: "aws" },
        { id: "other", displayName: "Different provider", pluginId: "gcp" },
      ]);
    if (path === "/tag-policy")
      return Response.json({ requiredTags: [{ key: "Team", allowedValues: ["A", "B"] }] });
    if (path.startsWith("/price-catalog/")) return Response.json(data[path]);
    if (path === "/resources/create-config") {
      if (failConfig) {
        failConfig = false;
        return refuse("Provider options unavailable");
      }
      return Response.json(config);
    }
    if (path === "/resources/create-pricing")
      return Response.json({ "m5.xlarge": body.regionId === "us-east-1" ? 101 : 114 });
    if (path === "/resources/cost-estimate") {
      if (body.fields?.region === "us-east-1") await delay(1100);
      return Response.json({
        estimate: {
          monthlyAmount: body.fields?.region === "us-east-1" ? 111 : 124,
          currency: "USD",
          lineItems: [{ label: "Compute time", monthlyAmount: 124 }],
        },
      });
    }
    if (failSave) {
      failSave = false;
      return refuse("Try another resource name");
    }
    return Response.json({
      id: "created-test",
      displayName: "web-catalog-created",
      warnings: [{ code: "partial", message: "Network policy needs attention" }],
    });
  }
  async function replay(evaluate, wait, debug) {
    const { pointerClick } = require("./web-input.cjs")(evaluate, debug);
    const { button, click, has, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, check } = require("./ui-replay.cjs")(evaluate, "catalog");
    active = true;
    if (!(await evaluate(`!!${button("Price catalog")}`))) await click("Costs");
    await click("Price catalog");
    await check("loaded", "Use in estimate");
    const search = "/price-catalog/search",
      compare = "/price-catalog/compare";
    await require("./catalog-replay.cjs")(evaluate, async (step) => {
      if (step.endsWith("-filtered")) assert.equal(last(search).params.gpuModel, "NVIDIA L4");
      if (step.endsWith("-reference"))
        assert.equal(last(compare).params.referenceSku, "m5.xlarge/Linux");
      if (step.endsWith("-compare")) assert.equal(last(compare).params.vcpus, "8");
      if (step.endsWith("-sort")) assert.equal(last(search).params.order, "asc");
    });
    await field("pc-gpu", "none");
    await delay(500);
    assert.equal(last(search).params.gpuModel, undefined);
    await field("pc-gpu", "any");
    await ready("pc-gpu-model", "");
    await press("Use in estimate");
    await check("accounts", "AWS region test", "Different provider");
    assert.ok(
      await evaluate(`(() => {
      const menu = document.querySelector('[role="menu"]');
      const table = menu.closest(".overflow-x-auto");
      return table.scrollHeight === table.clientHeight;
    })()`),
      "The catalog table must fit the entire account menu",
    );
    await pointerClick(button("AWS region test"), "Last catalog account");
    await check("config failed", "Provider options unavailable");
    await press("Try again");
    await check("form", "Team (A | B)");
    assert.ok(
      await evaluate(
        'document.querySelector("[role=dialog]").innerText.includes("AWS region test")',
      ),
    );
    assert.deepEqual(last("/resources/create-config").body, {
      accountId: "b",
      pluginId: "aws",
      resourceTypeId: "ec2-instance",
    });
    await ready("resource-field-tags", "Team=");
    const estimate = "/resources/cost-estimate",
      save = "/resources/create";
    for (let i = 0; !requests(estimate).length && i < 25; i++) await delay(40);
    assert.equal(last(estimate).body.fields.region, "us-east-1");
    assert.equal(last(estimate).body.fields.instanceType, "m5.xlarge");
    const region = 'document.querySelector("button#resource-field-region")';
    assert.equal(await evaluate(region + '.getAttribute("aria-expanded")'), "false");
    await press("resource-field-region");
    await field("Search Region", "London");
    await press("London eu-west-2");
    await wait(region + '?.innerText.includes("London")', "Region selection did not collapse");
    await field("Password", "synthetic passphrase");
    await field("Name", "test");
    await press("Custom");
    await field("Gigabytes", "2");
    const submit = `[...document.querySelectorAll('[role="dialog"] button')].find(b=>b.innerText.startsWith("Create "))`;
    assert.equal(await evaluate(submit + ".disabled"), true);
    // "Standard" is also a size family. Change the storage selection.
    await click(
      "Standard",
      'document.querySelector(\'[role="group"][aria-label="Custom storage"]\')',
    );
    await field("Tags", "Team=B");
    await check("estimate", "$124", "$111");
    await delay(920);
    await check("stable rate", "$124", "$111");
    await press("Estimated cost");
    await check("detail", "Compute time");
    await press("Estimated cost");
    assert.equal(requests(save).length, 0);
    assert.ok(requests(estimate).every((r) => !Object.hasOwn(r.body.fields ?? {}, "phrase")));
    assert.equal(last("/resources/create-pricing").body.regionId, "eu-west-2");
    await press("Create ", true);
    await check("rejected", "Try another resource name");
    await ready("resource-field-name", "test");
    await field("Name", "retry");
    await press("Create ", true);
    await check("created", "Network policy needs attention");
    assert.equal(requests(save).length, 2);
    assert.deepEqual(last(save).body.fields, {
      name: "retry",
      region: "eu-west-2",
      instanceType: "m5.xlarge",
      tags: "Team=B",
      phrase: "synthetic passphrase",
    });
    assert.equal(await evaluate("!!document.querySelector('[role=dialog]')"), false);
    // Let a pending price debounce elapse. Closing the form should retire
    // its request owner, including after a successful retry.
    const received = requests(estimate).length;
    await delay(500);
    assert.equal(
      requests(estimate).length,
      received,
      "Estimate sent after the create dialog closed",
    );
    active = false;
    console.log(
      "Browser catalog filters, comparison, estimate account selection, conditional fields, prices, retry and creation passed",
    );
  }
  return { route, replay };
};
