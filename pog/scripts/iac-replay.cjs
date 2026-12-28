module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-iac",
    capture,
  );
  await check("list", "Coverage gaps");
  await press("2 fields differ");
  await check("diff", "Legacy");
  await press("2 fields differ");
  const filter = () =>
    run(() =>
      [...document.querySelectorAll("button")]
        .find((b) => b.innerText.includes("absent from state"))
        .click(),
    );
  await filter();
  await check("filtered", "Standby", "Payments network");
  await filter();
  await press("Select all 2 unmanaged");
  await check("selected", "Clear");
  await press("Generate import blocks (2)");
  await check("plan", "No import ID available");
  await press("Close");
  await press("Clear");
  await press("Upload state");
  await check("upload", "State document");
};
