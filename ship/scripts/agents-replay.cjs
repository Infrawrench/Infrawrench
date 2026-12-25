module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-agents",
    capture,
  );
  await check("list", "Retry setup", "Retired");
  const defaults = () => press("AW\nProduction", true);
  await defaults();
  await check("defaults", "Save defaults");
  await press("Claude Code");
  await press("T3 Code");
  await check("t3", "Add policy");
  // Leave the account picker and the session list where a pointer user
  // would see them when attaching a service.
  await run(() => {
    let panel = document.querySelector('input[placeholder="Search services…"]');
    while (
      panel &&
      !(getComputedStyle(panel).overflowY === "auto" && panel.scrollHeight > panel.clientHeight)
    )
      panel = panel.parentElement;
    if (!panel) throw Error("No scrollable defaults panel");
    panel.scrollTop = 335;
  });
  await press("Company", true);
  await check("service", "T3 Code access");
  await press("Tailscale");
  await check("tailnet", "MagicDNS");
  await press("Add policy");
  await check("policy", "Name shown to users");
  await field("Example Corp", "Ocean Farm");
  await press("JSON");
  await check("json", "Save policy");
  await press("Cancel");
  await defaults();
  await press("Nibblets");
  await check("nibblets", "Link to this organization");
  await defaults();
  await check("scopes", "Resources (read)");
  await field("Link to this organization");
  await check("unlinked", "Link to this organization", "Resources (read)");
  await press("Reconcile");
  await check("reconciled", "Fetched agent/retry.");
};
