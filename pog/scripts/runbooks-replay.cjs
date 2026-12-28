module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-runbooks",
    capture,
  );
  await check("list", "Rotate credentials");
  await press("Fail over the database");
  await check("expanded", "Confirm the primary");
  await press("Edit");
  await check("edit", "Offer this runbook");
  await press("Move step down");
  await check("order", "Workflow");
  await press("Cancel");
  await press("New runbook");
  await check("blank", "Add step");
  await press("Add step");
  await field("Step kind", "link");
  await check("new", "URL (https only)");
  await press("Save");
  await check("invalid", "A name is required");
  await press("Cancel");
  await press("Runs (2)");
  await check("runs", "Alert acknowledged");
  await press("Last drill");
  await check("history", "All clear");
};
