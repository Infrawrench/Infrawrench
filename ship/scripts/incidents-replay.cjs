module.exports = async (evaluate, capture) => {
  const { press, field, check, run, delay } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-incidents",
    capture,
  );
  await check("list", "Checkout unavailable");
  await press("Declare incident");
  await check("declare", "Tell the public");
  await field("Checkout is returning 500s", "Job failure");
  await press("SEV3");
  await run(() => {
    const el = Array.from(document.querySelectorAll("select")).find((s) =>
      Array.from(s.options).some((o) => o.value === "main"),
    );
    el.value = "main";
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await delay(100);
  await press("Edge");
  await check("public", "Affected components");
  await press("Cancel");
  await run(() =>
    Array.from(document.querySelectorAll("button"))
      .find((b) => b.innerText.includes("Checkout unavailable"))
      .click(),
  );
  await check("detail", "Rerouted the checkout queue");
  await press("Postmortem");
  await check("draft", "Postmortem draft");
};
