const assert = require("node:assert/strict");

module.exports = async (evaluate, capture) => {
  const { run, wait, press, check, field, scrollPanelEnd } = require("./ui-replay.cjs")(
    evaluate,
    "scope",
    capture,
  );
  const saveDisabled = () =>
    run(
      () =>
        [...document.querySelectorAll("button")].find((b) => b.innerText === "Save scope")
          ?.disabled,
    );
  const kind = 'select:has(option[value="api_key"]):has(option[value="member"])';
  const warning = "A scope with nothing picked hides all costs from this principal.";
  const restricted = "Engineering → Platform or Example services";
  await wait("Empty scopes", (text) => text.includes("No scopes yet."));
  await press("Add a scope");
  await check("new", warning);
  assert.equal(await saveDisabled(), true);
  await field("Role", "role-admin");
  assert.equal(await saveDisabled(), false);
  await check("role", warning);
  await field("Applies to", "member");
  assert.equal(await saveDisabled(), true);
  await field("Member", "other");
  await check("member", warning);
  await field("Applies to", "api_key");
  assert.equal(await saveDisabled(), true);
  await field("API key", "test-key");
  await check("key", warning);
  await field("Applies to", "role");
  assert.equal(await saveDisabled(), true);
  await field("Role", "role-admin");
  await field("Saved filter (optional)", "filter-a");
  await check("filter", "Will see: Filtered by Production", warning);
  await press("Save scope");
  await wait("Scope list after save", (text) => text.includes("Add a scope"));
  await check("saved", "Filtered by Production", "Save scope");
  await press("Edit");
  await check("edit", "Will see: Filtered by Production");
  assert.equal(await run((selector) => document.querySelector(selector)?.disabled, kind), true);
  await press("Cancel");
  await press("Remove");
  await check("removed", "No scopes yet.", "Filtered by Production");
  await press("Add a scope");
  await field("Role", "role-admin");
  await field("Engineering → Platform");
  await field("Example services");
  await check("targets", "Will see: " + restricted, warning);
  await press("Save scope");
  await check("retry", "Could not save scope");
  await scrollPanelEnd("Save scope");
  await check("retry-bottom", "Will see: " + restricted);
  await press("Save scope");
  await wait("Scope list after retry", (text) => text.includes("Add a scope"));
  await check("combined", restricted, "Save scope");
};
