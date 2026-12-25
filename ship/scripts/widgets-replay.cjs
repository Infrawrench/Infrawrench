const { setTimeout: delay } = require("node:timers/promises");
module.exports = async function widgetsReplay(evaluate, capture) {
  const { wait, press, field, check } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-widgets",
    capture,
  );
  await press("Edit graph script");
  await wait(
    "custom graph source",
    (text) => text.includes("graph.controls.select") && text.includes("Save & preview runs"),
  );
  await check("editor", "Preview");
  await press("Preview");
  await wait("rendered preview", () =>
    evaluate('!!document.querySelector(":is(dialog,[role=dialog]) .recharts-wrapper")'),
  );
  await delay(2400);
  await check("preview", "Request latency");
  await press("Close editor");
  await wait("close editor", () =>
    evaluate('!document.querySelector("[aria-label=\\"Close editor\\"]")'),
  );
  await evaluate(`{
    const add=[...document.querySelectorAll("button")].find(b=>b.innerText.trim().replace(/\\s/g,"")==="+Add");
    add.scrollIntoView({block:"end"});
    for(let el=add.parentElement;el;el=el.parentElement)if(el.scrollTop)el.scrollTop=el.scrollHeight;
  }`);
  await delay(420);
  await check("lower", "Data transfer");
  await evaluate(
    `[...document.querySelectorAll("button")].find(b=>b.innerText.trim().replace(/\\s/g,"")==="+Add").click()`,
  );
  await check("add", "Custom graph");
  await evaluate(
    `[...document.querySelectorAll("button")].find(b=>b.innerText.trim().endsWith("Custom graph")).click()`,
  );
  await check("picker", "Add a custom graph", "Loading…");
  await field("New graph name", "Deployments");
  await check("create", "Create");
  await evaluate(
    'document.querySelector("dialog").dispatchEvent(new Event("cancel",{cancelable:true}))',
  );
  await wait("picker closed", (t) => !t.includes("Add a custom graph"));
  for (const key of ["ArrowRight", "ArrowDown"]) {
    await evaluate(`{
      const resize=document.querySelector('[aria-label^="Resize Request latency"]');
      for(let el=resize.parentElement;el;el=el.parentElement)if(el.scrollTop)el.scrollTop=0;
      resize.dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(key)},bubbles:true,cancelable:true}));
    }`);
    await delay(160);
  }
  await wait("resize", () =>
    evaluate(
      `!!document.querySelector('[aria-label^="Resize Request latency, now 3 columns wide, 2 rows tall"]')`,
    ),
  );
  await delay(1400);
  await check("resized", "Request latency");
};
