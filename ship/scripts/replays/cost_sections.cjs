// Exercise view changes only. Provider and organization writes stay out of this replay.
module.exports = async (evaluate, name, capture) => {
  const { check, run, press, field } = require("../ui-replay.cjs")(evaluate, name, capture);
  const visit = async (tab, key, text) => {
    await press(tab);
    await check(key, text);
  };
  await visit("Carbon", "carbon", "API worker");
  await run(() => {
    const details = [...document.querySelectorAll("summary,button")].find((node) =>
      node.innerText.includes("were not estimated"),
    );
    if (!details) throw Error("Missing carbon coverage details");
    details.click();
  });
  await check("carbon-details", "Archive node");
  await visit("Network", "network", "Top flows by estimated cost");
  await visit("Commitments & credits", "commitments", "Platform credits");
  await visit("Alerts", "alerts", "Change alerts");
  await visit("Savings", "savings", "Potential savings");
  await press("Archived 0");
  await field("Kind", "oversized");
  await check("savings-filter", "Potential (filtered)");
  await press("Save view");
  await check("savings-save", "Description (optional)");
  await run(() => {
    const dialog = document.querySelector("dialog[open]");
    const save = [...dialog.querySelectorAll("button")].find((el) => el.innerText === "Save view");
    if (!save?.disabled || document.activeElement !== dialog.querySelector("input"))
      throw Error("An empty view must start with Name focused and Save disabled");
  });
  await field("Name", "Compute review");
  await field("Description (optional)", "Check after the next scan.");
  await check("savings-draft", "Description (optional)");
  await press("Cancel");
  await press("Clear filters");
  await press("Open 0");
  await press("Refresh");
  await check("savings-list", "Downsize worker");
  await field("Select all findings in this list");
  await check("savings-selected", "2 selected");
  await field("New status", "archived");
  await press("Change status");
  await check("savings-note", "Move 2 finding(s) to Archived");
  await field("Note (optional)", "Reviewed together");
  await check("savings-note-draft", "Note (optional)");
  await press("Cancel");
  await press("Clear selection");
  await field("Status of worker", "completed");
  await check("savings-complete", "Move 1 finding(s) to Completed");
  await press("Cancel");
  await field("Tag", "team");
  await field("Tag value", "ops");
  await check("savings-tag", "Downsize worker", "Idle cache");
  await visit("Allocation", "allocation", "Tags & allocation");
};
