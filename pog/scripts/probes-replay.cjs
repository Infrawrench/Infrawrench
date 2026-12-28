module.exports = async (evaluate, capture) => {
  const { press, field, check, delay } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-probes",
    capture,
  );
  await check("list", "Ingress");
  await press("Ingress", true);
  await delay(2000);
  await check("chart", "Last 24 hours");
  await press("Declare incident");
  await check("declare", "Pin the moment");
  await press("Cancel");
  await press("Edit");
  await check("edit", "Failures before alert");
  await field("probe-url", "missing");
  await check("invalid", "The URL must be absolute");
  await press("Cancel");
  await press("New probe");
  await delay(420);
  await check("new", "Endpoint");
  await field("probe-endpoint", "https://store.example.test/");
  await check("endpoint", "URL");
};
