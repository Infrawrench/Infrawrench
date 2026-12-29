const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

// Use the same accessible labels and DOM events in Electron and Pog web.
// Always scope a modal action to the frontmost visible dialog.
module.exports = function uiReplay(evaluate, prefix, capture = async () => {}) {
  const run = async (fn, ...args) => {
    const result = await evaluate(
      `(()=>{try{return {value:(${fn.toString()})(...${JSON.stringify(args)})}}catch(error){return {error:error.message}}})()`,
    );
    if (result.error) throw Error(result.error);
    return result.value;
  };
  const text = () => evaluate("document.body.innerText");
  async function wait(label, test) {
    let value;
    for (let i = 0; i < 70; i++) {
      value = await text();
      if (await test(value)) return;
      await delay(60);
    }
    assert.fail(label + " " + value.slice(-760));
  }
  async function check(step, expected, missing = "") {
    await wait(step, (value) => value.includes(expected) && (!missing || !value.includes(missing)));
    await delay(140);
    await capture(prefix + "-" + step);
  }
  function tryAction(mode, name, value, partial) {
    return run(
      (mode, name, value, partial) => {
        const visible = (el) => el.getClientRects().length > 0;
        const root =
          [...document.querySelectorAll("[role=dialog],[role=alertdialog],dialog")]
            .filter(visible)
            .at(-1) ?? document;
        const buttons = mode === "press";
        const controls = Array.from(
          root.querySelectorAll(
            buttons ? "button,[role=button],[role=tab],a" : "input,textarea,select",
          ),
        ).filter(visible);
        const labels = (el) =>
          [
            el.getAttribute("aria-label"),
            el.id,
            el.getAttribute("placeholder"),
            ...Array.from(el.labels ?? []).flatMap((l) => [
              l.innerText?.trim(),
              l.firstChild?.textContent?.trim(),
              l.innerText?.split("\n")[0]?.trim(),
            ]),
            buttons ? el.innerText?.trim() : undefined,
          ].filter(Boolean);
        const el =
          controls.find((el) => labels(el).includes(name)) ??
          (partial && controls.find((el) => labels(el).some((x) => x.startsWith(name))));
        // A lazy dialog can still be loading after its opener was clicked.
        // Only retry before dispatch, while Pog shows its loading placeholder.
        if (
          !el &&
          [...root.querySelectorAll('span[role="status"]')].some(
            (status) => visible(status) && status.textContent === "Loading…",
          )
        )
          return false;
        if (!el || el.disabled)
          throw Error(
            "Unavailable " +
              name +
              " near " +
              controls
                .slice(-16)
                .map((e) => labels(e).slice(-1))
                .join(", "),
          );
        if (buttons || el.type === "checkbox" || el.type === "radio") el.click();
        else {
          const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
          set.call(el, value);
          if (el.value !== value) throw Error("Missing option in " + name);
          el.dispatchEvent(
            new Event(el.tagName === "SELECT" || el.type === "color" ? "change" : "input", {
              bubbles: true,
            }),
          );
        }
        return true;
      },
      mode,
      name,
      value,
      partial,
    );
  }
  async function action(mode, name, value, partial = false) {
    const attempt = () => tryAction(mode, name, value, partial);
    if (!(await attempt())) await wait("Loading " + name, attempt);
    await delay(100);
  }
  // Scrolling every overflow container also moves the workspace navigation.
  // Select the report or dashboard by content and leave sibling panes alone.
  function scrollPanelEnd(label) {
    return run((label) => {
      const panel = [...document.querySelectorAll("main,div")].find(
        (el) =>
          el.clientHeight > 0 &&
          el.scrollHeight > el.clientHeight &&
          ["auto", "scroll"].includes(getComputedStyle(el).overflowY) &&
          el.innerText.includes(label),
      );
      if (!panel) throw Error("Cannot find a scrollable panel containing " + label);
      panel.scrollTop = panel.scrollHeight;
    }, label);
  }
  return {
    run,
    wait,
    check,
    text,
    delay,
    scrollPanelEnd,
    press: (name, partial) => action("press", name, "", partial),
    field: (name, value) => action("field", name, value),
  };
};
