// Only run preloaded reports and edit drafts. No save, export or share action.
module.exports = async (evaluate, name, capture) => {
  const { check, run, press, field, wait, scrollPanelEnd, delay } = require("../ui-replay.cjs")(
    evaluate,
    name,
    capture,
  );
  const scrollTop = () =>
    run(() => {
      const panel = [...document.querySelectorAll("main,div")].find(
        (el) =>
          el.clientHeight > 0 &&
          el.scrollHeight > el.clientHeight &&
          ["auto", "scroll"].includes(getComputedStyle(el).overflowY) &&
          el.innerText.includes("Export CSV"),
      );
      if (panel) panel.scrollTop = 0;
    });
  const selectMatch = async (label, text, total) => {
    const input = "Filter " + label;
    await field(input, text);
    await run((name) => {
      const query = [...document.querySelectorAll('input[role="combobox"]')].find(
        (el) => el.getAttribute("aria-label") === name && el.getClientRects().length,
      );
      if (!query?.getAttribute("aria-activedescendant"))
        throw Error("Missing search result for " + name);
      query.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    }, input);
    await wait(label, (value) => value.includes(total + " selected"));
  };
  const open = async (tab, step, label, marker) => {
    await press(tab);
    await check(step, label);
    await press(label, true);
    await wait(label, (text) => text.includes(marker) && text.includes("Export CSV"));
    await scrollPanelEnd(marker);
    // Recharts animates paths and stacked bar heights on first render.
    await delay(1800);
  };

  await open("Network", "network", "Service traffic", "Attributed to a pair");
  await check("network-cost", "Totals by Traffic class");
  await press("Bytes");
  await delay(1800);
  await check("network-bytes", "Totals by Traffic class");
  await scrollTop();
  await press("Edit");
  await check("network-edit", "Edit network flow report");
  await run(() => {
    const buttons = [...document.querySelectorAll("button")].filter(
      (button) => button.getClientRects().length,
    );
    const cancel = buttons.find((button) => button.innerText.trim() === "Cancel");
    const save = buttons.find((button) => button.innerText.trim() === "Save");
    if (!cancel || !save) throw Error("Missing report actions");
    save.scrollIntoView({ block: "center", behavior: "instant" });
  });
  await check("network-footer", "Save");
  await press("Direction");
  await selectMatch("Direction", "ingr", 1);
  await selectMatch("Direction", "egr", 2);
  await check("network-filter", "2 selected");
  await press("Clear");
  await wait(
    "clear direction",
    (value) => value.includes("2 available") && !value.includes("2 selected"),
  );
  await press("Direction");
  await press("Cancel");

  await open("Commitments & credits", "commitments", "Compute coverage", "Measured from cost data");
  await check("coverage", "us-east-1");
  await field("Chart", "netSavings");
  await delay(1800);
  await check("savings", "us-east-1");
  await press("us-east-1");
  await delay(1800);
  const hidden = await run(() =>
    [...document.querySelectorAll("button")]
      .find((el) => el.innerText.trim() === "us-east-1")
      ?.getAttribute("aria-pressed"),
  );
  if (hidden !== "false") throw Error("Commitment legend did not hide the selected region.");
  await check("hidden", "eu-west-1");
  await scrollTop();
  await press("Edit");
  await check("commitment-edit", "Save changes");
  await press("Providers");
  await press("Providers");
  await selectMatch("Providers", "aws", 1);
  await press("Providers");
  await check("commitment-filter", "AWS", "1 selected");
  await press("Remove the Providers filter");
  if (await run(() => Boolean(document.querySelector('button[aria-label="Remove AWS"]')))) {
    throw Error("Removed provider is still selected");
  }
  await press("Cancel");
};
