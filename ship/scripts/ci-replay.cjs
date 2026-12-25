module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-ci",
    capture,
  );
  const scroll = (position) =>
    run((position) => {
      const el = [...document.querySelectorAll("div,main")].find(
        (el) =>
          el.scrollHeight > el.clientHeight &&
          el.clientWidth > 700 &&
          ["auto", "scroll"].includes(getComputedStyle(el).overflowY),
      );
      if (!el) throw Error("CI viewport");
      el.scrollTop = position;
    }, position);
  await check("values", "RELEASE_TOKEN");
  await press("Edit");
  await check("variable", "STAGE");
  await field("Scope", "checkout");
  await check("scope", "Nothing set in this scope yet.");
  await field("Scope", "");
  await wait("restored values", (s) => s.includes("RELEASE_TOKEN"));
  await scroll(598);
  await check("access", "Manage connections");
  await press("Manage connections");
  await check("connections", "Run jobs on it");
  await press("Run jobs on it");
  await check("enabled", "Choose at least one kind");
  await press("Check permissions for Virtual machine");
  await check("checked", "Ready");
  await press("Close");
  await check("discard", "Keep editing");
  await press("Keep editing");
  await press("Cancel");
  await wait("connections closed", (s) => !s.includes("Choose at least one kind"));
  await run(() => document.querySelector('[aria-label="Granted resources"] button').click());
  await check("grant", "Outputs jobs may read");
  await press("Cancel");
  await wait("grant closed", (s) => !s.includes("Outputs jobs may read"));
  await scroll(9999);
  await check("runs", "Awaiting approval");
  await press("Run");
  await check("manual", "Start run");
  await press("Start run");
  await check("invalid", "Required");
  await press("Cancel");
  await press("Clear cache");
  await check("clear", "This cannot be undone.");
  await press("Cancel");
  await press("example/checkout");
  await check("detail", "Unit tests");
  await press("Zoom in");
  await check("zoom", "120%");
  await press("Expand");
  await check("expand", "Close");
  await press("Close");
  await press("Unit tests", true);
  await check("job", "1 failed");
};
