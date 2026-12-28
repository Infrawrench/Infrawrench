module.exports = async (evaluate, capture) => {
  const { check, press, field } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-query-monitors",
    capture,
  );
  await check("list", "Open orders");
  await press("Edit");
  await check("edit", "Try it");
  await press("Try it");
  await check("preview", "31ms");
  await press("Cancel");
  await press("New monitor");
  await check("new", "Try it");
  await field("Query (read-only, one statement)", "SELECT 1; SELECT 2");
  await check("invalid", "A monitor runs one statement");
};
