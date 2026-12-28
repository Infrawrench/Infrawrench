module.exports = async (evaluate, capture) => {
  const { check, press, field, delay } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-slos",
    capture,
  );
  await check("list", "Checkout availability");
  await press("Checkout availability", true);
  if (capture) await delay(1800);
  await check("detail", "Error budget burndown");
  await press("Start a change freeze");
  await check("freeze", "Start freeze");
  await press("Cancel");
  await press("Edit");
  await check("edit", "Edit SLO");
  await press("Cancel");
  await press("← All SLOs");
  await press("New SLO");
  await check("new", "Create SLO");
  await field("Measure", "probe_latency");
  await field("Probe", "edge");
  await check("latency", "Good at or under");
  await field("Measure", "metric_threshold");
  await field("Resource", "primary");
  await field("Metric", "Latency");
  await check("metric", "Threshold (ms)");
};
