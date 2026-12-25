module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-environment-diff",
    capture,
  );
  const scroll = (bottom) =>
    run((bottom) => {
      let el = [...document.querySelectorAll("h1")].find((h) => h.innerText === "Environment diff");
      while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
      if (el) el.scrollTop = bottom ? el.scrollHeight : 0;
    }, bottom);
  await check("pick", "Pick two accounts");
  await field("Baseline (A)", "prod");
  await check("first", "Pick two accounts");
  await field("Compared (B)", "stage");
  await check("results", "missing from Production", "createdAt");
  await scroll(true);
  await check("changes", "No counterpart in Production");
  await field("Show ids, addresses & timestamps", true);
  await wait("identity", (text) => text.includes("createdAt"));
  await scroll(true);
  await check("identity", "prod-events");
  await field("Show ids, addresses & timestamps", false);
  await scroll(false);
  await check("hidden", "differences hidden", "createdAt");
  await field("Baseline (A)", "other");
  await check("incompatible", "Pick two accounts", "missing from Production");
  await field("Baseline (A)", "prod");
  await field("Compared (B)", "stage");
  await check("returned", "missing from Production");
};
