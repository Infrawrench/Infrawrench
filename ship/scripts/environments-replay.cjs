module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-environments",
    capture,
  );
  await check("list", "Review stack");
  await press("pr-482", true);
  await check("members", "Quota exceeded");
  await press("Stamp out");
  await check("stamp", "73.00/month");
  await press("3 days");
  await field("pr-482", "pr-570");
  await field("Size", "large");
  await field("Reviewing #482", "Ready to review");
  await check("priced", "7.20 USD");
  await field("Time to live in hours", "169");
  await check("limit", "limits ephemeral");
  await press("Cancel");
  await press("Capture template");
  await check("capture", "Preview capture");
  await field("env", "team");
  await field("staging", "mobile");
  await press("Preview capture");
  await check("preview", "What should vary?");
  await field("Size");
  await field("Staging stack", "Mobile stack");
  await field("Description (optional)", "Disposable copies");
  await check("template", "Save template");
  await press("Cancel");
  await check("cancelled", "Quota exceeded", "Preview capture");
};
