const assert = require("node:assert/strict");

// Shared by the isolated Electron settings build and Ship's fixture transport.
// Type and toggle local drafts only. Neither fixture needs a tracker account.
module.exports = async (evaluate, key, capture, selectEvidence) => {
  const section = key.replace(/^settings-/, "");
  const { run, check, field, press, wait } = require("./ui-replay.cjs")(
    evaluate,
    "settings-" + section,
    capture,
  );
  const disabled = (label) =>
    run(
      (label) =>
        [...document.querySelectorAll("button")].find((el) => el.innerText.trim() === label)
          ?.disabled,
      label,
    );
  const toggle = async (label) => {
    await field(label);
    assert.equal(
      await run(
        (label) =>
          [...document.querySelectorAll('input[type="checkbox"]')].some(
            (el) =>
              el.checked &&
              (el.getAttribute("aria-label") === label ||
                el.closest("label")?.innerText.includes(label)),
          ),
        label,
      ),
      true,
    );
  };
  if (section === "jira" || section === "linear") {
    const jira = section === "jira";
    const name = jira ? "Jira" : "Linear";
    await wait("Disconnected " + name, (text) => text.includes("Connect " + name));
    assert.equal(await disabled("Connect " + name), true);
    assert.equal(await disabled("Verify"), true);
    if (jira) {
      await field("Site URL", "https://fixture.invalid");
      await field("Account email", "reviewer@example.invalid");
      assert.equal(await disabled("Connect Jira"), false);
      assert.equal(await disabled("Verify"), true);
    }
    await field(jira ? "API token" : "API key", "fixture-only");
    await toggle("Mark a cost anomaly explained when its " + name + " issue is done");
    assert.equal(await disabled("Connect " + name), false);
    assert.equal(await disabled("Verify"), false);
    assert.equal(
      await run(() =>
        [...document.querySelectorAll('input[type="password"]')].some(
          (el) => el.value === "fixture-only",
        ),
      ),
      true,
    );
    await check("edited", "Connect " + name);
    return;
  }
  if (section === "github-issues") {
    await wait("GitHub filing", (text) =>
      text.includes("Allow findings to be filed as GitHub issues"),
    );
    await toggle("Allow findings to be filed as GitHub issues");
    if (selectEvidence) {
      await selectEvidence(
        "github-resolution-options",
        'select:has(option[value="comment"]):has(option[value="close"])',
        ["Close the issue with a comment", "Comment on the issue, leave it open", "Do nothing"],
        "none",
      );
    } else {
      await field("When a finding goes away", "none");
    }
    assert.equal(
      await run(() =>
        [...document.querySelectorAll("select")].some(
          (el) => el.selectedOptions[0]?.textContent === "Do nothing",
        ),
      ),
      true,
    );
    assert.equal(await disabled("Add route"), true);
    await check("edited", "Terraform pull requests");
    return;
  }
  if (section === "pr-checks") {
    await wait("Empty checks", (text) => text.includes("No checks have been posted yet."));
    assert.equal(await disabled("Turn on checks"), true);
    await press("Refresh");
    await wait("Refresh completed", async () => (await disabled("Refresh")) === false);
    await check("refreshed", "No checks have been posted yet.", "Preview a pull request");
    return;
  }
  throw Error("Unknown tracker settings section " + key);
};
