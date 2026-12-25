module.exports = async (evaluate, capture) => {
  const { check, press, field } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-metric-alerts",
    capture,
  );
  await check("rules", "Search index");
  await press("Edit");
  await check("edit", "right now");
  await press("Cancel");
  await press("Declare incident");
  await check("incident", "Declare incident");
  await press("Cancel");
  await press("New rule");
  await check("new", "right now");
  await field("Provider", "cloud");
  await field("Resource type", "vm");
  await field("Metric", "CPU");
  await check("filter", "Threshold (%)");
};
