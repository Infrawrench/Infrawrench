const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Capture the form around native pickers. Chromium's system menu and prompt
// are outside capturePage, so record their choices and effects separately.
module.exports = async (page, capture, selectEvidence, out) => {
  const { run, field, press, wait, delay, scrollPanelEnd } = require("../ui-replay.cjs")(
    (code) => page.executeJavaScript(code),
    "budget",
  );
  const save = async (step) => {
    await scrollPanelEnd("Alert thresholds");
    await delay(170);
    await capture(page, "budget-" + step);
  };

  await run(() => {
    window.__memberPicker = true;
  });
  await press("New budget");
  await wait(
    "Member picker",
    async () => await run(() => !!document.querySelector('[aria-label="Add a member"]')),
  );
  await field("Name", "Logs");
  await field("Monthly amount", "12.34");
  await field("Add an email address", "ada@example.test");
  await save("preview");
  await press("Add");
  await wait(
    "Member added",
    async () =>
      await run(
        () =>
          !!document.querySelector('[aria-label="Remove Ada"]') &&
          document.querySelector('[aria-label="Add an email address"]').value === "",
      ),
  );
  await save("added");
  await press("Remove Ada");
  await wait(
    "Member removed",
    async () => await run(() => !document.querySelector('[aria-label="Remove Ada"]')),
  );
  await selectEvidence(
    page,
    "budget-threshold-menu",
    'select[aria-label="Threshold type"]',
    ["Actual spend", "Forecast"],
    "forecast",
  );
  await save("threshold-menu");

  await press("Query");
  await field("Cost filter query", "provider = 'aws'");
  await press("Rows");
  const action = "Save these rows as a filter…";
  await wait("Savable rows", (text) => text.includes(action));
  let prompt = "";
  const outcomes = [];
  for (const reply of [null, "   ", "  AWS costs  "]) {
    const message = await run(
      (action, answer) => {
        const saveFilter = Array.from(document.querySelectorAll("button")).find(
          (el) => el.innerText === action,
        );
        if (!saveFilter || saveFilter.disabled) throw Error("Missing saved filter action");
        const original = window.prompt;
        const messages = [];
        try {
          window.prompt = (text) => {
            messages.push(text);
            return answer;
          };
          saveFilter.click();
        } finally {
          window.prompt = original;
        }
        if (messages.length !== 1) throw Error("Unexpected prompt count");
        return messages[0];
      },
      action,
      reply,
    );
    if (!prompt) prompt = message;
    assert.equal(message, prompt);
    if (reply?.trim()) await wait("Named filter", (text) => text.includes("AWS costs"));
    else await delay(160);
    const saved = await run(() => window.__comparisonFilter ?? null);
    if (reply?.trim()) {
      assert.equal(saved.name, reply.trim());
      assert.deepEqual(saved.filters, [{ dimension: "provider", op: "in", values: ["aws"] }]);
    } else assert.equal(saved, null);
    outcomes.push({ reply, saved });
    if (reply === null) await save("name-filter");
  }
  fs.writeFileSync(
    path.join(out, "budget-name-filter.electron-popup.json"),
    JSON.stringify({ kind: "prompt", prompt, outcomes }, null, 2),
  );
  await save("action-saved");
  await press("Cancel");
};
