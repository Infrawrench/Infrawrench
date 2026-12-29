const assert = require("node:assert/strict");

// Exercise the two local drafts without submitting a team or billing request.
module.exports = async (evaluate, name) => {
  const { check, wait, field, run, press } = require("./ui-replay.cjs")(evaluate, name);
  if (name === "settings-team") {
    await wait("Team loaded", (text) => text.includes("Sam Example"));
    const controls = () =>
      run(() =>
        [...document.querySelectorAll("select")]
          .filter((el) => /^(Invite role|Role for )/.test(el.getAttribute("aria-label") ?? ""))
          .map((el) => [
            el.getAttribute("aria-label"),
            el.value,
            [...el.options].map((o) => o.value),
          ]),
      );
    const choices = ["role-admin", "role-member", "role-reviewer"];
    assert.deepEqual(await controls(), [
      ["Invite role", "role-member", choices],
      ["Role for sam@example.test", "role-reviewer", choices],
    ]);
    assert.equal(
      await run(
        () =>
          [...document.querySelectorAll("button")].filter((el) => el.innerText.trim() === "Remove")
            .length,
      ),
      1,
    );
    await field("Invite email address", "lee@example.test");
    await field("Invite role", "role-reviewer");
    await check("draft", "Members (2)");
    assert.equal((await controls())[0][1], "role-reviewer");
    return;
  }
  if (name === "settings-roles") {
    await wait("Roles loaded", (text) => text.includes("Reviewer"));
    await press("New role");
    await field("role-name", "Log reviewers");
    await field("accounts:read");
    await field("role-extra-permission", " logs:* ");
    await press("Add");
    await check("draft", "logs:*");
    await press("Remove permission logs:*");
    await wait("Wildcard removed", (text) => !text.includes("logs:*"));
    await press("Cancel");
    await wait("Role editor closed", (text) => !text.includes("Wildcard or custom permission"));
    return;
  }
  throw Error("Unexpected team draft " + name);
};
