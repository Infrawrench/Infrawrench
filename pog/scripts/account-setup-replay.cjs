const assert = require("node:assert/strict");
const replay = require("./ui-replay.cjs");

exports.submit = async (page, name, capture) => {
  const ui = replay(
    (code) => page.executeJavaScript(code),
    name,
    (key) => capture(page, key),
  );
  const cloud = name === "org-account-new";
  const writer = () => ui.run(() => window.__accountFixture);
  // Only the in-memory comparison renderer may reach the submit button.
  assert.deepEqual(await writer(), { scene: name, attempts: 0, saved: false });
  await ui.press("Hide least-privilege template");
  await ui.press("Generate least-privilege AWS IAM policy (JSON)");
  await ui.wait("Reopened policy", (text) => text.includes("InfrawrenchCosts"));
  await ui.scrollPanelEnd("InfrawrenchCosts");
  await ui.press("Add account");
  if (cloud) {
    await ui.wait("Account denial", (text) => text.includes("Account creation failed"));
    assert.deepEqual(await writer(), { scene: name, attempts: 1, saved: false });
    assert.equal(
      await ui.run(
        () =>
          document.getElementById("add-account-field-secretAccessKey")?.value === "fixture-only",
      ),
      true,
    );
    await ui.scrollPanelEnd("InfrawrenchCosts");
    await ui.check("denied", "Account creation failed");
    await ui.press("Add account");
  }
  // Outside the infrastructure page the sidebar account list is hidden.
  await ui.wait("Account added", () =>
    ui.run(() => window.__accountFixture.saved && !document.getElementById("add-account-name")),
  );
  assert.deepEqual(await writer(), { scene: name, attempts: cloud ? 2 : 1, saved: true });
  await ui.press("Manage accounts");
  await ui.check("added", "Example account", "No accounts connected yet.");
  if (cloud) return;

  for (const type of ["keyDown", "keyUp"]) page.sendInputEvent({ type, keyCode: "Escape" });
  await ui.wait("Closed account manager", (text) => !text.includes("Add account"));
  await ui.run(() => {
    const grid = Array.from(document.querySelectorAll("li button")).find(
      (button) => button.innerText.split("\n")[0].trim() === "Infrastructure",
    );
    if (!grid) throw Error("Missing Infrastructure card");
    grid.click();
  });
  await ui.wait("Local sidebar", (text) => text.includes("Example account"));
  await ui.run(() => {
    const button = document.querySelector('button[title="Delete account"]');
    if (
      !button ||
      button.getBoundingClientRect().left >= 240 ||
      !button.parentElement.innerText.includes("Example account")
    )
      throw Error("Missing local account delete control");
    button.click();
  });
  const disabled = () =>
    ui.run(() => {
      const modal = document.getElementById("confirm-delete-input")?.closest("dialog");
      return Array.from(modal?.querySelectorAll("button") ?? []).find(
        (button) => button.innerText === "Delete account",
      )?.disabled;
    });
  await ui.wait("Confirmation", () => disabled());
  await ui.check("delete", "This action cannot be undone.");
  await ui.field("Type Example account to confirm", "Example account ");
  assert.equal(await disabled(), true);
  await ui.field("Type Example account to confirm", "Example account");
  assert.equal(await disabled(), false);
  await ui.press("Cancel");
  await ui.wait(
    "Cancelled",
    (text) => text.includes("Example account") && !text.includes("This action cannot be undone."),
  );
  assert.deepEqual(await writer(), { scene: name, attempts: 1, saved: true });
};

exports.tree = async (page, capture) => {
  const ui = replay((code) => page.executeJavaScript(code), "account-tree");
  const home = "#/home?product=infrastructure";
  async function frame(key, route = home) {
    await ui.delay(300);
    const snapshot = await capture(page, key);
    assert.equal(snapshot.route, route);
    assert.doesNotMatch(
      snapshot.text,
      /Error loading resources|Account not found|Resource not found|Something went wrong!/,
    );
  }
  async function click(name, disclosure = "") {
    await ui.run(
      (name, disclosure) => {
        const row = Array.from(document.querySelectorAll("button")).find(
          (button) =>
            button.getClientRects().length &&
            button.getBoundingClientRect().left < 240 &&
            button.getBoundingClientRect().top > 68 &&
            (!disclosure || button.previousElementSibling?.title === disclosure) &&
            Array.from(button.querySelectorAll("span")).some((span) => span.textContent === name),
        );
        const target = disclosure ? row?.previousElementSibling : row;
        if (!target || target.disabled || (disclosure && target.title !== disclosure))
          throw Error("Missing sidebar control for " + name + " " + disclosure);
        target.click();
      },
      name,
      disclosure,
    );
  }
  await ui.wait("Fixture accounts", (text) => text.includes("Infra") && text.includes("Empty"));
  await frame("account-tree");
  await click("Infra", "Expand resources");
  await ui.wait("Project", (text) => text.includes("Example project"));
  await frame("account-expanded");
  await click("Empty", "Expand resources");
  await ui.wait(
    "Both open",
    (text) => text.includes("Example project") && text.includes("No resources"),
  );
  await frame("accounts-expanded");
  await click("Infra", "Collapse");
  await ui.wait(
    "Only empty open",
    (text) => !text.includes("Example project") && text.includes("No resources"),
  );
  await frame("account-empty");
  await click("Empty", "Collapse");
  await ui.wait(
    "Both closed",
    (text) => !text.includes("Example project") && !text.includes("No resources"),
  );
  await frame("accounts-closed");
  await click("Infra");
  await ui.wait(
    "Account detail",
    (text) => text.includes("Example project") && text.includes("Update credentials"),
  );
  await frame("account-detail", "#/accounts/one");
  await click("Infra", "Expand resources");
  await ui.wait("Sidebar resource", () =>
    ui.run(() =>
      Array.from(document.querySelectorAll("button")).some(
        (button) =>
          button.getBoundingClientRect().left < 240 && button.innerText.includes("Example project"),
      ),
    ),
  );
  await click("Example project");
  await ui.wait("Resource detail", (text) => text.includes("Workspace Geo"));
  await frame("account-resource", "#/resource/one/r1");
};
