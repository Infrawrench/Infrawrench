const { setTimeout: delay } = require("node:timers/promises");
const apps = require("./app-shortcuts.json");

// Use the actual hit target on each icon. An overlapping full-width disclosure
// button should never intercept a settings click.
module.exports = async function shortcuts(page, capture) {
  for (const [name, section] of apps) {
    const action = (kind) =>
      page.executeJavaScript(`(() => {
      const name = ${JSON.stringify(name)};
      const row = Array.from(document.querySelectorAll("button[aria-expanded]"))
        .find(b => b.innerText.trim() === name && b.getBoundingClientRect().x < 235);
      if (!row) throw Error("Missing disclosure for " + name);
      const gear = Array.from(document.querySelectorAll("button[aria-label]"))
        .find(b => b.ariaLabel === name + " settings");
      if (!!gear !== ${Boolean(section)}) throw Error("Unexpected gear state for " + name);
      const kind = ${JSON.stringify(kind)};
      if (kind === "expanded") return row.ariaExpanded === "true";
      const button = kind === "gear" ? gear : row;
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + (button === row ? 15 : rect.width / 2),
        rect.y + rect.height / 2);
      if (!button.contains(hit)) throw Error(name + " " + kind + " obscured");
      hit.dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true}));
    })()`);
    const slug = name.toLowerCase().replaceAll(" ", "-");
    const before = await page.executeJavaScript("location.hash");
    for (const expanded of [true, false]) {
      await action("disclosure");
      await delay(320);
      if (
        (await action("expanded")) !== expanded ||
        (await page.executeJavaScript("location.hash")) !== before
      )
        throw Error("Disclosure did not toggle in place for " + name);
      if (expanded) await capture(page, "app-open-" + slug);
    }
    if (!section) continue;
    await action("gear");
    await delay(670);
    const route = await page.executeJavaScript("location.hash");
    if (route !== "#/settings?section=" + section || (await action("expanded")))
      throw Error("Wrong destination or disclosure state from " + name + " gear " + route);
    await capture(page, "app-gear-" + section);
  }
};
