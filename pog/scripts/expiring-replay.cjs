module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-expiring",
    capture,
  );
  await check("list", "2 deadlines");
  await press("Soonest first");
  await check("latest", "Latest first");
  await press("Account");
  await check("account", "4 deadlines");
  await press("Severity");
  await check("severity", "Within lead time", "4 deadlines");
  await press("Latest first");
  await check("soonest", "Soonest first");
  await press("Kind");
  await check("kind", "TLS certificates");
};
