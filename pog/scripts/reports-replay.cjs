module.exports = async function reportsReplay(evaluate, capture) {
  const { wait, press, field, check } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-resource-reports",
    capture,
  );
  await wait("folder path", (t) => t.includes("Production databases"));
  await press("New report");
  await check("new", "warehouse");
  await press("Save report");
  await check("create", "Add folder");
  await press("Cancel");
  await press("Columns");
  await check("columns", "Shown (6 of 40)");
  await field("Search columns", "Tag");
  await press("+ Tag: env");
  await press("Move Tag: env up");
  await check("custom", "Shown (7 of 40)");
  await press("Cancel");
  await press("Filters");
  await check("filters", "Add tag condition");
  await press("Add tag condition");
  await field("Tag key", "env");
  // The value list is fetched after a 250 ms debounce. Wait for the actual
  // fixture read before capturing and clearing the filter.
  if (capture)
    await wait("Tag values", () =>
      evaluate("window.__parityRequests.some(r => r.path === '/resource-reports/tag-values')"),
    );
  await check("tag", "Pick values");
  await press("Clear all");
  await press("Cancel");
  await press("Back to reports");
  await wait("report list", (t) => t.includes("Production databases"));
  await press("Inventory and spend", true);
  await check("detail", "warehouse");
  await field("Select payments");
  await check("selection", "Estimate migration (1)");
  await press("Estimate migration (1)");
  await check("migration", "Choose a provider");
  await press("Cancel");
  await field("Select every row on this page");
  await check("all", "Estimate migration (3)");
  await field("Select every row on this page");
  await press("Accrued cost", true);
  await check("sort", "Accrued cost ▼");
  await press("Share");
  await check("share", "Sam Example");
  await press("Cancel");
  await press("Details");
  await check("details", "Report details");
  await press("Cancel");
  await press("Delete");
  await check("delete", "Delete report");
  await press("Cancel");
  await press("Back to reports");
  await wait("folder list", (t) => t.includes("Production databases"));
};
