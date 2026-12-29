const assert = require("node:assert/strict");

module.exports = async function tabs({ evaluate, run, button, wait }) {
  const titles = () =>
    evaluate(
      'Array.from(document.querySelectorAll("[role=tablist] [role=tab]"), e => e.innerText.trim())',
    );
  const active = '[role="tablist"] [role="tab"][aria-selected="true"]';
  const activate = async (key, title) => {
    await run(
      (key, selector) => {
        const el = document.querySelector(selector);
        el.focus();
        el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      },
      key,
      active,
    );
    await wait(
      "document.activeElement === document.querySelector(" +
        JSON.stringify(active) +
        ") && document.activeElement.innerText.trim() === " +
        JSON.stringify(title),
      "Tab key " + key,
    );
  };
  const drag = (source, destination, internal = true) =>
    run(
      (source, destination, internal) => {
        const bar = document.querySelector('[role="tablist"]');
        const tabs = bar.querySelectorAll('[draggable="true"]');
        const from = typeof source === "number" ? tabs[source] : document.querySelector(source);
        const to = destination === "bar" ? bar : tabs[destination];
        const dataTransfer = new DataTransfer();
        const fire = (el, type) =>
          el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
        if (internal) {
          fire(from, "dragstart");
          if (dataTransfer.getData("text/plain")) throw Error("Drag exposed an internal ID");
          if (from.style.opacity !== "0.4") throw Error("Missing drag feedback");
        } else {
          dataTransfer.setData(
            "text/plain",
            from.querySelector('[role="tab"]').id.slice("switch-".length),
          );
        }
        fire(to, "dragover");
        if (internal && !to.style.outline) throw Error("Missing drop indicator");
        fire(to, "drop");
        fire(from, "dragend");
        if (from.style.opacity || to.style.outline) throw Error("Drag feedback leaked after drop");
      },
      source,
      destination,
      internal,
    );

  const dashboard = 'button[aria-label="Operations"][draggable="true"]';
  await button("New tab");
  assert.deepEqual(await titles(), ["Operations", "Home"]);
  await run((selector) => document.querySelector(selector).click(), dashboard);
  await wait('location.pathname === "/org/green/dashboard/ops"', "Sidebar reactivates Operations");
  assert.deepEqual(await titles(), ["Operations", "Home"]);
  await run(() =>
    [...document.querySelectorAll("button")]
      .find(
        (el) => el.innerText.trim() === "Home" && !el.closest('[role="tablist"]') && !el.draggable,
      )
      .click(),
  );
  await wait('location.pathname === "/org/green/home"', "Sidebar reactivates Home");
  assert.deepEqual(await titles(), ["Operations", "Home"]);
  await activate("ArrowRight", "Operations");
  await activate("ArrowLeft", "Home");
  await activate("Home", "Operations");
  await activate("End", "Home");
  await drag(1, 0, false);
  assert.deepEqual(await titles(), ["Operations", "Home"]);
  await drag(1, 0);
  assert.deepEqual(await titles(), ["Home", "Operations"]);
  await drag(0, 1);
  assert.deepEqual(await titles(), ["Operations", "Home"]);

  const move = (...keys) =>
    run((keys) => {
      const el = document.querySelector('[role="tablist"] [role="button"][aria-label="Home"]');
      el.focus();
      for (const key of keys) {
        if (key === "blur") {
          el.blur();
          continue;
        }
        el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      }
      return el.getAttribute("aria-pressed");
    }, keys);
  assert.equal(await move(" ", "ArrowLeft", "Escape"), "false");
  assert.equal(await move("Enter", "Home", "blur"), "false");
  assert.deepEqual(await titles(), ["Operations", "Home"]);
  await move(" ", "ArrowLeft", "Enter");
  assert.deepEqual(await titles(), ["Home", "Operations"]);
  await wait('document.activeElement?.id.startsWith("move-")', "Keyboard drag restores focus");
  await drag(dashboard, 0);
  assert.deepEqual(await titles(), ["Home", "Operations"]);
  await wait('location.pathname === "/org/green/dashboard/ops"', "Existing dashboard selected");
  await button("Close tab Operations");
  assert.deepEqual(await titles(), ["Home"]);
  await drag(dashboard, "bar");
  assert.deepEqual(await titles(), ["Home", "Operations"]);
  await wait(
    'location.pathname === "/org/green/dashboard/ops"',
    "Dashboard dropped on empty strip",
  );
  const length = await evaluate("history.length");
  await button("Close tab Home");
  assert.equal(await evaluate("history.length"), length);
  assert.deepEqual(await titles(), ["Operations"]);
  console.log(
    "Workspace tab navigation, pointer and keyboard moves, cancellation, pinning and reuse passed",
  );
};
