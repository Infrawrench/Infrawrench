const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async function dashboardReplay(page, capture, out) {
  const run = (fn, ...args) =>
    page.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  assert.equal(await run(() => sessionStorage.getItem("fixture-dashboard")), "1");
  const sidebarRows = await run(() =>
    Array.from(document.querySelectorAll("aside button"))
      .filter((el) => el.getClientRects().length && el.innerText.trim().startsWith("⊞"))
      .map((el) => el.innerText.trim().slice(1).trim()),
  );
  assert.deepEqual(sidebarRows, ["Home", "Operations"], "Initial cloud dashboards");
  const tabs = () =>
    run(() =>
      Array.from(document.querySelectorAll('[role="tablist"] [role="tab"]'), (el) =>
        el.innerText.trim(),
      ),
    );
  const click = async (name) => {
    await run((label) => {
      const button = Array.from(document.querySelectorAll("button"))
        .reverse()
        .find(
          (e) =>
            !e.disabled &&
            e.getClientRects().length &&
            [e.innerText.trim(), e.ariaLabel, e.title].includes(label),
        );
      if (!button) throw Error("Missing " + label + ": " + document.body.innerText.slice(-500));
      button.click();
    }, name);
    await delay(260);
  };
  const select = async (label, value) => {
    await run(
      (label, value) => {
        const field = Array.from(document.querySelectorAll("select")).find(
          (el) => el.ariaLabel === label,
        );
        if (!field) throw Error("Missing " + label);
        field.value = value;
        field.dispatchEvent(new Event("change", { bubbles: true }));
      },
      label,
      value,
    );
    await delay(100);
  };
  const snap = async (name, expected) => {
    const info = await capture(page, "dashboard-" + name);
    if (!info.text.includes(expected))
      throw Error("Missing " + expected + ": " + info.text.slice(-550));
  };
  const press = async (key, metaKey = false) => {
    await run(
      (key, metaKey) =>
        document.activeElement.dispatchEvent(
          new KeyboardEvent("keydown", { key, metaKey, bubbles: true, cancelable: true }),
        ),
      key,
      metaKey,
    );
    await delay(280);
  };
  const query = async (value) => {
    await run((value) => {
      const input = document.querySelector("input[role=combobox]");
      if (!input || document.activeElement !== input) throw Error("Palette lost focus");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
    await delay(470);
  };
  await press("k", true);
  await snap("palette", "QUICK ACTIONS");
  await query(">");
  await press("PageDown");
  await snap("actions", "Connect account");
  await press("PageUp");
  await query(">zzzzz");
  await snap("no-actions", "No actions match “zzzzz”");
  await query("zzzzz");
  await snap("no-results", "Nothing matches “zzzzz”");
  await query("Operations");
  await snap("search", "Star Operations");
  // Mod+Enter pins a result. Pinning the active dashboard reuses its tab.
  await press("Enter", true);
  assert.deepEqual(await tabs(), ["Operations"]);
  await snap("palette-tab", "Schedule delivery");
  await click("Create new dashboard");
  await snap("new", "Operations");
  await run(() => {
    const field = document.querySelector('input[aria-label="New dashboard name"]');
    if (document.activeElement !== field) throw new Error("New dashboard did not get focus");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
      field,
      "Platform",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await delay(100);
  await run(() =>
    document
      .querySelector('input[aria-label="New dashboard name"]')
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await delay(350);
  assert.deepEqual(await run(() => window.__dashboards?.map((d) => d.name)), [
    "Home",
    "Operations",
    "Platform",
  ]);
  await snap("created", "Platform");
  await run(() => {
    const buttons = Array.from(document.querySelectorAll('button[aria-label="Delete dashboard"]'));
    if (buttons.length !== 2) throw new Error("Expected two removable dashboards");
    buttons[1].click();
  });
  await delay(300);
  await snap("removed", "Operations");
  await click("New tab");
  for (
    let i = 0;
    i < 40 && !(await run(() => document.body.innerText.includes("Across every app")));
    i++
  )
    await delay(150);
  await snap("tabs", "Across every app");
  await click("⊞\nOperations");
  await snap("sidebar-tab", "Schedule delivery");
  assert.deepEqual(await tabs(), ["Operations", "Home"]);
  await click("Home");
  assert.equal(await run(() => location.hash), "#/home");
  assert.deepEqual(await tabs(), ["Operations", "Home"]);
  await require("./replays/tab_drag.cjs")(page, { run, click, snap });
  await click("Default");
  await snap("default", "Set as my default");
  await click("Set as my default");
  await click("★ Default");
  await snap("personal", "Clear my default");
  await click("Clear my default");
  await click("Star Operations");
  await snap("starred", "★");
  await click("Unstar Operations");
  await click("Share");
  await snap("share", "Everyone in the organization");
  await select("Add a member or a role", "role");
  await select("Who", "role-admin");
  await select("Access level", "editor");
  await click("Add");
  await snap("share-role", "Admin");
  await click("Save");
  assert.deepEqual(await run(() => window.__sharing?.grants), [
    { principalKind: "member", principalId: "other", level: "viewer" },
    { principalKind: "role", principalId: "role-admin", level: "editor" },
  ]);
  await click("Schedule delivery");
  await snap("delivery", "New schedule");
  await click("New schedule");
  await snap("new-schedule", "New delivery schedule");
  const setField = async (selector, value) => {
    await run(
      (selector, value) => {
        const field = document.querySelector(selector);
        if (!field) throw Error("Missing schedule field " + selector);
        if (field.type === "checkbox") {
          if (field.checked !== value) field.click();
          return;
        }
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(
          field,
          value,
        );
        field.dispatchEvent(
          new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
        );
      },
      selector,
      value,
    );
    await delay(85);
  };
  const check = async (label) => {
    await run((label) => {
      const control = Array.from(document.querySelectorAll("label"))
        .find((node) => node.innerText.trim() === label)
        ?.querySelector("input[type=checkbox]");
      if (!control) throw new Error("Missing destination " + label);
      control.click();
    }, label);
    await delay(100);
  };
  await setField('select:has(option[value="monthly"])', "monthly");
  await select("Day of month", "31");
  await setField('select:has(option[value="23"]):not(:has(option[value="31"]))', "17");
  await setField('input[aria-label="Time zone"]', "Europe/London");
  await check("#operations");
  await check("Platform team");
  await setField('textarea[placeholder*="finance@"]', "finance@example.com; cfo@example.com");
  await check("Enabled");
  await snap("month-end", "New delivery schedule");
  await click("Create");
  await snap("scheduled", "Monthly · day 31 17:00 Europe/London");
  await click("Edit");
  await snap("edit-schedule", "Edit delivery schedule");
  await setField('select:has(option[value="monthly"])', "daily");
  await check("Enabled");
  await click("Save");
  await snap("daily", "Daily · 17:00 Europe/London");
  await click("Send now");
  await snap("sent", "Sent to 4 of 4 destination(s).");
  // The system confirmation is not part of Chromium's captured page.
  const prompt = "Delete this delivery schedule?";
  await run(() => {
    window.__previousConfirm = window.confirm;
    window.__deliveryPrompts = [];
    window.confirm = (message) => {
      window.__deliveryPrompts.push(message);
      return message === "Delete this delivery schedule?" && window.__deliveryPrompts.length === 2;
    };
  });
  try {
    const outcomes = [];
    for (const confirmed of [false, true]) {
      await click("Delete");
      assert.deepEqual(
        await run(() => window.__deliveryPrompts),
        confirmed ? [prompt, prompt] : [prompt],
      );
      const removed = await run(() => document.body.innerText.includes("No scheduled delivery"));
      assert.equal(removed, confirmed);
      outcomes.push({ confirmed, removed });
      if (!confirmed) await snap("schedule-retained", "Daily · 17:00 Europe/London");
    }
    const record = { route: await run(() => location.hash), kind: "confirm", prompt, outcomes };
    fs.writeFileSync(
      path.join(out, "dashboard-remove-schedule.electron-popup.json"),
      JSON.stringify(record, null, 2),
    );
  } finally {
    await run(() => {
      window.confirm = window.__previousConfirm;
      delete window.__previousConfirm;
      delete window.__deliveryPrompts;
    });
  }
  await snap("unscheduled", "No scheduled delivery");
  await click("Close");
  await click("Download PDF");
  assert.equal(await run(() => window.__pdf), true);
  const editTitle = () =>
    run(() =>
      document
        .querySelector('[title="Double-click to rename"]')
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })),
    );
  await editTitle();
  await delay(200);
  await snap("rename", "Schedule delivery");
  assert.equal(
    await run(() => document.querySelector('input[aria-label="Dashboard name"]')?.value),
    "Operations",
  );
  await setField('input[aria-label="Dashboard name"]', "Discarded changes");
  await press("Escape");
  assert.deepEqual(await tabs(), ["Operations"]);
  assert.deepEqual(await run(() => window.__dashboards.map((d) => d.name)), ["Home", "Operations"]);
  await editTitle();
  await delay(200);
  await setField('input[aria-label="Dashboard name"]', "  Platform operations  ");
  await press("Enter");
  assert.deepEqual(await tabs(), ["Platform operations"]);
  assert.deepEqual(await run(() => window.__dashboards.map((d) => d.name)), [
    "Home",
    "Platform operations",
  ]);
  await snap("renamed", "Platform operations");
  await click("Delete dashboard");
  assert.deepEqual(await run(() => window.__dashboards.map((d) => d.name)), ["Home"]);
  for (
    let i = 0;
    i < 40 && !(await run(() => document.body.innerText.includes("Across every app")));
    i++
  ) {
    await delay(125);
  }
  await snap("after-delete", "Across every app");
  assert.deepEqual(await tabs(), ["Home"]);
};
