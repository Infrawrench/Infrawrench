module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-backups",
    capture,
  );
  const scroll = (bottom) =>
    run((bottom) => {
      let el = [...document.querySelectorAll("h1")].find((h) => h.innerText === "Backups");
      while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
      if (el) el.scrollTop = bottom ? el.scrollHeight : 0;
    }, bottom);
  await check("gaps", "No matching snapshots");
  await press("RPO breached (1)");
  await check("rpo", "older than the 24h", "No matching snapshots");
  await press("Orphaned snapshot (1)");
  await check("orphan", "Old snapshot", "older than the 24h");
  await press("Coverage (4)");
  await check("coverage", "Provider-managed");
  await press("Policies (2)");
  await check("policies", "All services");
  await press("Edit");
  await scroll(true);
  await check("edit", "Save changes");
  await press("Cancel");
  await press("Add a policy");
  await scroll(true);
  await check("new", "Create policy");
  await press("Create policy");
  await scroll(false);
  await check("invalid", "A policy needs a name");
  await field("Name", "Daily");
  await field("Tag key (optional)", "tier");
  await press("Volume");
  await scroll(true);
  await check("selector", "Create policy");
  await press("Cancel");
  await press("Drills (2)");
  await check("drills", "A verified drill counts for");
  await press("Record a drill");
  await scroll(true);
  await check("record", "Save drill");
  await field("What happened", "blocked");
  await check("blocked", "Save drill", "Minutes to restore");
  await run(() =>
    [...document.querySelectorAll("summary,[role=button],button")]
      .find((b) => b.innerText.includes("drills against resources"))
      .click(),
  );
  await scroll(true);
  await check("history", "Compared backup totals");
};
