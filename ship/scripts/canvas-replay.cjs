module.exports = async function canvasReplay(evaluate, capture, move, resize) {
  const { press, check, delay, run } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-cost-canvases",
    capture,
  );
  await press("Monthly AI spend", true);
  await check("prompt", "Build canvas");
  await press("Cloud spend overview", true);
  await delay(2000);
  await check("detail", "Refreshed");
  await press("Edit with AI");
  await delay(460);
  await check("assistant", "What can I help");
  resize(1210);
  await delay(350);
  await check("narrow", "Hide assistant");
  await run(() => {
    const table = document.querySelector("table");
    let scroller = table?.parentElement;
    while (scroller && scroller.scrollWidth <= scroller.clientWidth)
      scroller = scroller.parentElement;
    if (!scroller) throw Error("Expected a table wider than the viewport");
    scroller.scrollLeft = scroller.scrollWidth;
  });
  await check("table-end", "Total");
  resize(1280);
  await delay(350);
  await press("Hide assistant");
  await delay(140);
  await press("Dashboards");
  await check("place", "Pin to a dashboard");
  await press("Done");
  await run(() => {
    const box = [...document.querySelectorAll("div")].find(
      (el) =>
        el.classList.contains("overflow-y-auto") &&
        el.textContent.includes("All canvases") &&
        el.scrollHeight > el.clientHeight,
    );
    if (!box) throw Error("Missing canvas scroll");
    box.scrollTop = box.scrollHeight;
  });
  await delay(400);
  await check("lower", "No anomalies");
  const point = await run(() => {
    const title = [...document.querySelectorAll("button")]
      .find((node) => node.textContent === "Edit")
      .closest(".group");
    const bounds = title.getBoundingClientRect();
    return { x: Math.round(bounds.left + 6), y: Math.round(bounds.top + 4) };
  });
  move(point);
  await delay(200);
  await press("Edit");
  await delay(500);
  await check("edit", "Chart type");
  await press("Cancel");
};
