const assert = require("node:assert/strict");

module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-issues",
    capture,
  );
  const ready = async (value) => {
    await wait("Issue destination " + value, () =>
      run(
        (value) =>
          [...document.querySelectorAll("select")].some(
            (node) => !node.disabled && node.value === value,
          ),
        value,
      ),
    );
  };
  const blocked = () =>
    run(
      () =>
        [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Create issue")
          ?.disabled,
    );
  await check("list", "File an issue");
  await press("File an issue");
  await check("choose", "Several trackers are connected");
  assert.equal(await blocked(), true);
  await press("Jira");
  await ready("bug");
  await check("jira", "File a Jira issue");
  await field("Project", "SEC");
  await ready("task");
  await field("Summary", "Review public bucket");
  await check("project", "Labels: infrawrench, posture-finding");
  assert.equal(await blocked(), false);
  await press("Linear");
  await ready("team-1");
  await check("linear", "File a Linear issue");
  assert.equal(await blocked(), false);
  await press("GitHub");
  await ready("17:example/checkout");
  await check("github", "File a GitHub issue");
  assert.equal(await blocked(), false);
  await field("Repository", "18:review/catalog");
  await check("permission", "Review permissions on GitHub");
  assert.equal(await blocked(), true);
  await press("Cancel");
  await check("cancelled", "File an issue", "Create issue");
};
