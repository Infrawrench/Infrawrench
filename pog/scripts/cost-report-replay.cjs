module.exports = async function costReportsReplay(evaluate, capture) {
  const { press, field, check, delay, scrollPanelEnd } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-cost-reports",
    capture,
  );
  await field("Select Production costs", true);
  await check("selected", "selected");
  await field("Select Production costs", false);
  await press("New report");
  await check("new", "Chart type");
  await press("Cancel");
  await press("Move");
  await check("move", "Cancel");
  await press("Cancel");
  await press("Dashboards");
  await check("place", "Production costs");
  await press("Done");
  await delay(300);
  await press("Production costs");
  await delay(2200);
  await check("detail", "All reports");
  await press("Export…");
  await check("export", "Export Production costs");
  await press("Close");
  await press("New forecast");
  await check("forecast", "Scenario models, in order");
  await press("Cancel");
  await press("Add annotation");
  await check("annotation", "Note");
  await press("Cancel");
  await press("New schedule");
  await check("schedule", "Cancel");
  await press("Cancel");
  await scrollPanelEnd("Anomaly alert");
  await delay(300);
  await check("lower", "Anomaly alert");
  await press("Set up");
  await delay(350);
  await scrollPanelEnd("Anomaly alert");
  await check("alert", "Minimum rise per day");
  await press("Cancel");
};
