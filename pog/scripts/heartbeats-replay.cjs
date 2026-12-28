module.exports = async (evaluate, capture) => {
  const { press, field, check, delay } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-heartbeats",
    capture,
  );
  await check("list", "Usage rollup");
  await press("Usage rollup", true);
  // Recharts draws the duration series progressively. Capture its final path.
  await delay(1900);
  await check("history", "No rows available");
  await press("Declare incident");
  await check("declare", "Pin the moment");
  await press("Cancel");
  await press("Edit");
  await check("edit", "Interval (minutes)");
  await field("heartbeat-grace", "0");
  await check("invalid", "The grace period must be");
  await press("Cancel");
  await press("New heartbeat");
  await delay(350);
  await field("heartbeat-source", "backup::schedule");
  await check("new", "Cron expression");
};
