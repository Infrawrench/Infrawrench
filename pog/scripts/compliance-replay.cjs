module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-compliance",
    capture,
  );
  const filter = (label) =>
    run((label) => {
      const el = [...document.querySelectorAll("button[aria-pressed]")].find((e) =>
        e.innerText.trim().endsWith(label),
      );
      if (!el) throw Error("Missing control filter " + label);
      el.click();
    }, label);
  const scroll = (text, bottom) =>
    run(
      (text, bottom) => {
        let el = [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === text);
        while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
        if (!el) throw Error("Missing scroll panel for " + text);
        el.scrollTop = bottom ? el.scrollHeight : 0;
      },
      text,
      bottom,
    );
  await check("list", "Review access changes");
  await filter("Gaps");
  await check("gaps", "Evaluate controls", "Review access changes");
  await filter("Evidence");
  await check("evidence", "Review access changes", "Evaluate controls");
  await filter("Not applicable");
  await check("excluded", "Registration and removal", "Review access changes");
  await filter("Unowned");
  await check("unowned", "Evaluate controls", "Review access changes");
  await filter("Unowned");
  await press("CC4.1");
  await check("detail", "Unresolved findings.");
  await press("CC6.1");
  await check("assigned", "Last changed");
  await scroll("Save", true);
  await check("bottom", "Pack schedules");
  await press("New schedule");
  await check("schedule", "Email recipients");
  await field("Cadence", "monthly");
  await field("Day of month", "31");
  await field("Email recipients", "example@example.org");
  await check("monthly", "Enabled");
  await press("Cancel");
  await press("Edit");
  await check("edit-schedule", "Edit evidence pack schedule");
  await press("Cancel");
  await scroll("Download evidence pack", false);
  await press("CC6.1");
  await field("Period", "previous-quarter");
  await check("quarter", "(UTC)");
  await field("Period", "custom");
  await check("custom", "From");
  await field("From", "9999-12-31");
  await check("invalid", "Pick a start date");
};
