const assert = require("node:assert/strict");
module.exports = async function migrationReplay(evaluate, capture) {
  const ui = require("./ui-replay.cjs")(evaluate, "org-tool-migration-estimates", capture);
  const { field, wait, press, check, run } = ui;
  const value = (id) => run((key) => document.getElementById(key).value, id);
  await wait("estimate list", (t) => t.includes("Checkout in London"));
  await press("New estimate");
  await check("new", "Choose a provider");
  await field("migration-service", "payments");
  await field("migration-target", "gcp");
  await field("migration-region", "europe-west2");
  assert.equal(await value("migration-name"), "Checkout API on Google Cloud");
  await check("selected", "Nearest to the resources");
  await field("migration-name", "Alternative");
  await field("migration-target", "azure");
  assert.equal(await value("migration-name"), "Alternative");
  await check("custom", "Target provider", "Nearest to the resources");
  await press("Cancel");
  await press("Checkout in London");
  await check("detail", "No equivalent on Google Cloud");
  await press("Terraform");
  await check("terraform", "Copy HCL");
  await press("Close");
  await press("Create scenario");
  await check("scenario", "Migration date");
  await press("Cancel");
  await press("Rename");
  await check("rename", "Rename estimate");
  await press("Cancel");
  await press("Delete");
  await check("delete", "Delete estimate");
  await press("Cancel");
  await press("Back to estimates");
  await wait("return to list", (t) => t.includes("New estimate") && t.includes("Warehouse"));
  await press("Warehouse");
  await check("mixed", "Mixed currencies:");
  await press("Back to estimates");
  await wait(
    "return to list",
    (t) => t.includes("New estimate") && t.includes("Checkout in London"),
  );
};
