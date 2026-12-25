const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

// Run identical interactions against the real desktop renderer and Ship web.
// Query by accessible name so the test also covers the SVG and HTML controls.
module.exports = async function replay(evaluate, capture = async () => {}) {
  const run = (fn, ...args) => evaluate(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const state = () =>
    run(() => ({
      title: document.body.innerText,
      nodes: Array.from(
        document.querySelectorAll("[role=group] [role=button], [role=group] button"),
      )
        .map((el) => el.ariaLabel)
        .filter((x) => x?.includes("(")),
      route: location.hash || location.pathname + location.search,
    }));
  async function expect(name, condition) {
    for (let i = 0; i < 60; i++) {
      const data = await state();
      if (condition(data)) {
        await delay(160);
        await capture("org-tool-graph-" + name);
        return;
      }
      await delay(40);
    }
    const data = await state();
    assert.fail(name + " " + JSON.stringify({ ...data, title: data.title.slice(-380) }));
  }
  async function press(name, key) {
    await run(
      (name, key) => {
        const item = Array.from(document.querySelectorAll("[role=button],button,label"))
          .filter((el) => el.getClientRects().length)
          .find(
            (el) =>
              el.ariaLabel === name ||
              el.innerText?.trim() === name ||
              (el.tagName === "LABEL" && el.innerText.includes(name)),
          );
        if (!item) throw Error("Missing graph control " + name);
        item.focus({ preventScroll: true });
        if (key)
          item.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
          );
        else if (item.tagName === "LABEL") item.querySelector("input").click();
        else item.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      },
      name,
      key,
    );
  }
  const root = "payments (VPC)",
    group = "worker (Instance), 2 identical resources";
  await expect("ready", (s) => s.nodes.length === 4 && s.nodes.includes(group));
  await press(root);
  await expect("selected", (s) => s.title.includes("2 dependent resources highlighted"));
  await press(root, "Escape");
  await expect("escape", (s) => s.title.includes("From cloud data"));
  await press("From cloud data");
  await expect("explicit", (s) => s.nodes.length === 2 && s.nodes.includes(root));
  await press("From cloud data");
  await expect("restored", (s) => s.nodes.length === 4);
  await press("Group identical");
  await expect("ungrouped", (s) => s.nodes.length === 5);
  await press("Group identical");
  await expect("grouped", (s) => s.nodes.includes(group));
  await press(group);
  await expect("stack", (s) => s.title.includes("Show all 2"));
  await press("Show all 2");
  await expect("expanded", (s) => s.nodes.length === 5 && s.title.includes("Nothing depends"));
  await press("Clear");
  await expect("cleared", (s) => s.title.includes("Regroup"));
  await press("Regroup");
  await expect("regrouped", (s) => s.nodes.includes(group));
  await press(root);
  await expect("picked", (s) => s.title.includes("Open resource"));
  await press(root);
  await expect("open", (s) => s.route.endsWith("/resource/example/network?plugin=aws&type=vpc"));
};
