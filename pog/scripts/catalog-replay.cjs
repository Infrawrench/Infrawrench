module.exports = async function catalogReplay(evaluate, capture) {
  const { field, press, check, delay } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-price-catalog",
    capture,
  );
  const stable = async (key, text) => {
    await delay(420);
    await check(key, text, "Updating…");
  };
  await field("pc-provider", "aws");
  await field("pc-region", "eu-west-2");
  await field("pc-q", "xlarge");
  await field("Minimum vCPUs", "4");
  await field("pc-gpu", "required");
  await field("pc-gpu-model", "NVIDIA L4");
  await press("Specs");
  await stable("filtered", "Specs ↓");
  await press("Compare");
  await stable("reference", "Enter specs instead");
  await press("Enter specs instead");
  await field("pc-c-vcpus", "8");
  await field("pc-c-gpus", "1");
  await field("pc-c-gpu-model", "L4");
  await stable("compare", "Runners-up");
  await press("Search");
  await field("pc-area", "europe");
  await field("pc-rate", "spot");
  await press("Specs", true);
  await stable("sort", "Specs ↑");
};
