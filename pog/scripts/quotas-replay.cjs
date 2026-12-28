module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-quotas",
    capture,
  );
  await check("list", "Subnets");
  await press("Service");
  await check("service", "Networking");
  await press("Severity");
  await check("severity", "Trending to exhaustion");
  await press("Show all");
  await check("risk", "Showing at risk only", "Networks");
  await press("Showing at risk only");
  await press("Account");
  await run(() => {
    const btn = [...document.querySelectorAll("button")]
      .filter((b) => b.innerText === "Show all")
      .at(-1);
    btn.click();
    btn.scrollIntoView({ block: "start" });
  });
  await check("runway-risk", "Traffic", "Subnets");
  await press("Showing at risk only");
  await run(() => {
    [...document.querySelectorAll("button")]
      .filter((b) => b.innerText === "Show all")
      .at(-1)
      .scrollIntoView({ block: "start" });
  });
  await check("runway", "Subnets");
};
