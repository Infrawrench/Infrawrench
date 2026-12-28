const { setTimeout: delay } = require("node:timers/promises");

module.exports = async (page, capture) => {
  async function press(title) {
    await page.executeJavaScript(`(() => {
      const element = [...document.querySelectorAll("button")].find(b => b.innerText.trim() === ${JSON.stringify(title)} && b.getClientRects().length);
      if (!element || element.disabled) throw Error("Unavailable control " + ${JSON.stringify(title)} + " in " + document.body.innerText.slice(-330));
      element.click();
    })()`);
    await delay(400);
  }
  async function snap(suffix) {
    const key = "local-costs-" + suffix;
    const info = await capture(page, key);
    if (info.text.includes("Something went wrong!")) throw Error("Electron failed at " + key);
  }
  await press("Retry");
  await snap("retry");
  for (const [key, title] of [
    ["alerts", "Alerts"],
    ["savings", "Savings"],
    ["commitments", "Commitments & credits"],
    ["network", "Network"],
    ["carbon", "Carbon"],
    ["allocation", "Allocation"],
  ]) {
    await press(title);
    await snap(key);
  }
  await press("Overview");
  await press("New budget");
  await snap("budget");
  await press("Cancel");
};
