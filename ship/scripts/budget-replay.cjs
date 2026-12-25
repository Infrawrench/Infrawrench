const assert = require("node:assert/strict");

// Second budget form. The organization now has a member and the filter
// persisted by the first form, matching the offscreen Ship replay.
module.exports = async function budgetRecipients(page, capture) {
  const { run, field, press, wait, delay, scrollPanelEnd } = require("./ui-replay.cjs")(
    (code) => page.executeJavaScript(code),
    "budget",
  );
  await run(() => {
    window.__memberPicker = true;
  });
  await press("New budget");
  await wait(
    "Budget did not load recipients",
    (text) =>
      text.includes("Another address") ||
      text.includes("Add a member") ||
      text.includes("Nobody is emailed."),
  );
  await field("Name", "logs");
  await field("Monthly amount", "12.34");
  const save = async (name) => {
    await delay(160);
    await capture(page, "budget-" + name);
  };
  await scrollPanelEnd("Alert thresholds");
  await field("Threshold percent", "0");
  const threshold = () =>
    run(() => document.querySelector('[aria-label="Threshold percent"]').value);
  assert.equal(await threshold(), "1");
  await field("Threshold percent", "1100");
  assert.equal(await threshold(), "1000");
  await field("Threshold percent", "80");
  await save("threshold");
  await field("Threshold type", "forecast");
  assert.equal(
    await run(() => document.querySelector('[aria-label="Threshold type"]').value),
    "forecast",
  );
  await scrollPanelEnd("Alert thresholds");
  await save("forecast");
  const enter = async (address, accepted) => {
    await field("Add an email address", address);
    await run(() => {
      const input = document.querySelector('[aria-label="Add an email address"]');
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await wait(
      "Address " + address,
      async () =>
        (await run(() => document.querySelector('[aria-label="Add an email address"]').value)) ===
        (accepted ? "" : address),
    );
  };
  await enter("bad@.example.test", false);
  await enter("ada@outside.test", false);
  await save("domain-error");
  await enter("ADA@EXAMPLE.TEST", true);
  await enter("ada@example.test", true);
  await save("member");
  await scrollPanelEnd("Alert thresholds");
  await field("Add an email address", "external@example.test");
  await press("Add");
  await scrollPanelEnd("Alert thresholds");
  await save("recipients");
  assert.equal(
    await run(
      () => document.querySelector('[aria-label="Apply saved filter"]').selectedOptions[0].text,
    ),
    "Apply saved filter…",
  );
  await save("filter-picker");
  await field("Apply saved filter", "saved-test");
  await wait(
    "Filter did not apply",
    (text) => text.includes("Saved filter") && text.includes("Cloud scope"),
  );
  await save("filter-applied");
  await press("Cancel");
};
