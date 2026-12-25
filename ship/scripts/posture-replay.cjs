module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-posture",
    capture,
  );
  await check("list", "Public bucket");
  await press("Mark rotated");
  await check("rotate", "Infrawrench checks that the stored one changed");
  await press("Cancel");
  await press("Dismiss");
  await check("dismiss-leak", "Also close the alert on");
  await field("Reason", "used-in-tests");
  await field("Note (optional)", "Test output");
  await check("note", "Also close the alert on");
  await press("Cancel");
  await press("Rotated (0)");
  await check("rotated", "Nothing here.", "Demo key");
  await press("Category");
  await check("category", "Public exposure");
  await press("Account");
  await check("account", "Production", "Public exposure");
  await press("Dismiss");
  await check("dismiss", "Confirm");
  await field("Why is this acceptable? (optional)", "Static website");
  await check("reason", "Confirm");
  await press("Cancel");
  await press("Dismissed (1)");
  await run(() => {
    const target = [...document.querySelectorAll("button")].find(
      (el) => el.innerText.trim() === "Restore",
    );
    target?.scrollIntoView({ block: "end" });
  });
  await check("dismissed", "Disposable snapshots.");
};
