const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = async function replay(evaluate, capture = async () => {}) {
  const run = (fn, ...args) => evaluate(`(${fn.toString()})(...${JSON.stringify(args)})`);
  async function expect(step, detail) {
    let text;
    for (let i = 0; i < 55; i++) {
      text = await run(() => document.body.innerText);
      if (text.includes(detail)) {
        await delay(240);
        if (step) await capture("org-tool-resource-" + step);
        return;
      }
      await delay(60);
    }
    assert.fail(step + " missing " + detail + ": " + text.slice(-420));
  }
  async function press(name) {
    await run((name) => {
      const el = [...document.querySelectorAll("button,[role=tab]")].find(
        (el) => el.getClientRects().length && el.innerText.trim() === name,
      );
      if (!el || el.disabled) throw Error("Unavailable resource control " + name);
      el.click();
    }, name);
    await delay(100);
  }
  async function edit(placeholder, value) {
    await run(
      (hint, value) => {
        const el = [...document.querySelectorAll("input,textarea")].find(
          (el) => el.placeholder === hint && el.getClientRects().length,
        );
        if (!el || el.disabled) throw Error("Missing resource input " + hint);
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
        setter.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      },
      placeholder,
      value,
    );
    await delay(110);
  }

  await expect("", "Dependencies");
  const modal = require("./ui-replay.cjs")(evaluate, "org-tool-resource", capture);
  await press("Edit VPC…");
  await modal.check("edit", "DNS resolution");
  await modal.press("Cancel");
  await press("Delete VPC…");
  await modal.check("delete", "This action cannot be undone.");
  await modal.field("confirm-delete-input", "payments");
  await modal.check("confirm", "Delete VPC");
  await modal.press("Cancel");
  await press("Get credentials…");
  await modal.check("formats", "JSON document");
  await modal.press("Generate");
  await modal.check("generated", "Only shown once.", "synthetic-value");
  await modal.press("Reveal credential for Key");
  await modal.check("revealed", "synthetic-value");
  await modal.press("Close");
  await press("Lease");
  await expect("lease", "Set lease…");
  await press("Set lease…");
  await expect("lease-editor", "New lease");
  await press("1 week");
  await edit("Load-test cluster for the Q3 launch", "Release window");
  await run(() =>
    document
      .querySelector("dialog input[type=checkbox],[role=dialog] input[type=checkbox]")
      .click(),
  );
  await expect("lease-delete", "Create lease");
  await press("Cancel");
  await press("Ownership");
  await expect("ownership", "Or a team");
  const ticket = "https://linear.app/acme/issue/ENG-482";
  await edit(ticket, "not a link");
  await press("Save");
  await expect("owner-invalid", "The ticket link must be a full URL");
  await press("Discard changes");
  await edit("Platform team", "Platform team");
  await edit("Staging load tests for the checkout rewrite", "Test network");
  await edit(ticket, "https://example.org/work/ENG-482");
  await expect("owner-edit", "Discard changes");
  await press("Save");
  await expect("owner-saved", "Ownership saved.");
  await press("Blast radius");
  await expect("blast", "depend on payments");
  await press("Dependencies");
  await expect("dependencies", "worker");
  await press("Connect resource");
  await expect("connect", "No resources found");
};
