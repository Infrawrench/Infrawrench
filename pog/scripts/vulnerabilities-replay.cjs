module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-vulnerabilities",
    capture,
  );
  await check("list", "DEMO-003");
  await press("Running in 1 Service");
  await check("running", "Exact digest");
  await press("Running in 1 Service");
  await press("Dismiss");
  await check("dismiss", "This image repository");
  await field("Everywhere", true);
  await field("Why is this acceptable? (optional)", "Example exception");
  await check("global", "on every artifact");
  await press("Cancel");
  await press("Dismissed (1)");
  await check("dismissed", "Archive only.");
  await press("Dismissed (1)");
  await press("High", true);
  await check("high", "1 of 3", "DEMO-001");
  await press("Running");
  await check("empty", "No findings match these filters.");
  await press("High", true);
  await check("live", "DEMO-001", "DEMO-002");
  await press("All");
  await field("Fix available", true);
  await check("fix", "2 of 3", "DEMO-002");
  await field("Known exploited (KEV)", true);
  await check("kev", "1 of 3", "DEMO-003");
  await field("Known exploited (KEV)", false);
  await field("Fix available", false);
  await field("Filter by account", "20000000-0000-4000-8000-000000000033");
  await check("account", "DEMO-002", "DEMO-001");
  await field("Filter by account", "");
  await field("Filter by service", "svc-1");
  await check("service", "DEMO-001", "DEMO-002");
  await field("Filter by service", "");
  await field("Search vulnerabilities", "test-data");
  await check("search", "DEMO-003", "DEMO-002");
};
