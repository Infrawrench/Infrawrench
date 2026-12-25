const assert = require("node:assert/strict");

module.exports = async function checkEditor(evaluate, wait) {
  const source = 'document.getElementById("wf-source-synced")';
  await wait(`!!${source}`, "Selected workflow missing");
  const run = (fn, ...args) => evaluate(`(${fn.toString()})(${source},...${JSON.stringify(args)})`);
  const edit = (code) =>
    run((el, value) => {
      el.focus();
      el.value = value;
      el.setSelectionRange(value.length, value.length);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, code);
  const key = (k, ctrl = false) =>
    run(
      (el, key, ctrlKey) => {
        el.dispatchEvent(
          new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }),
        );
      },
      k,
      ctrl,
    );
  const open = '!!document.querySelector(".ship-suggestions:not([hidden]) [role=option]")';
  const selected = () =>
    evaluate('document.querySelector(".ship-suggestions [aria-selected=true]")?.textContent');
  await run((el) => {
    window.firstEditor = el;
  });
  await edit("// 🌍\ninfra.");
  await wait(open, "No suggestions for workflow");
  assert.ok(
    await run((el) => el === window.firstEditor),
    "Fetching type definitions replaced the editor",
  );
  const first = await selected();
  await key("ArrowDown");
  assert.notEqual(await selected(), first);
  const second = await selected();
  await key("Enter");
  assert.equal(await evaluate(source + ".value"), "// 🌍\ninfra." + second);
  assert.equal(await evaluate("document.execCommand('undo')"), true);
  assert.equal(await evaluate(source + ".value"), "// 🌍\ninfra.");
  await key(" ", true);
  await wait(open, "No Control-Space suggestions");
  await key("Escape");
  assert.equal(await evaluate(open), false);
  assert.equal(await evaluate(source + ".value"), "// 🌍\ninfra.");
  await edit("infra.metrics.co");
  await key(" ", true);
  await wait(open, "Missing metric completions");
  assert.equal(await selected(), "count");
  await key("Tab");
  assert.equal(await evaluate(source + ".value"), "infra.metrics.count");
  await edit("infra.wrong()");
  await wait('!!document.querySelector(".ship-issue")', "Missing error underline");
  assert.equal(await evaluate('document.querySelector(".ship-issue").textContent'), "wrong");
  assert.equal(await evaluate(source + '.getAttribute("aria-invalid")'), "true");
  await edit('infra.log("<img src=x>")');
  await new Promise((r) => setTimeout(r, 780));
  assert.equal(await evaluate('document.querySelectorAll(".ship-code img,.ship-issue").length'), 0);
  assert.equal(await evaluate(source + ".selectionStart"), 24);
  console.log("Browser workflow completions, Undo, Escape, Tab and inline errors passed");
};
