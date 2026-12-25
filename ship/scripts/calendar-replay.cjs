module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-calendar",
    capture,
  );
  await check("month", "TLS renewal");
  await press("+1 more");
  await check("day", "Review term");
  await press("Agenda");
  await check("agenda", "Allow emergency fixes");
  await press("Subscriptions");
  await check("feeds", "Platform duty");
  await field("Platform team calendar", "Operations");
  await press("Deadlines");
  await press("Scheduled runs");
  await run(() => {
    const details = document.querySelector("summary");
    if (details) details.click();
    else
      Array.from(document.querySelectorAll("button"))
        .find((e) => e.innerText.includes("1 revoked"))
        ?.click();
  });
  await check("revoked", "Old feed");
  await press("Month");
  await press("Next month");
  await check("next", "2027");
  await press("Today");
  await check("today", "TLS renewal");
};
