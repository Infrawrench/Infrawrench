const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const examples = require("./tools.json");

// Both renderers drive the same controls. Only the web transport runs the
// extra freeze case so the paired captures have identical inputs.
module.exports = async function replay(evaluate, capture = async () => {}, freeze = false) {
  const run = (fn, ...args) => evaluate(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const field = async (name, value) => {
    await run(
      (name, value) => {
        const el = Array.from(document.querySelectorAll("input,select,textarea")).find(
          (el) =>
            el.getClientRects().length &&
            (el.getAttribute("aria-label") === name || el.id === name),
        );
        if (!el || el.disabled) throw Error("Missing field " + name);
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
        setter.call(el, value);
        if (el.value !== value)
          throw Error(
            "Missing option " + name + " " + Array.from(el.options || [], (o) => o.label),
          );
        el.dispatchEvent(
          new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
        );
      },
      name,
      value,
    );
    await delay(80);
  };
  const press = async (name) => {
    await run((name) => {
      const el = Array.from(document.querySelectorAll("button")).find(
        (el) => el.getClientRects().length && el.innerText.trim() === name,
      );
      if (!el || el.disabled) throw Error("Missing button " + name);
      el.click();
    }, name);
    await delay(85);
  };
  async function check(name, needed, absent = "") {
    let text;
    for (let i = 0; i < 60; i++) {
      text = await evaluate("document.body.innerText");
      if (text.includes(needed) && (!absent || !text.includes(absent))) {
        await delay(100);
        await capture("org-tool-ssh-fanout-" + name);
        return;
      }
      await delay(50);
    }
    assert.fail(name + " " + text.slice(-620));
  }
  const toggle = () => press("Toggle all shown");
  const snippet = examples["/ssh-fanout/snippets"].snippets[0];
  const key = examples["/ssh-keys"][0];
  await check("ready", "0 of 5 selected");
  await field("Search hosts", "REPORTING.example");
  await check("search", "reporting.example", "payments.example");
  await toggle();
  await field("Search hosts", "");
  await field("Filter by tag", "production");
  await check("tag", "1 of 5 selected", "search.example");
  await toggle();
  await field("Filter by tag", "");
  await field("Filter by plugin", "ssh");
  await check("plugin", "2 of 5 selected", "payments.example");
  await field("Filter by plugin", "");
  await field("Filter by resource type", "instance");
  await check("type", "Archive", "Lab\nssh");
  await field("Filter by resource type", "");
  await toggle();
  await check("all", "4 of 5 selected");
  await field("Insert saved snippet", snippet.id);
  await check("snippet", "4 of 5 selected");
  assert.equal(await evaluate('document.getElementById("fanout-command").value'), snippet.command);
  assert.equal(
    await evaluate(
      '[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Run command…").disabled',
    ),
    true,
  );
  await field("fanout-key", key.id);
  await field("Username override", "deploy");
  await press("Run command…");
  await check("preview", "Run on 4 hosts?");
  await press("Cancel");
  await check("cancel", "Run command…", "Run on 4 hosts?");
  await press("Run command…");
  await press("Run on 4 hosts");
  if (freeze) {
    await check("freeze", "Override freeze and run");
    await field("fanout-command", "uname -a");
    await check("edit", "Run command…", "Override freeze and run");
    await field("fanout-command", snippet.command);
    await press("Run command…");
    await press("Run on 4 hosts");
    await check("frozen", "Override freeze and run");
    await press("Override freeze and run");
  }
  await check("results", "4 hosts · 3 succeeded · 1 failed or differing exit · 3 distinct outputs");
  await check("outlier", "Host key not trusted.");
  await press("Show output");
  await check("raw", "Hide output");
  await press("Hide output");
  await press("New run");
  await check("return", "4 of 5 selected", "distinct outputs");
  return { field, press, check };
};
