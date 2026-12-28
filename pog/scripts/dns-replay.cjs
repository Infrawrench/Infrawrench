module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-dns",
    capture,
  );
  await check("list", "Not checked");
  await press("Dangling");
  await check("dangling", "Check the project name.", "API server");
  await press("Resolves here");
  await check("owned", "API server", "Check the project name.");
  await press("External");
  await check("external", "mail.example.net", "API server");
  await press("Not analysed");
  await check("not-analysed", "page-verification", "mail.example.net");
  await press("All");
  await check("all", "API server");
};
