// Pair each interaction with cost_settings_fixture.py. Only the fixture centre is saved.
const assert = require("node:assert/strict");

module.exports = async (evaluate, capture, name, choose) => {
  const { run, wait, press, field, check } = require("./ui-replay.cjs")(evaluate, name, capture);
  const scrollDialog = async (action) =>
    run((action) => {
      const button = [...document.querySelectorAll("button")].find((b) => b.innerText === action);
      let panel = button;
      while (panel && getComputedStyle(panel).overflowY !== "auto") panel = panel.parentElement;
      if (!button || !panel || button.disabled) throw Error("Missing dialog action " + action);
      panel.scrollTop = panel.scrollHeight;
      const bounds = button.getBoundingClientRect(),
        area = panel.getBoundingClientRect();
      if (bounds.top < area.top || bounds.bottom > area.bottom) throw Error("Hidden " + action);
    }, action);
  const close = async () => {
    await press("Cancel");
    await wait(
      "Cancel returned to the list",
      async () =>
        await run(
          () =>
            ![...document.querySelectorAll('dialog[open], [role="dialog"]')].some(
              (el) => el.getClientRects().length,
            ),
        ),
    );
  };
  if (name === "settings-cost-centres") {
    assert.equal(await evaluate("window.__comparisonSettings === true"), true);
    await field("Cost centre name", "Platform");
    await check("draft", "Add a cost centre");
    await press("Add");
    await check("added", "Rename", "No cost centres yet.");
    assert.deepEqual(await evaluate("window.__createdCentre"), {
      id: "dept",
      name: "Platform",
      description: null,
      parentId: null,
    });
    await press("Rename");
    await wait("rename", () =>
      run(
        () => document.querySelector('input[aria-label="Rename Platform"]')?.value === "Platform",
      ),
    );
    await check("rename", "Delete");
  } else if (name === "settings-virtual-tags") {
    await press("New virtual tag");
    await check("new", "+ Add rule");
    await field("Name", "Delivery team");
    await field("Key", "delivery-team");
    await check("draft", "Description");
    const values = () =>
      run(() =>
        Array.from(document.querySelectorAll('input[placeholder="payments"]'), (el) => el.value),
      );
    await field("Value", "Platform");
    await press("+ Add rule");
    assert.deepEqual(await values(), ["Platform", ""]);
    await press("Move rule down");
    assert.deepEqual(await values(), ["", "Platform"]);
    await scrollDialog("Save");
    await check("reordered", "Rule 2");
    await run(() => {
      const buttons = [...document.querySelectorAll("button")].filter(
        (el) => el.innerText === "Remove",
      );
      if (buttons.length !== 2) throw Error("Missing virtual tag rule");
      buttons[1].click();
    });
    await wait("Removed the moved rule", async () => (await values()).length === 1);
    assert.deepEqual(await values(), [""]);
    await scrollDialog("Save");
    await check("removed", "Rule 1", "Rule 2");
    await close();
  } else if (name === "settings-cost-exports") {
    await press("New export");
    await check("new", "Column layout");
    await field("Name", "Finance");
    await choose(
      "cost-export-layout",
      "select:has(option[value='focus-1.4'])",
      ["Infrawrench columns", "FOCUS 1.4", "FOCUS 1.3"],
      "focus-1.4",
    );
    await check("focus", "Objects follow FOCUS 1.4");
    await scrollDialog("Create export");
    await field("Bucket", "reports-demo");
    await check("bucket", "Path-style addressing");
    await press("HTTPS endpoint");
    await wait("Changed export destination", (text) => text.includes("X-Infrawrench-Object-Key"));
    await scrollDialog("Create export");
    await field("Method", "PUT");
    assert.equal(
      await run(() => document.querySelector("select:has(option[value='PUT'])").value),
      "PUT",
    );
    await check("https", "X-Infrawrench-Object-Key", "Path-style addressing");
    await close();
  } else if (name === "settings-billing-rules") {
    await field("Rule name", "Customer discount");
    await field("Percent", "0");
    await check("invalid", "0% changes nothing");
    await choose(
      "billing-adjustment",
      'select[aria-label="Adjustment"]',
      ["Markup or discount", "Fixed amount", "Reallocation", "Tiered rate", "Custom expression"],
      "tiered",
    );
    await check("tiers", "Add a tier");
    await press("Add a tier");
    const tierLimits = () =>
      run(() =>
        [...document.querySelectorAll('input[aria-label$=" upper bound"]')].map(
          (input) => input.value,
        ),
      );
    assert.deepEqual(await tierLimits(), ["10000", "50000", "100000"]);
    await field("Tier 4 percent", "1.5");
    await check("tier-added", "above 100000");
    await run(() => {
      const last = document.querySelector('input[aria-label="Tier 4 percent"]');
      const remove = last?.parentElement?.querySelector("button");
      if (last?.value !== "1.5" || remove?.innerText !== "Remove")
        throw Error("Missing editable last tier");
      remove.click();
    });
    await wait(
      "Removed last tier",
      (text) => text.includes("above 50000") && !text.includes("above 100000"),
    );
    assert.deepEqual(await tierLimits(), ["10000", "50000"]);
    await field("Adjustment", "expression");
    await field("Pricing expression", 'if provider == "aws" then cost * 0.9');
    await check("expression", "The expression is valid.");
    const toggleReference = () =>
      run(() => {
        const summary = [...document.querySelectorAll("summary")].find(
          (el) => el.innerText === "Expression reference",
        );
        if (!summary) throw Error("Missing expression reference");
        summary.click();
        return summary.parentElement.open;
      });
    assert.equal(await toggleReference(), true);
    await check("reference", "Text is compared exactly.");
    assert.equal(await toggleReference(), false);
    await wait(
      "Closed expression reference",
      (text) => !text.includes("Text is compared exactly."),
    );
  } else if (name === "settings-custom-cost-sources") {
    await field("Source name", "Colo invoices");
    await field("Default currency", "GBP");
    await field("Description", "North region");
    await check("draft", "Add a custom cost source");
  }
};
