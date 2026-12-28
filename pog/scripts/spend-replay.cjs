module.exports = async function spendReplay(evaluate, capture) {
  const { wait, press, field, check, delay, scrollPanelEnd } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-spend",
    capture,
  );
  await field("Drill into a value", "aws");
  await delay(1900);
  await check("drill", "All");
  await press("All");
  await delay(1800);
  await press("+ Annotate");
  await check("annotation", "Add annotation");
  await field("Spans several days", true);
  await field("Migrated the API fleet to Graviton", "Changed data retention");
  await check("period", "Last day");
  await press("Cancel");
  await press("Edit widget");
  await check("edit", "Cost basis");
  await press("Cancel");
  await press("Edit budget");
  await check("budget", "Budget");
  await press("Cancel");
  await scrollPanelEnd("Last week");
  await delay(400);
  await check("lower", "Last week");
};
