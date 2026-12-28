module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-changes",
    capture,
  );
  await check("list", "Annotate cost graph");
  await press("Show diff");
  await check("diff", "Billing");
  await press("Revert");
  await check("preview", "This field is editable.");
  await press("Cancel");
  await press("Hide diff");
  await field("changes-kind-filter", "updated");
  await check("kind", "Payments network", "Hide diff");
};
