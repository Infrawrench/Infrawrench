const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");

// Exercise the production pointer sensor, including its movement threshold.
// The draggable wrapper and inner tab button have different hit targets.
module.exports = async function tabDrag(page, { run, click, snap }) {
  const order = () =>
    run(() =>
      Array.from(document.querySelectorAll('[role="tablist"] [role="tab"]'), (el) =>
        el.innerText.trim(),
      ),
    );
  const drag = async (source, destination) => {
    const { from, to } = await run(
      (source, destination) => {
        const tabs = Array.from(document.querySelectorAll('[role="tablist"] [role="tab"]'));
        const center = (el) => {
          if (!el) throw Error("Missing tab drag target");
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        };
        const row = () =>
          Array.from(document.querySelectorAll("button")).find((el) => {
            const r = el.getBoundingClientRect();
            return (
              r.left < 240 && r.top > 140 && r.height && el.innerText.trim().endsWith("Operations")
            );
          });
        return {
          from: center(source === "sidebar" ? row() : tabs[source]),
          to:
            destination === "bar"
              ? center(document.querySelector('[role="tablist"]'))
              : center(tabs[destination]),
        };
      },
      source,
      destination,
    );
    page.sendInputEvent({ type: "mouseMove", ...from });
    page.sendInputEvent({ type: "mouseDown", button: "left", ...from, clickCount: 1 });
    try {
      for (const f of [0.15, 0.5, 0.9, 1]) {
        page.sendInputEvent({
          type: "mouseMove",
          button: "left",
          modifiers: ["leftButtonDown"],
          x: Math.round(from.x + (to.x - from.x) * f),
          y: Math.round(from.y + (to.y - from.y) * f),
        });
        await delay(65);
      }
    } finally {
      page.sendInputEvent({ type: "mouseUp", button: "left", ...to, clickCount: 1 });
      page.sendInputEvent({ type: "mouseMove", x: 1, y: 1 });
    }
    await delay(360);
  };
  assert.deepEqual(await order(), ["Operations", "Home"]);
  await drag(1, 0);
  assert.deepEqual(await order(), ["Home", "Operations"]);
  await snap("tabs-reordered", "Across every app");
  await drag("sidebar", "bar");
  assert.deepEqual(await order(), ["Home", "Operations"]);
  await click("Close tab Operations");
  assert.deepEqual(await order(), ["Home"]);
  await drag("sidebar", "bar");
  assert.deepEqual(await order(), ["Home", "Operations"]);
  await snap("tabs-pinned", "Operations");
  await click("Close tab Home");
  assert.deepEqual(await order(), ["Operations"]);
};
