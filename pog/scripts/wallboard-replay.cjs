module.exports = async (evaluate, capture) => {
  const { check, press, delay } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-wallboard",
    capture,
  );
  async function advance(seconds) {
    await evaluate(
      "Date.now=()=>" + (Date.parse("2026-12-15T10:00:01Z") + seconds * 1000) + ";void 0",
    );
    await delay(1120);
  }
  try {
    await check("tiles", "Probes down");
    await advance(20);
    await check("incident", "Checkout unavailable");
    await press("Hold this panel");
    await check("hold", "Resume rotation", "Checkout unavailable");
    await advance(40);
    await press("Resume rotation");
    await check("failure", "Ingress");
    await advance(180);
    await check("stale", "not updating");
  } finally {
    await evaluate(
      "if(window.wallRealClock){Date.now=window.wallRealClock; delete window.wallRealClock}",
    );
  }
};
