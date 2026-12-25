module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-offboarding",
    capture,
  );
  const open = (label) =>
    run((label) => {
      const item = [...document.querySelectorAll("tr[tabindex],[role=row][tabindex]")].find((r) =>
        r.innerText.includes(label),
      );
      if (!item) throw Error("Missing offboarding for " + label);
      item.click();
    }, label);
  const scroll = (bottom) =>
    run((bottom) => {
      let el = [...document.querySelectorAll("button")].find(
        (b) => b.innerText === "All offboardings",
      );
      while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
      if (el) el.scrollTop = bottom ? el.scrollHeight : 0;
    }, bottom);
  await check("list", "Avery Example");
  await field("Email", "user@example.org");
  await field("Aliases", "example, alternate@example.org");
  await check("typed", "Start offboarding");
  await open("Avery Example");
  await check("detail", "Team membership");
  await field("Add an alias", "alternate");
  await check("alias", "Example token");
  await scroll(true);
  await check("bottom", "Test environment");
  await press("Transfer ownership");
  await check("transfer", "Choose a member");
  await field("Who takes it over", "other");
  await check("member", "Cancel");
  const assertOwners = (expected) =>
    run((expected) => {
      const pickers = [...document.querySelectorAll('select[aria-label="Who takes it over"]')];
      if (pickers.length !== expected.length || pickers.some((el, i) => el.value !== expected[i])) {
        throw Error("Independent member selections changed");
      }
    }, expected);
  await press("Reassign");
  await assertOwners(["other", ""]);
  await check("both", "Choose a member");
  await press("Cancel");
  await press("Cancel");
  await press("Transfer ownership");
  await assertOwners(["other"]);
  await press("Cancel");
  await press("Not them (1)");
  await scroll(true);
  await check("rejected", "Other principal");
  await press("Reassign");
  await check("reassign", "Choose a member");
  await press("Cancel");
  await press("All offboardings");
  await check("returned", "Avery Example");
  await open("other@example.org");
  await check("completed", "Reopen");
};
