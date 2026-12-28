module.exports = async (evaluate, capture) => {
  const { press, field, check, delay } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-status-pages",
    capture,
  );
  await check("list", "Customer API");
  await press("Edit");
  await check("edit", "Public name");
  await field("Add a probe", "site");
  await check("selected", "Website");
  await press("Move Website up");
  await check("order", "Website");
  await press("Cancel");
  await press("New page");
  await check("new", "New status page");
};
