const assert = require("node:assert/strict");
const data = require("./tools.json");
module.exports = () => {
  const update = [],
    remove = [],
    generate = [],
    projections = [];
  const target = {
    accountId: "example",
    pluginId: "aws",
    resourceId: "network",
    resourceTypeId: "vpc",
  };
  const fail = (error) => Response.json({ error }, { status: 423 });
  async function route(action, req) {
    if (action === "POST /resources/aws/vpc/export-credential") {
      const body = await req.json();
      generate.push(body);
      assert.deepEqual(body, {
        accountId: "example",
        resourceId: "network",
        formatId: body.formatId,
      });
      if (body.formatId === "raw")
        return Response.json({
          filename: "fake.bin",
          mimeType: "application/octet-stream",
          content: "AQID",
        });
      return Response.json(data[action]);
    }
    if (action === "POST /resources/cost-estimate") {
      const body = await req.clone().json();
      if (!body.fields) return;
      projections.push(body);
      return Response.json({
        estimate: {
          currency: "USD",
          monthlyAmount: 32,
          lineItems: [{ label: "Route", monthlyAmount: 32 }],
        },
        carbon: {
          estimate: {
            kgCo2e: 2.5,
            gridZone: "London",
            gridIntensity: 50,
            pue: 1.1,
            count: 1,
            vcpus: 2,
          },
          role: "instance",
        },
      });
    }
    if (action === "POST /resources/update") {
      update.push(await req.json());
      return update.length === 1
        ? fail("Updates frozen")
        : Response.json({ id: "network", displayName: "payments", fields: {} });
    }
    if (action === "DELETE /resources/aws/vpc") {
      remove.push(Object.fromEntries(new URL(req.url).searchParams));
      return remove.length === 1 ? fail("Removal frozen") : Response.json({ ok: true });
    }
  }
  async function replay(evaluate, wait) {
    const { press, field, check, delay } = require("./ui-replay.cjs")(evaluate, "resource-dialogs");
    const { ready, button } = require("./web-cards.cjs")(evaluate, wait);
    await check("detail", "Edit VPC…");
    assert.equal(generate.length, 1);
    await press("Get credentials…");
    await check("fresh", "JSON document", "synthetic-value");
    await field("Binary key", "");
    await press("Generate");
    await check("binary", "Download fake.bin", "Show full file");
    assert.equal(generate.at(-1).formatId, "raw");
    // Inspect the proposed blob without writing a file or using the system clipboard.
    await evaluate(
      `{const a=HTMLAnchorElement.prototype;window.restoreDownload=a.click;a.click=function(){fetch(this.href).then(r=>r.arrayBuffer()).then(b=>window.testDownload=[this.download,...new Uint8Array(b)])};void 0}`,
    );
    try {
      await press("Download fake.bin");
      await wait("!!window.testDownload", "missing blob");
      assert.deepEqual(await evaluate("window.testDownload"), ["fake.bin", 1, 2, 3]);
    } finally {
      await evaluate("HTMLAnchorElement.prototype.click=window.restoreDownload;void 0");
    }
    await press("Close");
    await press("Edit VPC…");
    await ready("resource-edit-cidrBlock", "10.100.0.0/16");
    assert.equal(await evaluate(button("Save changes") + ".disabled"), true);
    await field("resource-edit-phrase", "synthetic");
    await delay(360);
    assert.deepEqual(
      projections.map((body) => ({
        type: body.resourceTypeId,
        fieldNames: Object.keys(body.fields),
      })),
      [],
      "Unchanged edits and passwords must not request a cost projection",
    );
    await field("resource-edit-region", "us-east-1");
    await check("projection", "This change adds $32/month");
    await check("carbon", "Estimated carbon:");
    assert.deepEqual(projections.at(-1), { ...target, fields: { region: "us-east-1" } });
    await press("Save changes");
    await check("freeze", "Updates frozen");
    await field("resource-edit-phrase", "");
    await press("Save changes");
    await check("updated", "VPC updated.");
    assert.deepEqual(update, [
      { ...target, fields: { region: "us-east-1", phrase: "synthetic" } },
      { ...target, fields: { region: "us-east-1" } },
    ]);
    await check("reload", "Delete VPC…");
    await press("Delete VPC…");
    await field("confirm-delete-input", "Payments");
    assert.equal(await evaluate(button("Delete VPC") + ".disabled"), true);
    assert.equal(remove.length, 0);
    await field("confirm-delete-input", "payments");
    await press("Delete VPC");
    await check("freeze", "Removal frozen");
    await press("Delete VPC");
    await wait("!document.querySelector('[role=dialog]')", "delete modal still open");
    assert.deepEqual(remove, Array(2).fill({ accountId: "example", resourceId: "network" }));
    console.log(
      "Browser masked credential export, binary download, edit deltas and confirmed deletion passed",
    );
  }
  return { route, replay };
};
