const assert = require("node:assert/strict");

module.exports = function cardActions(evaluate, wait) {
  const has = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
  const field = (id) => `document.getElementById(${JSON.stringify(id)})`;
  const button = (label, scope = "document") =>
    `[...${scope}.querySelectorAll('button')].find(el=>[el.innerText.trim(),el.title,el.getAttribute("aria-label")].includes(${JSON.stringify(label)}))`;
  const click = async (label, scope) => {
    const target = button(label, scope);
    await wait(`${target}?.disabled===false`, "Missing " + label);
    await evaluate(target + ".click()");
  };
  const fill = async (id, value) => {
    await wait(`${field(id)}?.disabled===false`, "Missing " + id);
    await evaluate(`{
      const el=${field(id)};
      el.focus();
      el.value=${JSON.stringify(value)};
      el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));
    }`);
  };
  const ready = async (id, value) => {
    const target = field(id);
    await wait(
      `${target}?.value===${JSON.stringify(value)}&&!${target}.disabled`,
      id + " did not load",
    );
  };
  const add = async (label) => {
    const find = `[...document.querySelectorAll("button")].find(b=>b.innerText.replace(/\\s/g,"")==="+Add")`;
    await wait("!!" + find, "Add card");
    await evaluate(find + ".click()");
    await click(label);
  };
  const saved = async (id) => wait("!" + field(id), "Editor didn't close after save");
  const close = async () => {
    await click("Home");
    await wait("!document.querySelector('[role=dialog]')", "Open modal after navigating home");
  };
  const noSave = async () => {
    assert.equal(
      await evaluate(button("Save") + ".disabled"),
      true,
      "Invalid or pending form was submittable",
    );
  };
  return { has, field, button, click, fill, ready, add, saved, close, noSave };
};
