module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-moment",
    capture,
  );
  const burst = () =>
    run(() =>
      [...document.querySelectorAll("button")]
        .find((b) => b.innerText.includes("events on"))
        .click(),
    );
  await check("list", "Expand");
  await burst();
  await check("burst", "Network policy changed");
  await burst();
  await press("±15m");
  await check("narrow", "Expand");
  await press("Around now");
  await check("now", "Expand");
};
