module.exports = async function cardsReplay(evaluate, capture) {
  const { press, field, check, delay } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-cards",
    capture,
  );
  await press("Edit text");
  await check("write", "Text card");
  await press("Preview");
  await check("preview", "Weekly review");
  await press("Cancel");
  await press("Edit KPI");
  await delay(750);
  await check("kpi", "KPI card");
  for (const kind of ["budget", "commitments", "realized_savings"]) {
    await field("Source", kind);
    await delay(600);
    await check(kind, "KPI card");
  }
  await press("Cancel");
  await press("Edit");
  await check("savings", "Realized savings card");
  await press("Cancel");
  await evaluate(
    `[...document.querySelectorAll("button")].find(b=>b.innerText.replace(/\\s/g,"")==="+Add").click()`,
  );
  await check("add", "Saved report");
  await evaluate(
    `[...document.querySelectorAll("button")].find(b=>b.innerText.endsWith("Saved report")).click()`,
  );
  await check("report", "Compute trend");
};
