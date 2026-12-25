const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Exercise the two local drafts without submitting a team or billing request.
module.exports = async (evaluate, name, capture, out) => {
  const { check, wait, field, run, press } = require("./ui-replay.cjs")(evaluate, name, capture);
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
    if (out) {
      assert.equal(await evaluate("window.__comparisonSettings === true"), true);
      await run(() => {
        window.__rolePrompt = { before: window.confirm, prompts: [], deletes: [] };
        window.confirm = (prompt) => {
          window.__rolePrompt.prompts.push(prompt);
          return false;
        };
        window.__organizationReplay = (method, url) => {
          if (method === "DELETE" && url.includes("/team/roles/")) {
            window.__rolePrompt.deletes.push(url);
            return { ok: true };
          }
        };
      });
      try {
        const buttons = () =>
          run(() =>
            [...document.querySelectorAll("button")]
              .filter((b) => ["Edit", "Delete"].includes(b.innerText.trim()))
              .map((b) => b.innerText.trim()),
          );
        assert.deepEqual(await buttons(), ["Edit", "Delete"]);
        await press("Delete");
        const { prompts, deletes } = await run(() => ({
          prompts: window.__rolePrompt.prompts,
          deletes: window.__rolePrompt.deletes,
        }));
        assert.deepEqual(prompts, ['Delete the role "Reviewer"? This cannot be undone.']);
        assert.deepEqual(deletes, []);
        assert.deepEqual(await buttons(), ["Edit", "Delete"]);
        await capture("role-cancelled");
        const evidence = {
          kind: "confirm",
          prompt: prompts[0],
          outcomes: [{ confirmed: false, deleteRequests: deletes.length }],
        };
        fs.writeFileSync(
          path.join(out, "role-delete.electron-popup.json"),
          JSON.stringify(evidence, null, 2),
        );
      } finally {
        await evaluate(
          "window.confirm=window.__rolePrompt.before;delete window.__rolePrompt;delete window.__organizationReplay",
        );
      }
    }
    return;
  }
  throw Error("Unexpected team draft " + name);
};

// Install the restricted membership before CloudSettings requests permissions.
module.exports.readonly = async (evaluate, route) => {
  const { run, wait } = require("./ui-replay.cjs")(evaluate, "roles-readonly");
  await run((route) => {
    window.__membershipRequests = 0;
    window.__organizationReplay = (method, path) => {
      if (method === "GET" && path === "/api/org/fixture/team/me") {
        window.__membershipRequests++;
        return { permissions: ["team:role:read", "team:read"] };
      }
    };
    location.hash = route;
  }, route);
  await wait(
    "Read-only roles",
    (text) => text.includes("Reviewer") && text.includes("Default dashboard:"),
  );
  assert(await evaluate("window.__membershipRequests>0"));
  assert.deepEqual(
    await run(() =>
      [...document.querySelectorAll("button,select")]
        .filter(
          (el) =>
            ["New role", "Edit", "Delete"].includes(el.innerText.trim()) ||
            el.getAttribute("aria-label")?.startsWith("Default dashboard for"),
        )
        .map((el) => el.innerText),
    ),
    [],
  );
};
