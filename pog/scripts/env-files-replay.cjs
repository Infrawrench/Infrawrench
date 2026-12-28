module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-env-files",
    capture,
  );
  await check("blank", "No variables yet.");
  await press("Import");
  await check("import", "Cancel");
  await press("Cancel");
  await field("Repository", "42:example/checkout");
  await press("Open");
  await check("opened", "example/checkout · main");
  await check("described", "Connection URL");
  await press("production");
  await check("scope", "Overrides shared");
  await press("Rename");
  await check("rename", "Rename environment");
  await press("Cancel");
  await press("Download .env");
  await check("download", "Shared only");
  await press("Cancel");
  await press("Shared");
  await press("Add resource output");
  await check("resources", "Postgres · Database");
  await press("Checkout", true);
  await check("outputs", "Sensitive");
  await press("Host", true);
  await check("changed", "unsaved changes");
  await press("Commit");
  await check("commit", "Open pull request");
  await press("Cancel");
  await press("File");
  await check("file", "Download .infraenv");
  await press("Variables");
  await press("Add environment");
  await field("Name", "production");
  await check("duplicate", "already an environment");
  await field("Name", "preview");
  await press("Add");
  await check("new", "preview", "Add environment\nName");
};
