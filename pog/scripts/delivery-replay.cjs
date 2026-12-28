module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-delivery",
    capture,
  );
  const scroll = (bottom) =>
    run((bottom) => {
      let el = document.querySelector("#dora-range");
      while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
      if (el) el.scrollTop = bottom ? el.scrollHeight : 0;
    }, bottom);
  const header = (label) =>
    run((label) => {
      const root = document.querySelector("#dora-range").parentElement;
      [...root.querySelectorAll("button")].find((b) => b.innerText === label).click();
    }, label);
  await check("report", "Orders release");
  await field("Range", "7");
  await field("Scope", "repository");
  await check("dimension", "Orders release");
  await field("Scope value", "web");
  await field("Group by", "owner");
  await check("filtered", "Orders release");
  await field("Scope", "");
  await field("Group by", "environment");
  await field("Range", "30");
  await header("Refresh");
  await scroll(true);
  await check("changes", "Showing the newest");
  await press("production");
  await scroll(false);
  await check("selected", "Database connections");
  await field("Scope", "");
  await scroll(true);
  await field("Failed changes only", true);
  await check("failed", "Orders release");
  await press("Recoveries");
  await wait("restored", (text) => text.includes("Incident resolved"));
  await scroll(true);
  await check("recoveries", "Restored in");
  await scroll(false);
  await header("Settings");
  await check("settings", "Failure window (hours)");
  await field("Failure window (hours)", "0");
  await press("Save");
  await check("invalid", "The failure window must");
  await press("Cancel");
  await check("returned", "Delivery", "Failure window (hours)");
};
