module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-account",
    capture,
  );
  await check("inventory", "Update credentials");
  await press("Rename");
  await check("rename", "Cancel");
  await press("Cancel");
  await press("Update credentials");
  await check("credentials", "Save credentials");
  await press("Cancel");
  await press("Change apps");
  await check("apps", "Apps for Production");
  await press("Cancel");
  await press("Check credentials");
  await check("check", "Check credentials: Production");
  await press("Close");
  await press("Remove");
  await check("remove", "Cancel");
};
