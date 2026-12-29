const assert = require("node:assert/strict");

// Browser replays that depend on layout must go through Chromium's hit test.
// Calling element.click() would also activate a button behind another layer.
module.exports = function browserInput(evaluate, debug) {
  async function atSize(width, height, run) {
    await debug.sendCommand("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    try {
      await run();
    } finally {
      await debug.sendCommand("Emulation.clearDeviceMetricsOverride");
    }
  }

  async function pointerTarget(target, label) {
    // Wait for the compositor to commit changes such as hiding a terminal frame.
    await evaluate(
      "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
    );
    const { x, y, hit } = await evaluate(`(() => {
      const element = ${target};
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
    })()`);
    assert.ok(hit, label + " must receive pointer input");
    return { x, y };
  }

  async function pointerClick(target, label) {
    const { x, y } = await pointerTarget(target, label);
    await debug.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    for (const type of ["mousePressed", "mouseReleased"])
      await debug.sendCommand("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        clickCount: 1,
      });
  }
  return { atSize, pointerTarget, pointerClick };
};
