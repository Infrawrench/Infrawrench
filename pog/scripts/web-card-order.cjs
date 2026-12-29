const assert = require("node:assert/strict");

module.exports = async function checkCardOrder(evaluate, wait, widgets, orders) {
  const start = widgets.map(({ id }) => ({ kind: "widget", id }));
  const first = "dashboard-card-wg-" + start[0].id;
  const second = "dashboard-card-wg-" + start[1].id;
  const handle = `document.getElementById(${JSON.stringify(first)})`;
  const key = async (value) =>
    evaluate(`(() => {
    const el = ${handle};
    if (!el || el !== document.activeElement) throw Error("Card lost focus before " + ${JSON.stringify(value)});
    return el.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:${JSON.stringify(value)}}));
  })()`);
  const status = (text) => `${handle}.innerText.includes(${JSON.stringify(text)})`;
  const moved = (id) =>
    `document.querySelector('[id^="dashboard-card-wg-"]')?.id === ${JSON.stringify(id)}`;
  await wait(moved(first), "Missing dashboard card");
  assert.equal(await evaluate(handle + ".hasAttribute('title')"), false);
  assert.match(await evaluate(handle + ".getAttribute('aria-description')"), /Space or Enter/);
  // Native controls nested in a draggable card keep their normal keyboard
  // behavior. A bubbling activation must not pick up the outer wrapper.
  const select = `${handle}.querySelector("select")`;
  await evaluate(select + ".focus()");
  assert.equal(
    await evaluate(
      `${select}.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter",bubbles:true,cancelable:true}))`,
    ),
    true,
  );
  assert.equal(await evaluate(status("Moving Cloud providers")), false);
  await evaluate(handle + ".focus()");
  assert.equal(await key(" "), false);
  await wait(status("Moving Cloud providers"), "Keyboard pickup");
  assert.equal(await evaluate(handle + '.getAttribute("aria-pressed")'), "true");
  await key("ArrowRight");
  await wait(status("position 4 of"), "Closest card to the right");
  await key("Escape");
  await wait("!" + status("Moving Cloud providers"), "Cancel reorder");
  assert.equal(orders.length, 0);
  await key("Enter");
  await key("ArrowDown");
  await wait(status("position 3 of"), "Move down to the next row");
  await key(" ");
  await wait(moved(second), "First card should move to the next row");
  const swapped = [start[1], start[2], start[0], ...start.slice(3)];
  await wait(`document.activeElement === ${handle}`, "Keep keyboard focus on the moved card");
  await key(" ");
  await key("ArrowUp");
  await key("Enter");
  await wait(moved(first), "Move back to the first slot");
  for (let i = 0; i < 100 && orders.length < 2; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(orders, [{ cards: swapped }, { cards: start }]);
  console.log("Browser dashboard keyboard movement, cancellation and saved positions passed");
};
