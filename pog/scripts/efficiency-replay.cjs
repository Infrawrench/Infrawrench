module.exports = async function efficiencyReplay(evaluate, capture) {
  const { press, check, delay, run } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-k8s-efficiency",
    capture,
  );
  await press("New report");
  await check("new", "New efficiency report");
  await press("Add filter");
  await check("filter", "Choose values");
  await press("Cancel");
  await press("Workload efficiency", true);
  await delay(950);
  await check("detail", "All efficiency reports");
  await press("USD");
  await delay(200);
  await check("usd", "Cost by usage");
  await press("payments", true);
  await run(() => {
    const scroller = [...document.querySelectorAll("div")].find(
      (el) =>
        el.classList.contains("overflow-y-auto") && el.innerText.includes("All efficiency reports"),
    );
    scroller.scrollTop = scroller.scrollHeight;
  });
  await delay(200);
  await check("expanded", "By cost category");
  await run(() => {
    for (const el of document.querySelectorAll("div"))
      if (el.scrollTop > 0 && el.innerText.includes("All efficiency reports")) el.scrollTop = 0;
  });
  await press("Edit");
  await check("edit", "Edit efficiency report");
  await press("Cancel");
};
