module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-access-review",
    capture,
  );
  await check("list", "Admin privileges");
  await press("Dismiss");
  await check("reason", "Confirm");
  await field("Why is this acceptable? (optional)", "Audited exception");
  await check("typed", "Cancel");
  await press("Cancel");
  await press("Account");
  await check("account", "Production");
  await press("Kind");
  await check("kind", "Builder key");
  await press("All principals (3)");
  await check("principals", "Service account key", "Admin privileges");
  await press("Dismissed (1)");
  await run(() => {
    let el = [...document.querySelectorAll("button")].find((b) => b.innerText === "Restore");
    while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
    if (el) el.scrollTop = el.scrollHeight;
  });
  await check("history", "Handled by SSO");
  await press("Dismissed (1)");
  await press("Findings (3)");
  await press("Severity");
  await press("180d");
  await check("window", "Stale principal");
};
